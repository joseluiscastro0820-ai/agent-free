// ============================================================
// AI tools: schedule_appointment / cancel_appointment.
//
// The model books (and un-books) a slot for THE CURRENT contact on THE
// CURRENT conversation, as a row of `conversation_appointments`
// (migration 067) with source='ai'. A future 'scheduled' row is what moves
// the conversation to "Agendada" on the board (view conversation_board) -
// these tools never touch deals, orders, payments or `deals.status`.
//
// Runs on the service-role client (RLS does not apply), so every query is
// filtered by account_id + conversation_id (+ contact_id on the
// conversation lookup), exactly like the order tools in tools.ts. The
// conversation id comes from ToolContext (the thread the inbound message
// arrived on), never from model output.
//
// Timezone: `accounts` has no timezone column (see
// src/lib/time/business-hours.ts), so the model states the LOCAL time of
// the business and it is interpreted in DEFAULT_TIMEZONE (America/Bogota).
// When per-account timezones exist, only APPOINTMENT_TIMEZONE changes.
//
// Google Calendar is best effort: never fails the tool (same contract as
// POST /api/appointments).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { createCalendarEvent, hasCalendarConnected } from '@/lib/calendar/google-events'
import { DEFAULT_TIMEZONE } from '@/lib/time/business-hours'
import { formatInZone, parseDateTimeInZone } from '@/lib/time/zoned'

export interface AppointmentToolContext {
  accountId: string
  contactId: string
  conversationId: string
}

export const APPOINTMENT_TIMEZONE = DEFAULT_TIMEZONE
export const DEFAULT_APPOINTMENT_MINUTES = 30
export const MIN_APPOINTMENT_MINUTES = 5
export const MAX_APPOINTMENT_MINUTES = 240
/** Active (scheduled, future) appointments the AI may hold per conversation. */
export const MAX_ACTIVE_APPOINTMENTS_PER_CONVERSATION = 3
export const MAX_DAYS_AHEAD = 365
const MAX_TITLE = 200

interface ActiveAppointment {
  id: string
  starts_at: string
  source: string
  title: string | null
}

/** Duration in minutes: the model's value clamped to [5, 240], else 30. */
export function resolveDurationMinutes(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN
  if (!Number.isFinite(n)) return DEFAULT_APPOINTMENT_MINUTES
  return Math.min(MAX_APPOINTMENT_MINUTES, Math.max(MIN_APPOINTMENT_MINUTES, Math.round(n)))
}

/** English reason why `start` cannot be booked, or null when it is fine. */
export function appointmentTimeProblem(start: Date, now: Date): string | null {
  if (start.getTime() <= now.getTime()) {
    return `that date and time is in the past (it is now ${formatInZone(now, APPOINTMENT_TIMEZONE)} ${APPOINTMENT_TIMEZONE}) — ask the customer for a future date and time`
  }
  if (start.getTime() > now.getTime() + MAX_DAYS_AHEAD * 24 * 60 * 60_000) {
    return `that date is more than ${MAX_DAYS_AHEAD} days away — check the year with the customer`
  }
  return null
}

function label(iso: string): string {
  return `${formatInZone(new Date(iso), APPOINTMENT_TIMEZONE)} ${APPOINTMENT_TIMEZONE}`
}

async function loadActive(
  db: SupabaseClient,
  ctx: AppointmentToolContext,
  now: Date,
): Promise<{ rows: ActiveAppointment[] | null }> {
  const { data, error } = await db
    .from('conversation_appointments')
    .select('id, starts_at, source, title')
    .eq('conversation_id', ctx.conversationId)
    .eq('account_id', ctx.accountId)
    .eq('status', 'scheduled')
    .gte('starts_at', now.toISOString())
    .order('starts_at', { ascending: true })
  if (error) return { rows: null }
  return { rows: (data ?? []) as ActiveAppointment[] }
}

async function conversationBelongsToContact(db: SupabaseClient, ctx: AppointmentToolContext): Promise<boolean | null> {
  const { data, error } = await db
    .from('conversations')
    .select('id')
    .eq('id', ctx.conversationId)
    .eq('account_id', ctx.accountId)
    .eq('contact_id', ctx.contactId)
    .maybeSingle()
  if (error) return null
  return !!data
}

