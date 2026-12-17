/**
 * Logica pura de presentacion del tablero automatico: convierte las filas de
 * la vista `conversation_board` (+ nombres de contacto + vista previa del
 * ultimo mensaje) en tarjetas agrupadas por columna. Sin React ni Supabase.
 */

import type { BoardRow, BoardState } from '@/types'
import { BOARD_COLUMNS, type BoardRows } from '@/lib/board/queries'
import type { BoardContact } from '@/lib/board/queries'

export interface BoardCard {
  conversationId: string
  contactId: string
  /** Nombre del contacto, o su telefono, o null si aun no se cargo / no tiene. */
  name: string | null
  /** Texto crudo del ultimo mensaje (puede ser "[image]"; la UI lo traduce). */
  preview: string | null
  lastMessageAt: string | null
  unreadCount: number
  /** Solo se llena en la columna needs_human. */
  handoffSummary: string | null
  nextAppointmentAt: string | null
  state: BoardState
}

export type BoardCardColumns = Record<BoardState, BoardCard[]>

/** Columnas a dibujar, en orden. 'closed' solo si el interruptor esta activo. */
export function visibleBoardStates(includeClosed: boolean): BoardState[] {
  return includeClosed ? [...BOARD_COLUMNS, 'closed'] : [...BOARD_COLUMNS]
}

/** Nombre a mostrar de un contacto: nombre, si no telefono, si no null. */
export function contactDisplayName(contact: BoardContact | undefined): string | null {
  const name = contact?.name?.trim()
  if (name) return name
  const phone = contact?.phone?.trim()
  return phone || null
}

export function toBoardCard(
  row: BoardRow,
  contact: BoardContact | undefined,
  preview: string | null | undefined,
): BoardCard {
  const summary = row.ai_handoff_summary?.trim() || null
  return {
    conversationId: row.conversation_id,
    contactId: row.contact_id,
    name: contactDisplayName(contact),
    preview: preview?.trim() ? preview : null,
    lastMessageAt: row.last_message_at,
    unreadCount: row.unread_count > 0 ? row.unread_count : 0,
    handoffSummary: row.board_state === 'needs_human' ? summary : null,
    nextAppointmentAt: row.next_appointment_at,
    state: row.board_state,
  }
}

/**
 * Agrupa todas las filas por columna, conservando el orden recibido.
 * `previews` se indexa con `previewCacheKey(row)`.
 */
export function groupBoardCards(
  rows: BoardRows,
  contacts: ReadonlyMap<string, BoardContact>,
  previews: ReadonlyMap<string, string>,
): BoardCardColumns {
  const out: BoardCardColumns = {
    waiting: [],
    answered: [],
    scheduled: [],
    needs_human: [],
    closed: [],
  }
  for (const state of Object.keys(out) as BoardState[]) {
    out[state] = (rows[state] ?? []).map((row) =>
      toBoardCard(row, contacts.get(row.contact_id), previews.get(previewCacheKey(row))),
    )
  }
  return out
}

/**
 * Clave de cache de la vista previa: cambia cuando llega un mensaje nuevo
 * (last_message_at), asi la tarjeta no se queda con el texto viejo.
 */
export function previewCacheKey(row: Pick<BoardRow, 'conversation_id' | 'last_message_at'>): string {
  return `${row.conversation_id}@${row.last_message_at ?? ''}`
}

/**
 * Contactos y vistas previas de las tarjetas visibles que aun no estan en
 * cache. `previews` lleva el id de la conversacion y la clave de cache bajo la
 * que se debe guardar el texto.
 */
export function missingDetailIds(
  rows: BoardRows,
  states: readonly BoardState[],
  knownContacts: ReadonlyMap<string, unknown>,
  knownPreviews: ReadonlyMap<string, unknown>,
): { contactIds: string[]; previews: { conversationId: string; key: string }[] } {
  const contactIds = new Set<string>()
  const previews = new Map<string, string>()
  for (const state of states) {
    for (const row of rows[state] ?? []) {
      if (row.contact_id && !knownContacts.has(row.contact_id)) contactIds.add(row.contact_id)
      const key = previewCacheKey(row)
      if (!knownPreviews.has(key)) previews.set(row.conversation_id, key)
    }
  }
  return {
    contactIds: [...contactIds],
    previews: [...previews].map(([conversationId, key]) => ({ conversationId, key })),
  }
}
