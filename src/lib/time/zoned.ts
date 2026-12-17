/**
 * Conversion helpers between a wall-clock time in an IANA timezone and an
 * absolute instant (UTC), built only on `Intl` (no fixed offsets, no extra
 * dependency) - same reasoning as `business-hours.ts`.
 *
 * Used by the AI scheduling tool: the model states "2026-12-20T15:00" as
 * the business's local time and this turns it into the real instant that
 * is stored in `conversation_appointments.starts_at` (timestamptz).
 */
import { DEFAULT_TIMEZONE } from './business-hours'

// "YYYY-MM-DDTHH:mm[:ss]" (T or space) with NO offset -> local wall-clock.
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/
// Same shape but with an explicit offset ("Z", "+05:00", "-0500").
const OFFSET_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0')
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  }
}

/** Offset of `timeZone` from UTC, in minutes, at the instant `date`. */
function offsetMinutes(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60_000)
}

const pad = (n: number) => String(n).padStart(2, '0')

/** "YYYY-MM-DD HH:mm" for `date` as seen in `timeZone`. */
export function formatInZone(date: Date, timeZone: string = DEFAULT_TIMEZONE): string {
  const p = zonedParts(date, timeZone)
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`
}

/** English weekday name ("Friday") of `date` in `timeZone`. */
export function weekdayInZone(date: Date, timeZone: string = DEFAULT_TIMEZONE): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(date)
}

/**
 * Parses a date+time string into an absolute instant.
 *  - With an explicit offset/"Z": taken as-is.
 *  - Without one: interpreted as wall-clock time in `timeZone`.
 * The time of day is mandatory (a bare date returns null) so a model can
 * never book "a day" by accident. Returns null for anything invalid,
 * including dates that do not exist (2026-02-31) or local times skipped by
 * a DST jump.
 */
export function parseDateTimeInZone(input: string, timeZone: string = DEFAULT_TIMEZONE): Date | null {
  const raw = input.trim()
  if (!raw) return null

  if (OFFSET_RE.test(raw)) {
    const d = new Date(raw.replace(' ', 'T'))
    return Number.isNaN(d.getTime()) ? null : d
  }

  const m = LOCAL_RE.exec(raw)
  if (!m) return null
  const [year, month, day, hour, minute] = [m[1], m[2], m[3], m[4], m[5]].map(Number)
  const second = m[6] ? Number(m[6]) : 0
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null
  }

  try {
    const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second)
    // Two passes so the offset is the one in force at the resulting instant
    // (matters around DST changes).
    let instant = new Date(wallAsUtc - offsetMinutes(new Date(wallAsUtc), timeZone) * 60_000)
    instant = new Date(wallAsUtc - offsetMinutes(instant, timeZone) * 60_000)

    // Round trip: rejects 2026-02-31 (Date.UTC rolls it over) and DST gaps.
    const back = zonedParts(instant, timeZone)
    if (
      back.year !== year ||
      back.month !== month ||
      back.day !== day ||
      back.hour !== hour ||
      back.minute !== minute
    ) {
      return null
    }
    return instant
  } catch {
    // Unknown timezone name etc.
    return null
  }
}
