import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MetaApiError } from './meta-api'

const h = vi.hoisted(() => ({
  updates: [] as { patch: Record<string, unknown>; filters: Record<string, unknown> }[],
  updateResult: { data: [{ id: 'cfg-1' }] as unknown, error: null as unknown },
  push: vi.fn(),
}))

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => ({
      update: (patch: Record<string, unknown>) => {
        const entry = { patch, filters: { table } as Record<string, unknown> }
        h.updates.push(entry)
        const chain = {
          eq: (col: string, v: unknown) => ((entry.filters[col] = v), chain),
          select: () => Promise.resolve(h.updateResult),
        }
        return chain
      },
    }),
  }),
}))
vi.mock('@/lib/push/send-push', () => ({ sendAccountPush: h.push }))

import { reportMetaTokenFailure } from './token-health.server'
import { SendMessageError } from './send-message'

const tokenErr = new MetaApiError('Error validating access token: Session has expired', {
  status: 401,
  code: 190,
})

beforeEach(() => {
  h.updates = []
  h.updateResult = { data: [{ id: 'cfg-1' }], error: null }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('reportMetaTokenFailure', () => {
  it('ignores errors that are not an expired token', async () => {
    expect(await reportMetaTokenFailure('acc-1', new Error('boom'))).toBe(false)
    expect(
      await reportMetaTokenFailure(
        'acc-1',
        new MetaApiError('bad param', { status: 400, code: 100 })
      )
    ).toBe(false)
    expect(h.updates).toHaveLength(0)
    expect(h.push).not.toHaveBeenCalled()
  })

  it('marks the config disconnected (only if still connected) and notifies once', async () => {
    expect(await reportMetaTokenFailure('acc-1', tokenErr)).toBe(true)
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0].patch.status).toBe('disconnected')
    expect(String(h.updates[0].patch.last_registration_error)).toContain('190')
    expect(h.updates[0].filters).toMatchObject({
      table: 'whatsapp_config',
      account_id: 'acc-1',
      status: 'connected',
    })
    expect(h.push).toHaveBeenCalledTimes(1)
    expect(h.push.mock.calls[0][0]).toBe('acc-1')
  })

  it('does not notify again when the config was already flagged (no row flipped)', async () => {
    h.updateResult = { data: [], error: null }
    expect(await reportMetaTokenFailure('acc-1', tokenErr)).toBe(true)
    expect(h.push).not.toHaveBeenCalled()
  })

  it('treats code 0 as a token error only together with HTTP 401', async () => {
    await reportMetaTokenFailure('acc-1', new MetaApiError('x', { status: 400, code: 0 }))
    expect(h.updates).toHaveLength(0)
    await reportMetaTokenFailure('acc-1', new MetaApiError('x', { status: 401, code: 0 }))
    expect(h.updates).toHaveLength(1)
  })

  it('unwraps the Meta error carried by a SendMessageError', async () => {
    const wrapped = new SendMessageError('meta_error', 'Meta API error: expired', 502, tokenErr)
    expect(await reportMetaTokenFailure('acc-1', wrapped)).toBe(true)
    expect(h.updates).toHaveLength(1)
    const notMeta = new SendMessageError('meta_error', 'Meta API error: x', 502, new Error('net'))
    expect(await reportMetaTokenFailure('acc-1', notMeta)).toBe(false)
    expect(
      await reportMetaTokenFailure('acc-1', new SendMessageError('outside_24h_window', 'closed', 409))
    ).toBe(false)
    expect(h.updates).toHaveLength(1)
  })

  it('never throws, even when the update fails', async () => {
    h.updateResult = { data: null, error: { message: 'db down' } }
    await expect(reportMetaTokenFailure('acc-1', tokenErr)).resolves.toBe(true)
    expect(h.push).not.toHaveBeenCalled()
  })
})
