import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { createCalendarEvent, hasCalendarConnected } from '@/lib/calendar/google-events'

// Citas manuales ligadas a una conversación (tablero automático, migración
// 067). Al crear una cita futura la conversación pasa sola a "Agendada";
// al cancelarla o marcarla hecha, vuelve a su estado normal.
//
//   POST  { conversation_id, starts_at, ends_at?, title? }
//         -> 201 { appointment, warning? }
//   PATCH { id, status: 'cancelled' | 'done' }
//         -> 200 { appointment }
//
// Mismo patrón que /api/quick-replies: rol mínimo 'agent' y escritura con
// service role filtrada SIEMPRE por account_id del que llama.

const MAX_TITLE = 200

/** Fecha ISO válida (con zona horaria) -> Date, o null. */
function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

export async function POST(request: Request) {
  let ctx
  try {
    ctx = await requireRole('agent')
  } catch (err) {
    return toErrorResponse(err)
  }

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const conversationId = typeof body.conversation_id === 'string' ? body.conversation_id : ''
  const startsAt = parseDate(body.starts_at)
  const endsAt = body.ends_at == null ? null : parseDate(body.ends_at)
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, MAX_TITLE) : ''

  if (!conversationId) {
    return NextResponse.json({ error: 'conversation_id is required' }, { status: 400 })
  }
  if (!startsAt) {
    return NextResponse.json({ error: 'starts_at must be a valid ISO date' }, { status: 400 })
  }
  if (body.ends_at != null && !endsAt) {
    return NextResponse.json({ error: 'ends_at must be a valid ISO date' }, { status: 400 })
  }
  if (endsAt && endsAt.getTime() <= startsAt.getTime()) {
    return NextResponse.json({ error: 'ends_at must be after starts_at' }, { status: 400 })
  }

  const db = supabaseAdmin()

  // La conversación debe ser de la cuenta del que llama.
  const { data: conv, error: convErr } = await db
    .from('conversations')
    .select('id, contact_id')
    .eq('id', conversationId)
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  if (convErr) return NextResponse.json({ error: convErr.message }, { status: 500 })
  if (!conv) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })

  const { data: appointment, error } = await db
    .from('conversation_appointments')
    .insert({
      account_id: ctx.accountId,
      conversation_id: conv.id,
      contact_id: conv.contact_id,
      title: title || null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt ? endsAt.toISOString() : null,
      source: 'manual',
      created_by: ctx.userId,
    })
    .select()
    .single()
  if (error || !appointment) {
    return NextResponse.json({ error: error?.message ?? 'Insert failed' }, { status: 500 })
  }

  // Google Calendar: best effort. Si no está conectado o falla, la cita ya
  // quedó guardada y solo se devuelve un aviso.
  let warning: string | undefined
  try {
    if (await hasCalendarConnected(db, ctx.accountId)) {
      const durationMinutes = endsAt
        ? Math.max(1, Math.round((endsAt.getTime() - startsAt.getTime()) / 60_000))
        : undefined
      const eventId = await createCalendarEvent(db, ctx.accountId, {
        summary: title || 'Cita',
        description: 'Cita creada desde el tablero de conversaciones de Agent Free.',
        start: startsAt,
        durationMinutes,
      })
      if (eventId) {
        const { data: updated } = await db
          .from('conversation_appointments')
          .update({ google_event_id: eventId })
          .eq('id', appointment.id)
          .eq('account_id', ctx.accountId)
          .select()
          .maybeSingle()
        if (updated) Object.assign(appointment, updated)
      } else {
        warning = 'calendar_event_failed'
      }
    }
  } catch (err) {
    console.warn('[appointments] calendar step failed:', err)
    warning = 'calendar_event_failed'
  }

  return NextResponse.json(warning ? { appointment, warning } : { appointment }, { status: 201 })
}

export async function PATCH(request: Request) {
  let ctx
  try {
    ctx = await requireRole('agent')
  } catch (err) {
    return toErrorResponse(err)
  }

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const id = typeof body.id === 'string' ? body.id : ''
  const status = body.status
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  if (status !== 'cancelled' && status !== 'done') {
    return NextResponse.json({ error: "status must be 'cancelled' or 'done'" }, { status: 400 })
  }

  const { data, error } = await supabaseAdmin()
    .from('conversation_appointments')
    .update({ status })
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .select()
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Appointment not found' }, { status: 404 })

  return NextResponse.json({ appointment: data })
}
