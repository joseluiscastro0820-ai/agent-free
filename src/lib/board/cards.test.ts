import { describe, expect, it } from 'vitest'
import type { BoardRow } from '@/types'
import { emptyBoard } from '@/lib/board/queries'
import {
  contactDisplayName,
  groupBoardCards,
  missingDetailIds,
  previewCacheKey,
  toBoardCard,
  visibleBoardStates,
} from './cards'

function row(over: Partial<BoardRow>): BoardRow {
  return {
    conversation_id: 'conv-1',
    account_id: 'acc-1',
    contact_id: 'ct-1',
    status: 'open',
    board_state: 'waiting',
    last_message_at: '2026-12-17T10:00:00Z',
    last_message_sender_type: 'customer',
    last_inbound_at: '2026-12-17T10:00:00Z',
    last_agent_at: null,
    next_appointment_at: null,
    ai_handoff_summary: null,
    assigned_to: null,
    unread_count: 0,
    ...over,
  }
}

describe('visibleBoardStates', () => {
  it('oculta closed por defecto y la agrega al final con el interruptor', () => {
    expect(visibleBoardStates(false)).toEqual(['needs_human', 'waiting', 'scheduled', 'answered'])
    expect(visibleBoardStates(true)).toEqual([
      'needs_human',
      'waiting',
      'scheduled',
      'answered',
      'closed',
    ])
  })
})

describe('contactDisplayName', () => {
  it('prefiere el nombre, luego el telefono, luego null', () => {
    expect(contactDisplayName({ name: ' Ana ', phone: '573001' })).toBe('Ana')
    expect(contactDisplayName({ name: '  ', phone: '573001' })).toBe('573001')
    expect(contactDisplayName({ name: null, phone: null })).toBeNull()
    expect(contactDisplayName(undefined)).toBeNull()
  })
})

describe('toBoardCard', () => {
  it('solo conserva el resumen de la IA en needs_human', () => {
    const summary = 'El cliente quiere negociar el precio'
    const human = toBoardCard(row({ board_state: 'needs_human', ai_handoff_summary: summary }), undefined, 'hola')
    expect(human.handoffSummary).toBe(summary)
    const other = toBoardCard(row({ board_state: 'answered', ai_handoff_summary: summary }), undefined, 'hola')
    expect(other.handoffSummary).toBeNull()
  })

  it('normaliza vista previa vacia y no leidos negativos', () => {
    const c = toBoardCard(row({ unread_count: -3 }), { name: 'Luis', phone: null }, '  ')
    expect(c.preview).toBeNull()
    expect(c.unreadCount).toBe(0)
    expect(c.name).toBe('Luis')
  })
})

describe('groupBoardCards', () => {
  it('agrupa por columna, conserva el orden y cruza contactos y mensajes', () => {
    const board = emptyBoard()
    board.rows.waiting = [
      row({ conversation_id: 'a', contact_id: 'c-a', unread_count: 2 }),
      row({ conversation_id: 'b', contact_id: 'c-b' }),
    ]
    board.rows.scheduled = [
      row({ conversation_id: 'c', contact_id: 'c-c', board_state: 'scheduled', next_appointment_at: '2026-12-20T15:00:00Z' }),
    ]
    const contacts = new Map([
      ['c-a', { name: 'Ana', phone: '1' }],
      ['c-c', { name: null, phone: '3' }],
    ])
    const previews = new Map([[previewCacheKey(board.rows.waiting[0]), 'Hola, ¿precio?']])

    const out = groupBoardCards(board.rows, contacts, previews)

    expect(out.waiting.map((c) => c.conversationId)).toEqual(['a', 'b'])
    expect(out.waiting[0]).toMatchObject({ name: 'Ana', preview: 'Hola, ¿precio?', unreadCount: 2 })
    expect(out.waiting[1]).toMatchObject({ name: null, preview: null })
    expect(out.scheduled[0]).toMatchObject({ name: '3', nextAppointmentAt: '2026-12-20T15:00:00Z' })
    expect(out.answered).toEqual([])
    expect(out.needs_human).toEqual([])
  })
})

describe('missingDetailIds', () => {
  it('pide solo lo que falta y solo de las columnas visibles', () => {
    const board = emptyBoard()
    board.rows.waiting = [
      row({ conversation_id: 'a', contact_id: 'c-a' }),
      row({ conversation_id: 'b', contact_id: 'c-a' }),
    ]
    board.rows.closed = [row({ conversation_id: 'z', contact_id: 'c-z', board_state: 'closed' })]

    const none = missingDetailIds(board.rows, visibleBoardStates(false), new Map(), new Map())
    expect(none.contactIds).toEqual(['c-a'])
    expect(none.previews.map((p) => p.conversationId).sort()).toEqual(['a', 'b'])

    const partial = missingDetailIds(
      board.rows,
      visibleBoardStates(true),
      new Map([['c-a', 1]]),
      new Map([[previewCacheKey(board.rows.waiting[0]), '']]),
    )
    expect(partial.contactIds).toEqual(['c-z'])
    expect(partial.previews.map((p) => p.conversationId).sort()).toEqual(['b', 'z'])
  })

  it('vuelve a pedir la vista previa cuando llega un mensaje nuevo', () => {
    const board = emptyBoard()
    board.rows.waiting = [row({ conversation_id: 'a', last_message_at: '2026-12-17T11:00:00Z' })]
    const old = new Map([['a@2026-12-17T10:00:00Z', 'viejo']])
    const res = missingDetailIds(board.rows, visibleBoardStates(false), new Map([['ct-1', 1]]), old)
    expect(res.previews).toEqual([{ conversationId: 'a', key: 'a@2026-12-17T11:00:00Z' }])
  })
})
