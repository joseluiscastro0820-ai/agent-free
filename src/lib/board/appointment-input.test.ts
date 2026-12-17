import { describe, expect, it } from 'vitest'
import { isFutureIso, localInputToIso } from './appointment-input'

describe('localInputToIso', () => {
  it('convierte un datetime-local a ISO UTC valido', () => {
    const iso = localInputToIso('2026-12-20T15:00')
    expect(iso).not.toBeNull()
    expect(new Date(iso as string).toISOString()).toBe(iso)
  })

  it('devuelve null para vacio o basura', () => {
    expect(localInputToIso('')).toBeNull()
    expect(localInputToIso('   ')).toBeNull()
    expect(localInputToIso('no-es-fecha')).toBeNull()
  })
})

describe('isFutureIso', () => {
  const now = new Date('2026-12-17T12:00:00Z')
  it('solo es verdadero para fechas estrictamente posteriores a now', () => {
    expect(isFutureIso('2026-12-17T12:00:01Z', now)).toBe(true)
    expect(isFutureIso('2026-12-17T12:00:00Z', now)).toBe(false)
    expect(isFutureIso('2026-12-16T12:00:00Z', now)).toBe(false)
    expect(isFutureIso(null, now)).toBe(false)
    expect(isFutureIso('basura', now)).toBe(false)
  })
})
