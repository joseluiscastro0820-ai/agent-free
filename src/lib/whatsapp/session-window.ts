import type { SupabaseClient } from '@supabase/supabase-js'
import { SESSION_WINDOW_HOURS } from '@/lib/inbox/activity'

// ============================================================
// WhatsApp's 24-hour customer-service window: free-form messages (text,
// media, interactive) may only be sent within 24 h of the CUSTOMER's last
// inbound message; outside it only approved templates go through.
//
// Single source of truth for BOTH sides: the inbox composer/thread timer
// (message-thread.tsx) and the server send core (send-message.ts) call
// `isSessionExpired`, so they cannot drift apart. The rule is the one the
// UI always used: expired when >= 24 full hours have passed, and also when
// the customer has never written.
// ============================================================

const HOUR_MS = 60 * 60 * 1000

/** True when the 24 h window is closed (or was never opened). */
export function isSessionExpired(
  lastInboundAt: string | Date | null | undefined,
  now: number = Date.now()
): boolean {
  if (!lastInboundAt) return true
  const at =
    lastInboundAt instanceof Date
      ? lastInboundAt.getTime()
      : Date.parse(lastInboundAt)
  if (Number.isNaN(at)) return false // unparseable: never block on garbage
  return now - at >= SESSION_WINDOW_HOURS * HOUR_MS
}

export type SessionWindowCheck =
  | { ok: true }
  | { ok: false; lastInboundAt: string | null }

/**
 * Looks up the conversation's most recent customer message and applies
 * `isSessionExpired`. Fails OPEN: if the query errors we return ok so a
 * transient DB problem never blocks a send that Meta itself would judge.
 */
export async function checkSessionWindow(
  db: SupabaseClient,
  conversationId: string,
  now: number = Date.now()
): Promise<SessionWindowCheck> {
  try {
    const { data, error } = await db
      .from('messages')
      .select('created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) {
      console.warn('[session-window] lookup failed, allowing send:', error.message)
      return { ok: true }
    }
    const last = (data as { created_at?: string } | null)?.created_at ?? null
    return isSessionExpired(last, now)
      ? { ok: false, lastInboundAt: last }
      : { ok: true }
  } catch (err) {
    console.warn(
      '[session-window] lookup threw, allowing send:',
      err instanceof Error ? err.message : err
    )
    return { ok: true }
  }
}
