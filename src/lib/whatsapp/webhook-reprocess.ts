import type { SupabaseClient } from '@supabase/supabase-js'
import { describeWebhookError } from './webhook-inbox'

// ============================================================
// Automatic re-processing of webhook_events_inbox (migration 066).
//
// Meta does not retry a webhook it got a 200 for, so a row left 'failed'
// (or a 'pending' whose function was cut off) is a message nobody will
// ever look at again. This picks those rows up, replays them through the
// SAME processWebhook code the live route uses, and records the outcome.
//
// Safety model (details in docs/WEBHOOK_INBOX.md):
//   - Rows are claimed with a compare-and-swap on `attempts`, so two
//     overlapping runs never take the same row from the same snapshot.
//   - Replaying is idempotent for inbound messages (unique upsert on
//     (conversation_id, message_id) decides whether any side effect - AI
//     reply, flows, automations, webhooks - runs at all), for statuses
//     (forward-only), reactions, calls and contacts/conversations
//     (find-or-create). processWebhook(..., {replay: true}) additionally
//     skips the outbound status fan-out.
//   - Bounded: at most `limit` rows per run, rows older than `minAgeMs`
//     only (never races the original after()), `attempts < maxAttempts`,
//     and a wall-clock budget so the function stops before maxDuration.
// ============================================================

export const REPROCESS_DEFAULTS = {
  /** Max rows handled per run. */
  limit: 10,
  /** Only rows received at least this long ago (5 min). */
  minAgeMs: 5 * 60_000,
  /** Rows with attempts >= this are left alone (dead letters). */
  maxAttempts: 5,
  /** Stop starting new rows after this much wall-clock time. */
  budgetMs: 45_000,
} as const

export interface ReprocessOptions {
  limit?: number
  minAgeMs?: number
  maxAttempts?: number
  budgetMs?: number
  /** Injectable clock (tests). */
  now?: () => number
}

export interface ReprocessSummary {
  /** Rows returned by the query. */
  picked: number
  /** Replayed without throwing -> status 'done'. */
  done: number
  /** Replay threw -> status 'failed' (+ last_error). */
  failed: number
  /** Lost the claim to a concurrent run, or not started (time budget). */
  skipped: number
  /** Rows still unresolved but out of attempts (need a human). */
  exhausted: number
  /** The query itself failed (e.g. table missing). */
  error?: string
}

interface InboxRow {
  id: string
  payload: unknown
  attempts: number | null
  last_error: string | null
}

const OPEN_STATUSES = ['failed', 'pending']

export async function reprocessWebhookInbox(
  db: SupabaseClient,
  processPayload: (payload: unknown) => Promise<void>,
  options: ReprocessOptions = {}
): Promise<ReprocessSummary> {
  const limit = options.limit ?? REPROCESS_DEFAULTS.limit
  const minAgeMs = options.minAgeMs ?? REPROCESS_DEFAULTS.minAgeMs
  const maxAttempts = options.maxAttempts ?? REPROCESS_DEFAULTS.maxAttempts
  const budgetMs = options.budgetMs ?? REPROCESS_DEFAULTS.budgetMs
  const now = options.now ?? Date.now
  const startedAt = now()
  const summary: ReprocessSummary = {
    picked: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    exhausted: 0,
  }

  const cutoff = new Date(startedAt - minAgeMs).toISOString()
  const { data, error } = await db
    .from('webhook_events_inbox')
    .select('id, payload, attempts, last_error')
    .in('status', OPEN_STATUSES)
    .lt('received_at', cutoff)
    .lt('attempts', maxAttempts)
    .order('received_at', { ascending: true })
    .limit(limit)

  if (error) {
    summary.error = error.message
    return summary
  }

  const rows = (data ?? []) as InboxRow[]
  summary.picked = rows.length

  for (const row of rows) {
    if (now() - startedAt >= budgetMs) {
      summary.skipped++
      continue
    }
    const attempts = row.attempts ?? 0

    // Claim: bump attempts only if nobody else already did.
    const { data: claimed, error: claimErr } = await db
      .from('webhook_events_inbox')
      .update({ attempts: attempts + 1 })
      .eq('id', row.id)
      .eq('attempts', attempts)
      .in('status', OPEN_STATUSES)
      .select('id')
    if (claimErr || !claimed || claimed.length === 0) {
      summary.skipped++
      continue
    }

    try {
      await processPayload(row.payload)
      const note = row.last_error
        ? `[reprocesado ok, intento ${attempts + 1}] ${row.last_error}`
        : null
      const { error: doneErr } = await db
        .from('webhook_events_inbox')
        .update({
          status: 'done',
          last_error: note ? note.slice(0, 2000) : null,
        })
        .eq('id', row.id)
      if (doneErr) {
        console.warn('[webhook-reprocess] could not mark done', row.id, doneErr.message)
      }
      summary.done++
    } catch (err) {
      const { error: failErr } = await db
        .from('webhook_events_inbox')
        .update({ status: 'failed', last_error: describeWebhookError(err) })
        .eq('id', row.id)
      if (failErr) {
        console.warn('[webhook-reprocess] could not mark failed', row.id, failErr.message)
      }
      summary.failed++
    }
  }

  // Dead letters worth a human look (best effort; informational only).
  try {
    const { count } = await db
      .from('webhook_events_inbox')
      .select('id', { count: 'exact', head: true })
      .in('status', OPEN_STATUSES)
      .gte('attempts', maxAttempts)
    summary.exhausted = count ?? 0
  } catch {
    // ignore: purely informational
  }

  return summary
}
