/**
 * Ayudas puras del dialogo "Agendar" del inbox.
 */

/**
 * Valor de un <input type="datetime-local"> ("2026-12-20T15:00", hora LOCAL
 * del navegador) -> ISO UTC para POST /api/appointments. Devuelve null si el
 * valor esta vacio o no es una fecha valida.
 */
export function localInputToIso(value: string): string | null {
  const v = value.trim()
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** ¿La fecha ISO es estrictamente posterior a `now`? (solo una cita futura pasa la conversacion a Agendada) */
export function isFutureIso(iso: string | null, now: Date = new Date()): boolean {
  if (!iso) return false
  const t = new Date(iso).getTime()
  return !Number.isNaN(t) && t > now.getTime()
}
