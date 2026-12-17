import { describe, expect, it } from 'vitest'
import {
  AI_PAUSED_GRACE_MS,
  computeAiRefAt,
  computeBoardState,
  isAiOff,
  nextAppointmentAt,
  type BoardStateInput,
} from './board-state'

const NOW = new Date('2026-12-17T12:00:00.000Z')
const iso = (offsetMin: number) => new Date(NOW.getTime() + offsetMin * 60_000).toISOString()

function state(partial: Partial<BoardStateInput>) {
  return computeBoardState({ status: 'open', now: NOW, ...partial })
}

describe('computeBoardState — reglas básicas', () => {
  it('el cliente escribe -> waiting (Sin contestar)', () => {
    expect(state({ lastMessageSenderType: 'customer' })).toBe('waiting')
  })

  it('el bot responde -> answered (Contestada)', () => {
    expect(state({ lastMessageSenderType: 'bot' })).toBe('answered')
  })

  it('un agente responde -> answered', () => {
    expect(state({ lastMessageSenderType: 'agent', lastAgentAt: iso(-1) })).toBe('answered')
  })

  it('conversación sin mensajes -> answered (nada pendiente)', () => {
    expect(state({ lastMessageSenderType: null })).toBe('answered')
  })

  it('cerrada -> closed, aunque tenga traspaso, cita o mensaje del cliente', () => {
    expect(
      state({
        status: 'closed',
        lastMessageSenderType: 'customer',
        aiHandoffSummary: 'Quiere hablar con una persona',
        appointments: [{ starts_at: iso(60), status: 'scheduled' }],
      }),
    ).toBe('closed')
  })

  it("status 'pending' se trata como abierta", () => {
    expect(state({ status: 'pending', lastMessageSenderType: 'customer' })).toBe('waiting')
  })
})

describe('computeBoardState — traspaso de IA (needs_human)', () => {
  const handoff = {
    aiAutoreplyDisabled: true,
    aiHandoffSummary: 'El cliente pide una devolución',
    aiRefAt: iso(-30),
  }

  it('traspaso de IA -> needs_human', () => {
    expect(state({ ...handoff, lastMessageSenderType: 'customer' })).toBe('needs_human')
  })

  it('sigue needs_human si el bot responde después del traspaso', () => {
    expect(state({ ...handoff, lastMessageSenderType: 'bot' })).toBe('needs_human')
  })

  it('needs_human tiene prioridad sobre una cita futura', () => {
    expect(
      state({
        ...handoff,
        lastMessageSenderType: 'bot',
        appointments: [{ starts_at: iso(120), status: 'scheduled' }],
      }),
    ).toBe('needs_human')
  })

  it('un humano responde después del traspaso -> sale de needs_human (answered)', () => {
    expect(
      state({ ...handoff, lastMessageSenderType: 'agent', lastAgentAt: iso(-10) }),
    ).toBe('answered')
  })

  it('un humano responde después del traspaso y hay cita futura -> scheduled', () => {
    expect(
      state({
        ...handoff,
        lastMessageSenderType: 'agent',
        lastAgentAt: iso(-10),
        appointments: [{ starts_at: iso(120), status: 'scheduled' }],
      }),
    ).toBe('scheduled')
  })

  it('un mensaje de agente ANTERIOR al traspaso no cuenta', () => {
    expect(
      state({ ...handoff, lastMessageSenderType: 'bot', lastAgentAt: iso(-90) }),
    ).toBe('needs_human')
  })

  it('tras la respuesta humana, si el cliente escribe de nuevo -> waiting', () => {
    expect(
      state({ ...handoff, lastMessageSenderType: 'customer', lastAgentAt: iso(-10) }),
    ).toBe('waiting')
  })

  it('IA pausada a mano (sin resumen) y nadie respondió -> needs_human', () => {
    expect(
      state({
        aiAutoreplyDisabled: true,
        aiRefAt: iso(-5 - AI_PAUSED_GRACE_MS / 60_000),
        lastMessageSenderType: 'customer',
      }),
    ).toBe('needs_human')
  })

  it('respuesta humana guardada milisegundos antes del evento ai_paused (margen de 60 s) -> no needs_human', () => {
    const humanAt = new Date(NOW.getTime() - 5_000)
    const pausedEventAt = new Date(humanAt.getTime() + 300)
    const aiRefAt = computeAiRefAt([{ type: 'ai_paused', created_at: pausedEventAt }])
    expect(
      state({
        aiAutoreplyDisabled: true,
        aiRefAt: aiRefAt == null ? null : new Date(aiRefAt),
        lastMessageSenderType: 'agent',
        lastAgentAt: humanAt,
      }),
    ).toBe('answered')
  })

  it('sin eventos (aiRefAt null) cualquier mensaje de agente cuenta como posterior', () => {
    expect(
      state({
        aiAutoreplyDisabled: true,
        aiRefAt: null,
        lastMessageSenderType: 'bot',
        lastAgentAt: iso(-1000),
      }),
    ).toBe('answered')
  })

  it('sin eventos y sin mensajes de agente -> needs_human', () => {
    expect(
      state({ aiAutoreplyDisabled: true, aiRefAt: null, lastMessageSenderType: 'customer' }),
    ).toBe('needs_human')
  })

  it('pausa con vencimiento ya vencido: la IA retoma, no es needs_human', () => {
    expect(
      state({
        aiAutoreplyDisabled: true,
        aiPausedUntil: iso(-1),
        lastMessageSenderType: 'customer',
      }),
    ).toBe('waiting')
  })

  it('pausa con vencimiento vigente -> needs_human', () => {
    expect(
      state({
        aiAutoreplyDisabled: true,
        aiPausedUntil: iso(30),
        lastMessageSenderType: 'customer',
      }),
    ).toBe('needs_human')
  })

  it('IA activa (no disabled, sin resumen) no es needs_human', () => {
    expect(state({ aiAutoreplyDisabled: false, lastMessageSenderType: 'bot' })).toBe('answered')
  })

  it('resumen vacío no cuenta como traspaso', () => {
    expect(state({ aiHandoffSummary: '', lastMessageSenderType: 'bot' })).toBe('answered')
  })
})

