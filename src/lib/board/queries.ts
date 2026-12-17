/**
 * Consultas del "Tablero automático de conversaciones".
 *
 * CONTRATO PARA LA UI (vista SQL `conversation_board`, migración 067)
 * -------------------------------------------------------------------
 * La vista es de solo lectura, con `security_invoker = true` (respeta el
 * RLS del usuario). Una fila por conversación:
 *
 *   conversation_id           uuid
 *   account_id                uuid
 *   contact_id                uuid        (nombre/teléfono: ver fetchBoardContacts)
 *   status                    'open' | 'pending' | 'closed'   (conversations.status)
 *   board_state               'waiting' | 'answered' | 'scheduled' | 'needs_human' | 'closed'
 *   last_message_at           timestamptz | null
 *   last_message_sender_type  'customer' | 'agent' | 'bot' | null
 *   last_inbound_at           timestamptz | null   (último mensaje del cliente)
 *   last_agent_at             timestamptz | null   (último mensaje de un agente humano)
 *   next_appointment_at       timestamptz | null   (próxima cita futura no cancelada)
 *   ai_handoff_summary        text | null          (nota que dejó la IA al traspasar)
 *   assigned_to               uuid | null          (conversations.assigned_agent_id)
 *   unread_count              integer
 *
 * Mapa de columnas de la UI (textos i18n los pone el agente de UI):
 *   waiting -> "Sin contestar" · answered -> "Contestada" ·
 *   scheduled -> "Agendada" · needs_human -> "Requiere humano".
 *   'closed' se oculta por defecto (fetchBoard({ includeClosed: true }) la trae).
 *
 * Ejemplos de uso
 * ---------------
 *   // Servidor o cliente (cualquier SupabaseClient con sesión del usuario):
 *   const { rows, counts, truncated } = await fetchBoard(supabase, accountId)
 *   rows.needs_human   // BoardRow[] (máx. 200, más reciente primero)
 *   counts.waiting     // total REAL de esa columna (puede ser > 200)
 *   truncated.waiting  // true si hay más de las 200 mostradas
 *
 *   // Tiempo real en un componente cliente:
 *   const { rows, counts, loading, error, refresh } = useBoard(accountId)
 *
 *   // Nombres de los contactos de las tarjetas:
 *   const contacts = await fetchBoardContacts(supabase, ids)   // Map<id,{name,phone}>
 *
 *   // Crear / cancelar cita manual (la conversación pasa sola a "Agendada"):
 *   fetch('/api/appointments', { method: 'POST', body: JSON.stringify({
 *     conversation_id, starts_at: '2026-12-20T15:00:00-05:00', title: 'Entrega' }) })
 *   fetch('/api/appointments', { method: 'PATCH', body: JSON.stringify({
 *     id, status: 'cancelled' | 'done' }) })
 *
 * Las reglas del estado están en src/lib/board/board-state.ts
 * (`computeBoardState`), idénticas a las de la vista.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { BoardRow, BoardState } from '@/types'

/** Máximo de tarjetas por columna que trae `fetchBoard`. */
export const BOARD_COLUMN_LIMIT = 200

/** Columnas visibles por defecto, en el orden del tablero. 'closed' va aparte. */
export const BOARD_COLUMNS: readonly BoardState[] = [
  'needs_human',
  'waiting',
  'scheduled',
  'answered',
] as const

export type BoardRows = Record<BoardState, BoardRow[]>
export type BoardCounts = Record<BoardState, number>
export type BoardTruncated = Record<BoardState, boolean>

export interface BoardResult {
  /** Tarjetas por estado (máx. BOARD_COLUMN_LIMIT, más reciente primero). */
  rows: BoardRows
  /** Total real por estado (sin límite). 'closed' = 0 si no se pidió. */
  counts: BoardCounts
  /** true si la columna tiene más filas que las devueltas. */
  truncated: BoardTruncated
}

export interface FetchBoardOptions {
  /** Incluir las conversaciones cerradas (por defecto se omiten). */
  includeClosed?: boolean
  /** Máximo de filas por estado (por defecto BOARD_COLUMN_LIMIT). */
  limit?: number
}

export function emptyBoard(): BoardResult {
  return {
    rows: { waiting: [], answered: [], scheduled: [], needs_human: [], closed: [] },
    counts: { waiting: 0, answered: 0, scheduled: 0, needs_human: 0, closed: 0 },
    truncated: {
      waiting: false,
      answered: false,
      scheduled: false,
      needs_human: false,
      closed: false,
    },
  }
}

/**
 * Lee la vista `conversation_board` de la cuenta: una consulta por estado
 * (en paralelo), cada una limitada y ordenada por `last_message_at` desc,
 * más el conteo exacto por estado. Lanza si Supabase devuelve error.
 */
export async function fetchBoard(
  supabase: SupabaseClient,
  accountId: string,
  options: FetchBoardOptions = {},
): Promise<BoardResult> {
  const limit = options.limit ?? BOARD_COLUMN_LIMIT
  const states: BoardState[] = options.includeClosed
    ? [...BOARD_COLUMNS, 'closed']
    : [...BOARD_COLUMNS]

  const results = await Promise.all(
    states.map(async (state) => {
      const { data, error, count } = await supabase
        .from('conversation_board')
        .select('*', { count: 'exact' })
        .eq('account_id', accountId)
        .eq('board_state', state)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .order('conversation_id', { ascending: true })
        .limit(limit)
      if (error) throw new Error(`fetchBoard(${state}): ${error.message}`)
      return { state, rows: (data ?? []) as BoardRow[], count: count ?? (data?.length ?? 0) }
    }),
  )

  const board = emptyBoard()
  for (const r of results) {
    board.rows[r.state] = r.rows
    board.counts[r.state] = r.count
    board.truncated[r.state] = r.count > r.rows.length
  }
  return board
}

export interface BoardContact {
  name: string | null
  phone: string | null
}

/** Nombre y teléfono de los contactos de las tarjetas (una sola consulta). */
export async function fetchBoardContacts(
  supabase: SupabaseClient,
  contactIds: string[],
): Promise<Map<string, BoardContact>> {
  const map = new Map<string, BoardContact>()
  const ids = Array.from(new Set(contactIds.filter(Boolean)))
  if (ids.length === 0) return map

  // `.in()` va en la URL: se parte en lotes para no pasar el límite de longitud.
  const CHUNK = 100
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase
      .from('contacts')
      .select('id, name, phone')
      .in('id', ids.slice(i, i + CHUNK))
    if (error) throw new Error(`fetchBoardContacts: ${error.message}`)
    for (const c of (data ?? []) as { id: string; name: string | null; phone: string | null }[]) {
      map.set(c.id, { name: c.name, phone: c.phone })
    }
  }
  return map
}
