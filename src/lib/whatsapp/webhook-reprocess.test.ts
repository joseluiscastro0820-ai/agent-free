import { afterEach, describe, expect, it, vi } from 'vitest'
import { REPROCESS_DEFAULTS, reprocessWebhookInbox } from './webhook-reprocess'

afterEach(() => vi.restoreAllMocks())

interface Row {
  id: string
  payload: unknown
  attempts: number | null
  last_error: string | null
}

interface Cfg {
  rows?: Row[]
  listError?: { message: string }
  /** ids whose claim UPDATE matches no row (another run won). */
  lostClaims?: string[]
  exhausted?: number
}

/** Thenable query-builder stand-in that records what each query asked for. */
function makeDb(cfg: Cfg) {
  const log = {
    list: [] as Record<string, unknown>[],
    claims: [] as { id: unknown; patch: unknown; filters: Record<string, unknown> }[],
    finals: [] as { id: unknown; patch: Record<string, unknown> }[],
  }
  return {
    log,
    from: (table: string) => {
      expect(table).toBe('webhook_events_inbox')
      const f: Record<string, unknown> = {}
      let kind: 'list' | 'count' | 'update' | '' = ''
      let patch: Record<string, unknown> = {}
      let returning = false
      const b = {
        select(_cols: string, opts?: { head?: boolean }) {
          if (kind === 'update') returning = true
          else kind = opts?.head ? 'count' : 'list'
          return b
        },
        update(p: Record<string, unknown>) {
          kind = 'update'
          patch = p
          return b
        },
        in(col: string, v: unknown) {
          f[`${col}_in`] = v
          return b
        },
        eq(col: string, v: unknown) {
          f[col] = v
          return b
        },
        lt(col: string, v: unknown) {
          f[`${col}_lt`] = v
          return b
        },
        gte(col: string, v: unknown) {
          f[`${col}_gte`] = v
          return b
        },
        order() {
          return b
        },
        limit(n: number) {
          f.limit = n
          return b
        },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          let result: unknown
          if (kind === 'list') {
            log.list.push({ ...f })
            result = cfg.listError
              ? { data: null, error: cfg.listError }
              : { data: cfg.rows ?? [], error: null }
          } else if (kind === 'count') {
            result = { count: cfg.exhausted ?? 0, error: null }
          } else if (returning) {
            log.claims.push({ id: f.id, patch, filters: { ...f } })
            const lost = (cfg.lostClaims ?? []).includes(f.id as string)
            result = { data: lost ? [] : [{ id: f.id }], error: null }
          } else {
            log.finals.push({ id: f.id, patch })
            result = { error: null }
          }
          return Promise.resolve(result).then(resolve, reject)
        },
      }
      return b
    },
  }
}

const row = (id: string, attempts = 1, last_error: string | null = 'boom'): Row => ({
  id,
  payload: { entry: [{ id }] },
  attempts,
  last_error,
})

describe('reprocessWebhookInbox', () => {
  it('queries failed/pending rows older than 5 min with attempts < 5, oldest first, max 10', async () => {
    const db = makeDb({ rows: [] })
    const now = Date.parse('2026-12-17T12:00:00Z')
    const s = await reprocessWebhookInbox(db as never, vi.fn(), { now: () => now })
    expect(s).toMatchObject({ picked: 0, done: 0, failed: 0, skipped: 0 })
    expect(db.log.list[0]).toMatchObject({
      status_in: ['failed', 'pending'],
      received_at_lt: new Date(now - REPROCESS_DEFAULTS.minAgeMs).toISOString(),
      attempts_lt: 5,
      limit: 10,
    })
  })

  it('claims with attempts+1 (compare-and-swap), replays and marks done keeping the old error as a note', async () => {
    const db = makeDb({ rows: [row('a', 2, 'ECONNRESET')] })
    const processPayload = vi.fn(async () => {})
    const s = await reprocessWebhookInbox(db as never, processPayload)
    expect(processPayload).toHaveBeenCalledWith({ entry: [{ id: 'a' }] })
    expect(db.log.claims[0]).toMatchObject({
      id: 'a',
      patch: { attempts: 3 },
      filters: { attempts: 2, status_in: ['failed', 'pending'] },
    })
    expect(db.log.finals[0].patch).toMatchObject({ status: 'done' })
    expect(String(db.log.finals[0].patch.last_error)).toContain('ECONNRESET')
    expect(String(db.log.finals[0].patch.last_error)).toContain('intento 3')
    expect(s).toMatchObject({ picked: 1, done: 1, failed: 0, skipped: 0 })
  })

  it('clears last_error when a previously clean pending row replays fine', async () => {
    const db = makeDb({ rows: [row('p', 1, null)] })
    await reprocessWebhookInbox(db as never, vi.fn(async () => {}))
    expect(db.log.finals[0].patch).toEqual({ status: 'done', last_error: null })
  })

  it('marks failed with the error text when the replay throws, and keeps going', async () => {
    const db = makeDb({ rows: [row('a'), row('b')] })
    const processPayload = vi
      .fn<(p: unknown) => Promise<void>>()
      .mockRejectedValueOnce(new Error('meta 500'))
      .mockResolvedValueOnce(undefined)
    const s = await reprocessWebhookInbox(db as never, processPayload)
    expect(db.log.finals[0]).toMatchObject({
      id: 'a',
      patch: { status: 'failed', last_error: 'meta 500' },
    })
    expect(db.log.finals[1].patch).toMatchObject({ status: 'done' })
    expect(s).toMatchObject({ picked: 2, done: 1, failed: 1 })
  })

  it('skips a row whose claim was won by a concurrent run (never replays it)', async () => {
    const db = makeDb({ rows: [row('a'), row('b')], lostClaims: ['a'] })
    const processPayload = vi.fn(async () => {})
    const s = await reprocessWebhookInbox(db as never, processPayload)
    expect(processPayload).toHaveBeenCalledTimes(1)
    expect(db.log.finals.map((x) => x.id)).toEqual(['b'])
    expect(s).toMatchObject({ picked: 2, done: 1, skipped: 1 })
  })

  it('stops starting new rows once the time budget is used up', async () => {
    const db = makeDb({ rows: [row('a'), row('b'), row('c')] })
    let t = 0
    const processPayload = vi.fn(async () => {
      t += 30_000 // each replay "takes" 30 s
    })
    const s = await reprocessWebhookInbox(db as never, processPayload, {
      now: () => t,
      budgetMs: 45_000,
    })
    expect(processPayload).toHaveBeenCalledTimes(2)
    expect(s).toMatchObject({ picked: 3, done: 2, skipped: 1 })
  })

  it('reports an error summary (never throws) when the listing query fails', async () => {
    const db = makeDb({ listError: { message: 'relation does not exist' } })
    const processPayload = vi.fn()
    const s = await reprocessWebhookInbox(db as never, processPayload)
    expect(s.error).toBe('relation does not exist')
    expect(processPayload).not.toHaveBeenCalled()
  })

  it('reports how many unresolved rows are out of attempts', async () => {
    const db = makeDb({ rows: [], exhausted: 3 })
    const s = await reprocessWebhookInbox(db as never, vi.fn())
    expect(s.exhausted).toBe(3)
  })
})