export async function scheduleAppointment(
  db: SupabaseClient,
  ctx: AppointmentToolContext,
  args: Record<string, unknown>,
  now: Date = new Date(),
): Promise<string> {
  const raw = typeof args.starts_at === 'string' ? args.starts_at.trim() : ''
  if (!raw) {
    return 'schedule_appointment needs starts_at: the date AND time the customer agreed to, e.g. "2026-12-20T15:00"'
  }
  const start = parseDateTimeInZone(raw, APPOINTMENT_TIMEZONE)
  if (!start) {
    return `starts_at is not a valid date and time — use the format "YYYY-MM-DDTHH:mm" in ${APPOINTMENT_TIMEZONE} local time, e.g. "2026-12-20T15:00"`
  }
  const problem = appointmentTimeProblem(start, now)
  if (problem) return problem

  const durationMinutes = resolveDurationMinutes(args.duration_minutes)
  const end = new Date(start.getTime() + durationMinutes * 60_000)
  const title = typeof args.title === 'string' ? args.title.trim().slice(0, MAX_TITLE) : ''

  // Ownership: this conversation must be THIS contact's, in THIS account.
  const owns = await conversationBelongsToContact(db, ctx)
  if (owns === null) return 'schedule_appointment failed — tell the customer a human will follow up'
  if (!owns) return 'cannot schedule — this conversation does not belong to this contact'

  const { rows } = await loadActive(db, ctx, now)
  if (!rows) return 'schedule_appointment failed — tell the customer a human will follow up'

  // Idempotent: the same slot twice (model retry, customer repeating
  // themselves) never creates a second row.
  const duplicate = rows.find((r) => new Date(r.starts_at).getTime() === start.getTime())
  if (duplicate) {
    return `an appointment for ${label(duplicate.starts_at)} is already scheduled in this conversation — nothing was duplicated; just confirm it to the customer`
  }
  if (rows.length >= MAX_ACTIVE_APPOINTMENTS_PER_CONVERSATION) {
    return `cannot schedule — this conversation already has ${rows.length} upcoming appointments (${rows.map((r) => label(r.starts_at)).join('; ')}). Tell the customer a human will follow up to change them`
  }

  const { data: appointment, error } = await db
    .from('conversation_appointments')
    .insert({
      account_id: ctx.accountId,
      conversation_id: ctx.conversationId,
      contact_id: ctx.contactId,
      title: title || null,
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      source: 'ai',
    })
    .select('id')
    .single()
  if (error || !appointment) return 'schedule_appointment failed — tell the customer a human will follow up'

  // Google Calendar: best effort, never fails the tool.
  try {
    if (await hasCalendarConnected(db, ctx.accountId)) {
      const eventId = await createCalendarEvent(db, ctx.accountId, {
        summary: title || 'Cita',
        description: 'Cita agendada por la IA desde una conversación de WhatsApp (Agent Free).',
        start,
        durationMinutes,
      })
      if (eventId) {
        await db
          .from('conversation_appointments')
          .update({ google_event_id: eventId })
          .eq('id', appointment.id)
          .eq('account_id', ctx.accountId)
      }
    }
  } catch (err) {
    console.warn('[schedule_appointment] calendar step failed:', err)
  }

  return `appointment scheduled for ${label(start.toISOString())} (${durationMinutes} min)${title ? `, "${title}"` : ''}. Confirm the day and time to the customer; the team will honour it`
}

export async function cancelAppointment(
  db: SupabaseClient,
  ctx: AppointmentToolContext,
  args: Record<string, unknown>,
  now: Date = new Date(),
): Promise<string> {
  const raw = typeof args.starts_at === 'string' ? args.starts_at.trim() : ''
  const target = raw ? parseDateTimeInZone(raw, APPOINTMENT_TIMEZONE) : null
  if (raw && !target) {
    return `starts_at is not a valid date and time — use the format "YYYY-MM-DDTHH:mm" in ${APPOINTMENT_TIMEZONE} local time, or omit it`
  }

  const owns = await conversationBelongsToContact(db, ctx)
  if (owns === null) return 'cancel_appointment failed — tell the customer a human will follow up'
  if (!owns) return 'cannot cancel — this conversation does not belong to this contact'

  const { rows } = await loadActive(db, ctx, now)
  if (!rows) return 'cancel_appointment failed — tell the customer a human will follow up'
  if (rows.length === 0) return 'there is no upcoming appointment in this conversation to cancel'

  // Only appointments the AI itself booked: those set by the team or tied
  // to an order delivery are a human's call.
  const mine = rows.filter((r) => r.source === 'ai')
  if (mine.length === 0) {
    return 'cannot cancel — the upcoming appointment was set by the team, not by you. Tell the customer a human will follow up'
  }

  let chosen: ActiveAppointment | undefined
  if (target) {
    chosen = mine.find((r) => new Date(r.starts_at).getTime() === target.getTime())
    if (!chosen) {
      return `no appointment you scheduled starts at that time. Upcoming ones: ${mine.map((r) => label(r.starts_at)).join('; ')}`
    }
  } else if (mine.length === 1) {
    chosen = mine[0]
  } else {
    return `there are ${mine.length} upcoming appointments (${mine.map((r) => label(r.starts_at)).join('; ')}) — ask the customer which one and call again with its starts_at`
  }

  const { data, error } = await db
    .from('conversation_appointments')
    .update({ status: 'cancelled' })
    .eq('id', chosen.id)
    .eq('account_id', ctx.accountId)
    .eq('conversation_id', ctx.conversationId)
    .eq('status', 'scheduled')
    .select('id')
  if (error) return 'cancel_appointment failed — tell the customer a human will follow up'
  if (!data || data.length === 0) return 'that appointment was already cancelled or completed'

  return `appointment for ${label(chosen.starts_at)} cancelled. Confirm it to the customer`
}
