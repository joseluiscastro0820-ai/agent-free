/**
 * Pure logic of the "Ficha" card in the inbox contact panel: turns the
 * account's custom field definitions + one contact's stored values into the
 * rows to show. Only fields that actually have a value appear, labelled with
 * `field_name`, in alphabetical order (same order as the full contact view).
 */
export interface FichaField {
  id: string
  field_name: string
}

export interface FichaValue {
  custom_field_id: string
  value?: string | null
}

export interface FichaEntry {
  id: string
  label: string
  value: string
}

export function buildFichaEntries(
  fields: readonly FichaField[],
  values: readonly FichaValue[],
): FichaEntry[] {
  const byField = new Map<string, string>()
  for (const v of values) {
    const text = (v.value ?? '').trim()
    if (text) byField.set(v.custom_field_id, text)
    else byField.delete(v.custom_field_id)
  }

  const entries: FichaEntry[] = []
  for (const f of fields) {
    const value = byField.get(f.id)
    if (value === undefined) continue
    entries.push({ id: f.id, label: f.field_name, value })
  }
  return entries.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
}
