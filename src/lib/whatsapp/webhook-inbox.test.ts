import { describe, it, expect, vi, afterEach } from 'vitest'
import { describeWebhookError, recordWebhookEvent, finishWebhookEvent } from './webhook-inbox'

afterEach(() => vi.restoreAllMocks())

/** insert(...).select().single() and update(...).eq() stand-in. */
function fakeDb(opts: { insert?: { data: unknown; error: unknown } | 'throw'; update?: { error: unknown } | 'throw' }) {
  const calls = { inserted: [] as unknown[], updated: [] as { patch: unknown; id: unknown }[] }
  return {
    calls,
    from: () => ({
      insert: (row: unknown) => {
        calls.inserted.push(row)
        return {
          select: () => ({
            single: () => {
              if (opts.insert === 'throw') throw new Error('network down')
              return Promise.resolve(opts.insert ?? { data: { id: 'evt-1' }, error: null })
            },
          }),
        }
      },
      update: (patch: unknown) => ({
        eq: (_col: string, id: unknown) => {
          calls.updated.push({ patch, id })
          if (opts.update === 'throw') throw new Error('network down')
          return Promise.resolve(opts.update ?? { error: null })
        },
      }),
    }),
  }
}

describe('describeWebhookError', () => {
  it('uses the message of an Error, String() otherwise, and caps the length', () => {
    expect(describeWebhookError(new Error('boom'))).toBe('boom')
    expect(describeWebhookError('plain')).toBe('plain')
    expect(describeWebhookError(new Error('x'.repeat(5000))).length).toBe(2001)
  })
})

describe('recordWebhookEvent', () => {
  it('stores the payload as pending with attempts = 1 and returns the id', async () => {
    const db = fakeDb({})
    const payload = { entry: [{ id: 'e1' }] }
    const id = await recordWebhookEvent(db as never, payload)
    expect(id).toBe('evt-1')
    expect(db.calls.inserted[0]).toEqual({ payload, status: 'pending', attempts: 1 })
  })

  it('returns null (never throws) when the insert errors, e.g. migration 066 not applied', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const db = fakeDb({ insert: { data: null, error: { message: 'relation does not exist' } } })
    expect(await recordWebhookEvent(db as never, {})).toBeNull()
  })

  it('returns null (never throws) when the client itself throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await recordWebhookEvent(fakeDb({ insert: 'throw' }) as never, {})).toBeNull()
  })
})

describe('finishWebhookEvent', () => {
  it("marks 'done' and clears last_error on success", async () => {
    const db = fakeDb({})
    await finishWebhookEvent(db as never, 'evt-1')
    expect(db.calls.updated).toEqual([{ patch: { status: 'done', last_error: null }, id: 'evt-1' }])
  })

  it("marks 'failed' with the error text on failure", async () => {
    const db = fakeDb({})
    await finishWebhookEvent(db as never, 'evt-1', new Error('insert failed'))
    expect(db.calls.updated[0].patch).toEqual({ status: 'failed', last_error: 'insert failed' })
  })

  it('does nothing without an id and never throws if the update fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const db = fakeDb({ update: 'throw' })
    await finishWebhookEvent(db as never, null)
    expect(db.calls.updated).toHaveLength(0)
    await expect(finishWebhookEvent(db as never, 'evt-1')).resolves.toBeUndefined()
  })
})
