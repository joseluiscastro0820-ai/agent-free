import { describe, it, expect } from 'vitest'
import { noteDraftKey, readDraft, writeDraft } from '@/lib/inbox/drafts'

function memoryStorage() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    size: () => m.size,
  }
}

describe('contact note drafts', () => {
  it('keeps a separate draft per contact and never mixes it with a conversation draft', () => {
    const s = memoryStorage()
    writeDraft(noteDraftKey('c1'), 'llamar el lunes', s)
    writeDraft(noteDraftKey('c2'), 'pidió factura', s)
    writeDraft('c1', 'mensaje sin enviar', s)
    expect(readDraft(noteDraftKey('c1'), s)).toBe('llamar el lunes')
    expect(readDraft(noteDraftKey('c2'), s)).toBe('pidió factura')
    expect(readDraft('c1', s)).toBe('mensaje sin enviar')
  })

  it('clears the draft once the note is saved (empty text removes the entry)', () => {
    const s = memoryStorage()
    writeDraft(noteDraftKey('c1'), 'pendiente', s)
    writeDraft(noteDraftKey('c1'), '', s)
    expect(readDraft(noteDraftKey('c1'), s)).toBe('')
    expect(s.size()).toBe(0)
  })

  it('does not throw when storage is blocked', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    expect(() => writeDraft(noteDraftKey('c1'), 'x', blocked)).not.toThrow()
    expect(readDraft(noteDraftKey('c1'), blocked)).toBe('')
  })
})
