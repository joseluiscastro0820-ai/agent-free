import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { BOARD_COLUMN_LIMIT, fetchBoard } from './queries'

type Call = { table: string; eq: Record<string, unknown>; order: unknown[]; limit?: number; selectOpts?: unknown }

/** Cliente falso: devuelve filas/conteo según el board_state filtrado. */
function fakeClient(byState: Record<string, { rows: unknown[]; count: number } | { error: string }>) {
  const calls: Call[] = []
  const client = {
    from(table: string) {
      const call: Call = { table, eq: {}, order: [] }
      calls.push(call)
      const builder: Record<string, unknown> = {
        select: (_cols: string, opts: unknown) => {
          call.selectOpts = opts
          return builder
        },
        eq: (col: string, val: unknown) => {
          call.eq[col] = val
          return builder
        },
        order: (col: string, opts: unknown) => {
          call.order.push([col, opts])
          return builder
        },
        limit: (n: number) => {
          call.limit = n
          const r = byState[call.eq.board_state as string]
          if (r && 'error' in r) return Promise.resolve({ data: null, error: { message: r.error }, count: null })
          return Promise.resolve({ data: r?.rows ?? [], error: null, count: r?.count ?? 0 })
        },
      }
      return builder
    },
  }
  return { client: client as unknown as SupabaseClient, calls }
}

describe('fetchBoard', () => {
  it('lee la vista por estado, filtra por cuenta, ordena y limita a 200', async () => {
    const { client, calls } = fakeClient({
      needs_human: { rows: [{ conversation_id: 'a' }], count: 1 },
      waiting: { rows: [{ conversation_id: 'b' }, { conversation_id: 'c' }], count: 450 },
    })
    const board = await fetchBoard(client, 'acc-1')

    expect(calls.map((c) => c.eq.board_state).sort()).toEqual(
      ['answered', 'needs_human', 'scheduled', 'waiting'],
    )
    for (const c of calls) {
      expect(c.table).toBe('conversation_board')
      expect(c.eq.account_id).toBe('acc-1')
      expect(c.limit).toBe(BOARD_COLUMN_LIMIT)
      expect(c.order[0]).toEqual(['last_message_at', { ascending: false, nullsFirst: false }])
      expect(c.selectOpts).toEqual({ count: 'exact' })
    }
    expect(board.counts).toMatchObject({ needs_human: 1, waiting: 450, scheduled: 0, answered: 0, closed: 0 })
    expect(board.truncated.waiting).toBe(true)
    expect(board.truncated.needs_human).toBe(false)
    expect(board.rows.waiting).toHaveLength(2)
  })

  it('oculta las cerradas por defecto y las incluye con includeClosed', async () => {
    const a = fakeClient({})
    await fetchBoard(a.client, 'acc-1')
    expect(a.calls.some((c) => c.eq.board_state === 'closed')).toBe(false)

    const b = fakeClient({ closed: { rows: [{ conversation_id: 'z' }], count: 1 } })
    const board = await fetchBoard(b.client, 'acc-1', { includeClosed: true })
    expect(b.calls.some((c) => c.eq.board_state === 'closed')).toBe(true)
    expect(board.counts.closed).toBe(1)
  })

  it('lanza si Supabase devuelve error', async () => {
    const { client } = fakeClient({ waiting: { error: 'boom' } })
    await expect(fetchBoard(client, 'acc-1')).rejects.toThrow(/waiting.*boom/)
    vi.restoreAllMocks()
  })
})
