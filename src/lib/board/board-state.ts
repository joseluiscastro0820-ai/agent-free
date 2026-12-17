/**
 * Estado del "Tablero automático de conversaciones".
 *
 * Implementa EXACTAMENTE las mismas reglas que la vista SQL
 * `conversation_board` (supabase/migrations/067_conversation_board.sql).
 * Si cambias una, cambia la otra y sus pruebas. Sirve para pruebas y para
 * la actualización optimista en el cliente.
 *
 * Prioridad (la primera que aplica gana):
 *   0. status = 'closed'                                  -> closed
 *   1. IA apagada y ningún mensaje de agente humano
 *      posterior al traspaso/pausa                        -> needs_human
 *   2. Último mensaje del cliente                         -> waiting
 *   3. Cita futura (scheduled, starts_at > now)           -> scheduled
 *   4. Cualquier otro caso                                -> answered
 *
 * "IA apagada" (`isAiOff`): traspaso vigente (`ai_handoff_summary` no
 * vacío) o `ai_autoreply_disabled` con la pausa no vencida. OJO:
 * /api/whatsapp/send también pone ai_autoreply_disabled=true cuando un
 * humano responde, por eso la regla 1 exige que NO haya mensaje de agente
 * posterior a `aiRefAt`.
 *
 * `aiRefAt` = max sobre conversation_events de 'ai_handoff' (created_at) y
 * 'ai_paused' (created_at menos 60 s; el margen cubre que el mensaje del
 * humano se guarda milisegundos antes de que el trigger registre la
 * pausa). Ver `computeAiRefAt`. Si es null, cualquier mensaje de agente
 * cuenta como posterior.
 */

import type { BoardState, SenderType } from '@/types'

/** Margen (ms) restado al evento 'ai_paused'. Igual que `interval '60 seconds'` en la vista. */
export const AI_PAUSED_GRACE_MS = 60_000

export interface BoardAppointmentInput {
  starts_at: string | Date
  status: 'scheduled' | 'done' | 'cancelled'
}

export interface BoardAiEventInput {
  type: 'ai_handoff' | 'ai_paused' | string
  created_at: string | Date
}

export interface BoardStateInput {
  /** conversations.status */
  status: 'open' | 'pending' | 'closed'
  /** conversations.ai_autoreply_disabled */
  aiAutoreplyDisabled?: boolean | null
  /** conversations.ai_paused_until (null = sin vencimiento) */
  aiPausedUntil?: string | Date | null
  /** conversations.ai_handoff_summary */
  aiHandoffSummary?: string | null
  /** Momento de referencia del traspaso/pausa (ver `computeAiRefAt`); null si no hay eventos. */
  aiRefAt?: string | Date | null
  /** sender_type del último mensaje de la conversación (null = sin mensajes). */
  lastMessageSenderType?: SenderType | null
  /** created_at del último mensaje con sender_type = 'agent' (null = nunca). */
  lastAgentAt?: string | Date | null
  /** Citas de la conversación (se filtran aquí: scheduled y futuras). */
  appointments?: BoardAppointmentInput[]
  /** Reloj inyectable para pruebas; por defecto `new Date()`. */
  now?: Date
}

function ms(value: string | Date | null | undefined): number | null {
  if (value == null) return null
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(t) ? null : t
}

/** max(ai_handoff.created_at, ai_paused.created_at - 60 s) en ms, o null si no hay eventos. */
export function computeAiRefAt(events: BoardAiEventInput[]): number | null {
  let best: number | null = null
  for (const e of events) {
    const t = ms(e.created_at)
    if (t == null) continue
    let v: number
    if (e.type === 'ai_handoff') v = t
    else if (e.type === 'ai_paused') v = t - AI_PAUSED_GRACE_MS
    else continue
    if (best == null || v > best) best = v
  }
  return best
}

/** ¿La IA está apagada en esta conversación? (traspaso vigente o pausa no vencida) */
export function isAiOff(input: Pick<
  BoardStateInput,
  'aiAutoreplyDisabled' | 'aiPausedUntil' | 'aiHandoffSummary' | 'now'
>): boolean {
  const now = (input.now ?? new Date()).getTime()
  if ((input.aiHandoffSummary ?? '') !== '') return true
  if (!input.aiAutoreplyDisabled) return false
  const until = ms(input.aiPausedUntil)
  // Sin vencimiento (null) o pausa todavía vigente. Fecha ilegible = sin vencimiento.
  return until == null || until > now
}

/** Próxima cita: la más cercana con status 'scheduled' y starts_at > now, o null. */
export function nextAppointmentAt(
  appointments: BoardAppointmentInput[] | undefined,
  now: Date = new Date(),
): number | null {
  let best: number | null = null
  for (const a of appointments ?? []) {
    if (a.status !== 'scheduled') continue
    const t = ms(a.starts_at)
    if (t == null || t <= now.getTime()) continue
    if (best == null || t < best) best = t
  }
  return best
}

export function computeBoardState(input: BoardStateInput): BoardState {
  const now = input.now ?? new Date()

  if (input.status === 'closed') return 'closed'

  if (isAiOff({ ...input, now })) {
    const lastAgent = ms(input.lastAgentAt)
    const ref = ms(input.aiRefAt)
    const humanReplied = lastAgent != null && (ref == null || lastAgent > ref)
    if (!humanReplied) return 'needs_human'
  }

  if (input.lastMessageSenderType === 'customer') return 'waiting'

  if (nextAppointmentAt(input.appointments, now) != null) return 'scheduled'

  return 'answered'
}
