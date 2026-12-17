import { describe, it, expect } from 'vitest'
import { buildFichaEntries } from './ficha'

const fields = [
  { id: 'f1', field_name: 'Presupuesto' },
  { id: 'f2', field_name: 'Ciudad' },
  { id: 'f3', field_name: 'Notas internas' },
]

describe('buildFichaEntries', () => {
  it('lists only fields with a value, labelled by field_name, sorted by label', () => {
    const out = buildFichaEntries(fields, [
      { custom_field_id: 'f1', value: '500.000' },
      { custom_field_id: 'f2', value: 'Medellín' },
    ])
    expect(out).toEqual([
      { id: 'f2', label: 'Ciudad', value: 'Medellín' },
      { id: 'f1', label: 'Presupuesto', value: '500.000' },
    ])
  })

  it('skips empty, whitespace-only and null values', () => {
    const out = buildFichaEntries(fields, [
      { custom_field_id: 'f1', value: '   ' },
      { custom_field_id: 'f2', value: null },
      { custom_field_id: 'f3' },
    ])
    expect(out).toEqual([])
  })

  it('ignores values whose field no longer exists', () => {
    const out = buildFichaEntries(fields, [{ custom_field_id: 'gone', value: 'x' }])
    expect(out).toEqual([])
  })

  it('trims the value and keeps the last value when a field repeats', () => {
    const out = buildFichaEntries(fields, [
      { custom_field_id: 'f1', value: 'old' },
      { custom_field_id: 'f1', value: '  new  ' },
    ])
    expect(out).toEqual([{ id: 'f1', label: 'Presupuesto', value: 'new' }])
  })

  it('returns an empty list with no fields at all', () => {
    expect(buildFichaEntries([], [{ custom_field_id: 'f1', value: 'x' }])).toEqual([])
  })
})
