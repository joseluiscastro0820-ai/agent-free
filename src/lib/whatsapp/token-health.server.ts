import { supabaseAdmin } from '@/lib/flows/admin-client'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import { isMetaTokenError } from '@/lib/whatsapp/meta-errors'
import { SendMessageError } from '@/lib/whatsapp/send-message'

// SERVER ONLY. This module reaches firebase-admin (push) and the service-role
// client, so only route handlers and server libs may import it. Never import
// it from send-message.ts (or anything a client component can reach):
// Turbopack follows dynamic import() into client bundles too and the build
// fails on 'child_process'. The pure classification (isMetaTokenError) lives
// in meta-errors.ts, which is client-safe.

// ============================================================
// Expired / invalid WhatsApp access token (Meta error 190).
//
// When Meta answers a send with an auth error the whole account is dead in
// the water until somebody saves a fresh token, so the first failure:
//   1. flips whatsapp_config.status to 'disconnected' (the badge the
//      Settings screen already shows) and stores the reason in the
//      existing last_registration_error column - no new column needed;
//   2. pings the team's registered devices through the existing native
//      push (sendAccountPush). The admin WhatsApp alert is NOT used: it
//      goes out through the very token that just failed.
//
// One notice per incident: the UPDATE is conditional on status='connected',
// so only the call that actually flips the row sends the push. Saving the
// config again (POST /api/whatsapp/config verifies the token with Meta and
// writes status='connected' and a cleared last_registration_error) re-arms
// it. Best effort: never throws, never blocks the send path.
// ============================================================

export const TOKEN_ALERT_TITLE = 'WhatsApp desconectado'
export const TOKEN_ALERT_BODY =
  'El token de WhatsApp venció o no es válido. Reconéctalo en Ajustes para volver a enviar y recibir mensajes.'

/**
 * If `err` is Meta's "token expired/invalid" error, mark the account's
 * WhatsApp config and notify the team (once). Returns true when `err` was
 * a token error (whether or not this call was the one that notified).
 */
export async function reportMetaTokenFailure(
  accountId: string,
  rawErr: unknown
): Promise<boolean> {
  // sendMessageToConversation wraps the Meta failure in a SendMessageError.
  const err =
    rawErr instanceof SendMessageError && rawErr.metaError !== undefined
      ? rawErr.metaError
      : rawErr
  if (!(err instanceof MetaApiError) || !isMetaTokenError(err)) return false
  try {
    const reason = `Meta rechazó el token (código ${err.code ?? 'desconocido'}): ${err.message}`.slice(
      0,
      500
    )
    const { data, error } = await supabaseAdmin()
      .from('whatsapp_config')
      .update({ status: 'disconnected', last_registration_error: reason })
      .eq('account_id', accountId)
      .eq('status', 'connected')
      .select('id')
    if (error) {
      console.error('[token-health] could not mark config:', error.message)
      return true
    }
    if (!data || data.length === 0) return true // already flagged: no second notice

    const { sendAccountPush } = await import('@/lib/push/send-push')
    await sendAccountPush(accountId, {
      title: TOKEN_ALERT_TITLE,
      body: TOKEN_ALERT_BODY,
      path: '/settings',
    })
  } catch (e) {
    console.error(
      '[token-health] unexpected failure:',
      e instanceof Error ? e.message : e
    )
  }
  return true
}
