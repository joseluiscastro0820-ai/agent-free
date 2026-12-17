// ============================================================
// Meta (WhatsApp Cloud API) error codes -> short, translatable reasons.
//
// Codes verified against Meta's official "WhatsApp error codes" page
// (developers.facebook.com/documentation/business-messaging/whatsapp/
// support/error-codes) on 2026-12-17. Only codes listed there are
// mapped; anything else falls back to the generic reason, and the raw
// code/text stay available to the UI (tooltip) and in the DB.
//
// The values are keys of the i18n namespace `Inbox.metaErrors`
// (messages/es.json | en.json | ko.json) - a parity test keeps the three
// files in step, and meta-errors.test.ts checks every key here exists.
// ============================================================

export const META_ERROR_KEYS = [
  'outsideWindow',
  'notDeliverable',
  'spamLimit',
  'marketingLimit',
  'optedOut',
  'rateLimit',
  'pairRateLimit',
  'templateMissing',
  'templateParams',
  'templateTooLong',
  'templatePolicy',
  'templatePaused',
  'templateDisabled',
  'tokenInvalid',
  'noPermission',
  'accountRestricted',
  'invalidParam',
  'temporary',
  'billing',
  'unsupportedType',
  'mediaUpload',
  'senderNumber',
  'maintenance',
  'sameNumber',
  'generic',
] as const

export type MetaErrorKey = (typeof META_ERROR_KEYS)[number]

const CODE_TO_KEY: Readonly<Record<number, MetaErrorKey>> = {
  // Auth / permissions / account
  0: 'tokenInvalid', // AuthException: token expired, invalidated or blocked
  190: 'tokenInvalid', // Access token expired
  3: 'noPermission',
  10: 'noPermission',
  131005: 'noPermission',
  368: 'accountRestricted', // WABA restricted/disabled for policy violation
  131031: 'accountRestricted', // account locked / data verification failed
  // Parameters
  100: 'invalidParam',
  131008: 'invalidParam', // required parameter missing
  131009: 'invalidParam', // parameter value not valid
  // Rate / spam limits
  130429: 'rateLimit', // Cloud API throughput reached
  80007: 'rateLimit', // WABA rate limit
  131048: 'spamLimit', // sending limit due to spam rate
  131049: 'marketingLimit', // per-user marketing limit (engagement protection)
  131050: 'optedOut', // recipient opted out of marketing messages
  131056: 'pairRateLimit', // too many messages to the same recipient
  // Delivery / 24 h window
  131047: 'outsideWindow', // >24 h since the customer's last reply
  131026: 'notDeliverable', // not on WhatsApp / terms not accepted / old client
  131021: 'sameNumber',
  // Template errors
  132000: 'templateParams', // variable count mismatch
  132012: 'templateParams', // variable format mismatch
  132001: 'templateMissing', // template missing in that language / not approved
  132005: 'templateTooLong',
  132007: 'templatePolicy',
  132015: 'templatePaused',
  132016: 'templateDisabled',
  // Misc
  131000: 'temporary', // unknown error sending message (Meta: retry)
  131016: 'temporary', // service temporarily unavailable
  133004: 'temporary',
  131042: 'billing', // payment method error
  131051: 'unsupportedType',
  131053: 'mediaUpload',
  131037: 'senderNumber', // no approved display name
  131045: 'senderNumber', // number not registered
  133010: 'senderNumber',
  131057: 'maintenance',
}

/** i18n key (under `Inbox.metaErrors`) for a Meta error code, or null if unmapped. */
export function metaErrorKey(
  code: number | null | undefined
): MetaErrorKey | null {
  if (typeof code !== 'number') return null
  return CODE_TO_KEY[code] ?? null
}

/** Codes this module knows (tests / docs). */
export function knownMetaErrorCodes(): number[] {
  return Object.keys(CODE_TO_KEY).map(Number)
}

/** Stable API code the send endpoints return for the 24 h rule. */
export const OUTSIDE_24H_WINDOW_CODE = 'outside_24h_window'
/** Meta error code that the 24 h rule corresponds to (used for display). */
export const OUTSIDE_24H_META_CODE = 131047

/**
 * True when Meta rejected the call because the access token is expired /
 * invalid (code 190; code 0 "AuthException" only together with HTTP 401,
 * since 0 alone is too generic to act on).
 */
export function isMetaTokenError(err: {
  code?: number | null
  status?: number | null
}): boolean {
  if (err.code === 190) return true
  return err.code === 0 && err.status === 401
}

/**
 * True when a PostgREST/Postgres error means "a column in this write does
 * not exist" - 42703 (undefined_column), PGRST204 (column missing from the
 * schema cache) or their message texts. Lets code that writes columns of a
 * not-yet-applied migration (069) fall back to the old shape.
 */
export function isMissingColumnError(
  err: { code?: string | null; message?: string | null } | null | undefined
): boolean {
  if (!err) return false
  if (err.code === '42703' || err.code === 'PGRST204') return true
  const msg = err.message ?? ''
  return (
    /column .* does not exist/i.test(msg) ||
    /could not find the '.*' column/i.test(msg)
  )
}

const MAX_STORED_ERROR_LENGTH = 500

export interface MetaStatusError {
  code?: number
  title?: string
  message?: string
  error_data?: { details?: string }
}

/**
 * First usable error of a webhook status update's `errors` array, reduced
 * to what we persist: the numeric code and a short text (message, else
 * title, plus Meta's `details` when it adds information).
 */
export function summarizeStatusErrors(
  errors: unknown
): { code: number | null; message: string | null } | null {
  if (!Array.isArray(errors) || errors.length === 0) return null
  const first = errors[0] as MetaStatusError | null
  if (!first || typeof first !== 'object') return null
  const code = typeof first.code === 'number' ? first.code : null
  const base = (first.message || first.title || '').trim()
  const details = (first.error_data?.details || '').trim()
  let text = base
  if (details && !base.includes(details)) {
    text = base ? `${base} - ${details}` : details
  }
  if (!text && code === null) return null
  const message = text
    ? text.length > MAX_STORED_ERROR_LENGTH
      ? `${text.slice(0, MAX_STORED_ERROR_LENGTH)}...`
      : text
    : null
  return { code, message }
}
