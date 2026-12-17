import type { SupabaseClient } from '@supabase/supabase-js'

// Recoverable record of every WhatsApp webhook POST (migration 066).
//
// The route acks Meta with 200 and then processes inside after(); if
// processing throws, Meta never retries, so before this the message was
// lost with only a console.error. Here the raw JSON body (never the
// headers/signature) is stored first and marked 'done' / 'failed'
// afterwards, so a failed event can be replayed by hand
// (docs/WEBHOOK_INBOX.md).
//
// Everything is best-effort: the inbox must NEVER block or break the
// webhook itself. Every function swallows its own errors and only logs.

const MAX_ERROR_LENGTH = 2000

/** Error text for `last_error`: message (or String(err)), capped. */
export function describeWebhookError(err: unknown): string {
  const text = err instanceof Error ? err.message || err.name : String(err)
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text
}

/**
 * Stores the raw payload as 'pending' (attempts = 1: this IS the first
 * processing attempt). Returns the row id, or null if the insert failed
 * for any reason — the caller then processes the webhook exactly as
 * before, just without a recoverable record.
 */
export async function recordWebhookEvent(
  db: SupabaseClient,
  payload: unknown,
): Promise<string | null> {
  try {
    const { data, error } = await db
      .from('webhook_events_inbox')
      .insert({ payload, status: 'pending', attempts: 1 })
      .select('id')
      .single()
    if (error || !data) {
      console.warn('[webhook-inbox] could not record event:', error?.message ?? 'no row returned')
      return null
    }
    return (data as { id: string }).id
  } catch (err) {
    console.warn('[webhook-inbox] could not record event:', describeWebhookError(err))
    return null
  }
}

/** Marks a recorded event 'done', or 'failed' + last_error. No-op without an id. */
export async function finishWebhookEvent(
  db: SupabaseClient,
  id: string | null,
  failure?: unknown,
): Promise<void> {
  if (!id) return
  try {
    const update =
      failure === undefined
        ? { status: 'done', last_error: null }
        : { status: 'failed', last_error: describeWebhookError(failure) }
    const { error } = await db.from('webhook_events_inbox').update(update).eq('id', id)
    if (error) console.warn('[webhook-inbox] could not update event', id, error.message)
  } catch (err) {
    console.warn('[webhook-inbox] could not update event', id, describeWebhookError(err))
  }
}
