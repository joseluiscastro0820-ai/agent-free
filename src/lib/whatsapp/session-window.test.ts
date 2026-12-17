import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkSessionWindow, isSessionExpired } from './session-window'

afterEach(() => vi.restoreAllMocks())

const NOW = Date.parse('2026-12-17T12:00:00Z')
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString()

describe('isSessionExpired', () => {
  it('is open within 24 h and expired from exactly 24 h (same rule as the inbox timer)', () => {
    expect(isSessionExpired(hoursAgo(0), NOW)).toBe(false)
    expect(isSessionExpired(hoursAgo(23.99), NOW)).toBe(false)
    expect(isSessionExpired(hoursAgo(24), NOW)).toBe(true)
    expect(isSessionExpired(hoursAgo(30), NOW)).toBe(true)
  })

  it('is expired when the customer never wrote', () => {
    expect(isSessionExpired(null, NOW)).toBe(true)
    expect(isSessionExpired(undefined, NOW)).toBe(true)
  })

  it('accepts a Date and ignores an unparseable timestamp', () => {
    expect(isSessionExpired(new Date(NOW - 25 * 3_600_000), NOW)).toBe(true)
    expect(isSessionExpired('not-a-date', NOW)).toBe(false)
  })
})

function fakeDb(result: { data: unknown; error: unknown } | 'throw') {
  const seen: Record<string, unknown> = {}
  const chain = {
    select: (c: string) => ((seen.select = c), chain),
    eq: (col: string, v: unknown) => ((seen[col] = v), chain),
    order: () => chain,
    limit: () => chain,
    maybeSingle: () => {
      if (result === 'throw') throw new Error('network down')
      return Promise.resolve(result)
    },
  }
  return { seen, db: { from: () => chain } as never }
}

describe('checkSessionWindow', () => {
  it('asks for the latest CUSTOMER message of that conversation', async () => {
    const { db, seen } = fakeDb({ data: { created_at: hoursAgo(1) }, error: null })
    expect(await checkSessionWindow(db, 'conv-1', NOW)).toEqual({ ok: true })
    expect(seen.conversation_id).toBe('conv-1')
    expect(seen.sender_type).toBe('customer')
  })

  it('rejects when the last inbound is older than 24 h', async () => {
    const last = hoursAgo(26)
    const { db } = fakeDb({ data: { created_at: last }, error: null })
    expect(await checkSessionWindow(db, 'conv-1', NOW)).toEqual({
      ok: false,
      lastInboundAt: last,
    })
  })

  it('rejects when there is no inbound message at all', async () => {
    const { db } = fakeDb({ data: null, error: null })
    expect(await checkSessionWindow(db, 'conv-1', NOW)).toEqual({
      ok: false,
      lastInboundAt: null,
    })
  })

  it('fails open on a DB error or exception', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      await checkSessionWindow(fakeDb({ data: null, error: { message: 'x' } }).db, 'c', NOW)
    ).toEqual({ ok: true })
    expect(await checkSessionWindow(fakeDb('throw').db, 'c', NOW)).toEqual({ ok: true })
  })
})
