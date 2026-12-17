import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const maybeSendDispatchTerms = vi.fn()
vi.mock('@/lib/deals/dispatch-terms', () => ({
  maybeSendDispatchTerms: (...args: unknown[]) => maybeSendDispatchTerms(...args),
}))

import { moveDealToStage } from './move-stage'

function fakeClient(result: { error: { message: string } | null }) {
  const calls: { table: string; patch?: unknown; eq?: [string, unknown] }[] = []
  const client = {
    from(table: string) {
      const call: (typeof calls)[number] = { table }
      calls.push(call)
      return {
        update(patch: unknown) {
          call.patch = patch
          return {
            eq(col: string, val: unknown) {
              call.eq = [col, val]
              return Promise.resolve(result)
            },
          }
        },
      }
    },
  }
  return { client: client as unknown as SupabaseClient, calls }
}

describe('moveDealToStage', () => {
  beforeEach(() => maybeSendDispatchTerms.mockReset())

  it('actualiza solo stage_id y dispara el aviso de condiciones', async () => {
    const { client, calls } = fakeClient({ error: null })
    const res = await moveDealToStage(client, 'deal-1', 'stage-2')
    expect(res).toEqual({ ok: true })
    expect(calls).toEqual([{ table: 'deals', patch: { stage_id: 'stage-2' }, eq: ['id', 'deal-1'] }])
    expect(maybeSendDispatchTerms).toHaveBeenCalledWith(client, 'deal-1', 'stage-2')
  })

  it('si el UPDATE falla devuelve el error y NO avisa al cliente', async () => {
    const { client } = fakeClient({ error: { message: 'rls' } })
    const res = await moveDealToStage(client, 'deal-1', 'stage-2')
    expect(res).toEqual({ ok: false, error: 'rls' })
    expect(maybeSendDispatchTerms).not.toHaveBeenCalled()
  })
})
