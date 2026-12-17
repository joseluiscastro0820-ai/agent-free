import { describe, it, expect } from 'vitest'
import { formatInZone, parseDateTimeInZone, weekdayInZone } from './zoned'

describe('parseDateTimeInZone', () => {
  it('reads a local wall-clock time in Bogota (UTC-5)', () => {
    const d = parseDateTimeInZone('2026-12-20T15:00', 'America/Bogota')
    expect(d?.toISOString()).toBe('2026-12-20T20:00:00.000Z')
  })

  it('accepts a space separator and seconds', () => {
    expect(parseDateTimeInZone('2026-12-20 09:30:15', 'America/Bogota')?.toISOString()).toBe(
      '2026-12-20T14:30:15.000Z',
    )
  })

  it('handles zones with another offset and DST (Madrid winter = UTC+1, summer = UTC+2)', () => {
    expect(parseDateTimeInZone('2026-12-20T15:00', 'Europe/Madrid')?.toISOString()).toBe('2026-12-20T14:00:00.000Z')
    expect(parseDateTimeInZone('2026-07-20T15:00', 'Europe/Madrid')?.toISOString()).toBe('2026-07-20T13:00:00.000Z')
  })

  it('keeps an explicit offset or Z as-is, ignoring the zone', () => {
    expect(parseDateTimeInZone('2026-12-20T15:00:00Z', 'America/Bogota')?.toISOString()).toBe(
      '2026-12-20T15:00:00.000Z',
    )
    expect(parseDateTimeInZone('2026-12-20T15:00:00-05:00', 'Europe/Madrid')?.toISOString()).toBe(
      '2026-12-20T20:00:00.000Z',
    )
  })

  it('rejects a bare date, garbage and impossible dates/times', () => {
    expect(parseDateTimeInZone('2026-12-20', 'America/Bogota')).toBeNull()
    expect(parseDateTimeInZone('mañana a las 3', 'America/Bogota')).toBeNull()
    expect(parseDateTimeInZone('', 'America/Bogota')).toBeNull()
    expect(parseDateTimeInZone('2026-02-31T10:00', 'America/Bogota')).toBeNull()
    expect(parseDateTimeInZone('2026-12-20T25:00', 'America/Bogota')).toBeNull()
    expect(parseDateTimeInZone('2026-13-20T10:00', 'America/Bogota')).toBeNull()
  })

  it('rejects a local time skipped by a DST jump', () => {
    // 2026-03-29 02:30 does not exist in Madrid (clocks go 02:00 -> 03:00).
    expect(parseDateTimeInZone('2026-03-29T02:30', 'Europe/Madrid')).toBeNull()
  })

  it('returns null for an unknown timezone instead of throwing', () => {
    expect(parseDateTimeInZone('2026-12-20T15:00', 'Mars/Olympus')).toBeNull()
  })
})

describe('formatInZone / weekdayInZone', () => {
  it('round-trips with parseDateTimeInZone', () => {
    const d = parseDateTimeInZone('2026-12-20T15:05', 'America/Bogota')!
    expect(formatInZone(d, 'America/Bogota')).toBe('2026-12-20 15:05')
  })

  it('formats midnight as 00:00 (not 24:00)', () => {
    const d = parseDateTimeInZone('2026-12-21T00:00', 'America/Bogota')!
    expect(formatInZone(d, 'America/Bogota')).toBe('2026-12-21 00:00')
  })

  it('names the weekday in the given zone', () => {
    // 2026-12-20 is a Sunday; 03:00 UTC on the 21st is still Sunday evening in Bogota.
    const d = new Date('2026-12-21T03:00:00Z')
    expect(weekdayInZone(d, 'America/Bogota')).toBe('Sunday')
    expect(weekdayInZone(d, 'UTC')).toBe('Monday')
  })
})