describe('computeBoardState — citas (scheduled)', () => {
  it('cita futura y último mensaje saliente -> scheduled', () => {
    expect(
      state({
        lastMessageSenderType: 'bot',
        appointments: [{ starts_at: iso(60), status: 'scheduled' }],
      }),
    ).toBe('scheduled')
  })

  it('cita pasada no cuenta -> answered', () => {
    expect(
      state({
        lastMessageSenderType: 'bot',
        appointments: [{ starts_at: iso(-60), status: 'scheduled' }],
      }),
    ).toBe('answered')
  })

  it('cita justo ahora (starts_at = now) no es futura', () => {
    expect(
      state({
        lastMessageSenderType: 'bot',
        appointments: [{ starts_at: NOW, status: 'scheduled' }],
      }),
    ).toBe('answered')
  })

  it('cita futura cancelada no cuenta -> answered', () => {
    expect(
      state({
        lastMessageSenderType: 'bot',
        appointments: [{ starts_at: iso(60), status: 'cancelled' }],
      }),
    ).toBe('answered')
  })

  it('cita futura marcada como hecha no cuenta -> answered', () => {
    expect(
      state({
        lastMessageSenderType: 'bot',
        appointments: [{ starts_at: iso(60), status: 'done' }],
      }),
    ).toBe('answered')
  })

  it('el cliente escribe teniendo cita futura -> waiting', () => {
    expect(
      state({
        lastMessageSenderType: 'customer',
        appointments: [{ starts_at: iso(60), status: 'scheduled' }],
      }),
    ).toBe('waiting')
  })

  it('varias citas: basta una futura vigente', () => {
    expect(
      state({
        lastMessageSenderType: 'agent',
        lastAgentAt: iso(-1),
        appointments: [
          { starts_at: iso(-300), status: 'scheduled' },
          { starts_at: iso(90), status: 'cancelled' },
          { starts_at: iso(600), status: 'scheduled' },
        ],
      }),
    ).toBe('scheduled')
  })
})

describe('helpers', () => {
  it('computeAiRefAt: ai_handoff cuenta tal cual, ai_paused resta 60 s, otros se ignoran', () => {
    const handoff = new Date('2026-12-17T10:00:00.000Z')
    const paused = new Date('2026-12-17T09:00:00.000Z')
    expect(computeAiRefAt([{ type: 'ai_handoff', created_at: handoff }])).toBe(handoff.getTime())
    expect(computeAiRefAt([{ type: 'ai_paused', created_at: paused }])).toBe(
      paused.getTime() - AI_PAUSED_GRACE_MS,
    )
    expect(
      computeAiRefAt([
        { type: 'ai_paused', created_at: paused },
        { type: 'ai_handoff', created_at: handoff },
        { type: 'assigned', created_at: new Date('2026-12-17T11:59:00.000Z') },
      ]),
    ).toBe(handoff.getTime())
    expect(computeAiRefAt([])).toBeNull()
  })

  it('isAiOff: traspaso, pausa vigente, pausa vencida, IA activa', () => {
    expect(isAiOff({ aiHandoffSummary: 'x', now: NOW })).toBe(true)
    expect(isAiOff({ aiAutoreplyDisabled: true, aiPausedUntil: null, now: NOW })).toBe(true)
    expect(isAiOff({ aiAutoreplyDisabled: true, aiPausedUntil: iso(5), now: NOW })).toBe(true)
    expect(isAiOff({ aiAutoreplyDisabled: true, aiPausedUntil: iso(-5), now: NOW })).toBe(false)
    expect(isAiOff({ aiAutoreplyDisabled: false, now: NOW })).toBe(false)
  })

  it('nextAppointmentAt devuelve la cita futura vigente más cercana', () => {
    const soon = iso(30)
    expect(
      nextAppointmentAt(
        [
          { starts_at: iso(300), status: 'scheduled' },
          { starts_at: soon, status: 'scheduled' },
          { starts_at: iso(10), status: 'cancelled' },
          { starts_at: iso(-10), status: 'scheduled' },
        ],
        NOW,
      ),
    ).toBe(new Date(soon).getTime())
    expect(nextAppointmentAt([], NOW)).toBeNull()
    expect(nextAppointmentAt(undefined, NOW)).toBeNull()
  })
})
