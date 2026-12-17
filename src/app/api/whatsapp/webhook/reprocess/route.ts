import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { processWebhook, type WebhookBody } from '@/lib/whatsapp/process-webhook'
import { reprocessWebhookInbox } from '@/lib/whatsapp/webhook-reprocess'

// Replays the processing of a full webhook payload (media mirroring, AI,
// flows...), so give it the same ceiling as the webhook route itself.
export const maxDuration = 60

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

/**
 * Same secret scheme as GET /api/automations/cron and /api/flows/cron:
 * `x-cron-secret` must equal AUTOMATION_CRON_SECRET. Additionally accepts
 * `Authorization: Bearer <secret>` (what Vercel Cron sends) matching
 * AUTOMATION_CRON_SECRET or, if defined, CRON_SECRET - so the endpoint can
 * be driven by an external pinger today or by a Vercel Cron entry later
 * without code changes. The secrets are never logged or echoed.
 */
function isAuthorized(request: Request): boolean | 'unconfigured' {
  const secrets = [
    process.env.AUTOMATION_CRON_SECRET,
    process.env.CRON_SECRET,
  ].filter((s): s is string => !!s)
  if (secrets.length === 0) return 'unconfigured'

  const header = request.headers.get('x-cron-secret') ?? ''
  const bearer = (request.headers.get('authorization') ?? '').replace(
    /^Bearer\s+/i,
    ''
  )
  return secrets.some(
    (secret) =>
      (header !== '' && safeEqual(header, secret)) ||
      (bearer !== '' && safeEqual(bearer, secret))
  )
}

/**
 * Re-process webhook_events_inbox rows that are 'failed', or 'pending' for
 * more than ~5 min, with attempts < 5 (max 10 rows per run). See
 * docs/WEBHOOK_INBOX.md ("Reproceso automatico") for the guarantees.
 */
async function run(request: Request) {
  const auth = isAuthorized(request)
  if (auth === 'unconfigured') {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const summary = await reprocessWebhookInbox(supabaseAdmin(), (payload) =>
    processWebhook(payload as WebhookBody, { replay: true })
  )
  return NextResponse.json(summary, { status: summary.error ? 500 : 200 })
}

export const GET = run
export const POST = run
