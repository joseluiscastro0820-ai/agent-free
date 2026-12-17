/**
 * Datos de las tarjetas que la vista `conversation_board` no trae: la vista
 * previa del ultimo mensaje (conversations.last_message_text). Los nombres de
 * contacto salen de `fetchBoardContacts` (queries.ts).
 */

import type { SupabaseClient } from '@supabase/supabase-js'

/** Texto del ultimo mensaje por conversacion (una consulta por lote de 100 ids). */
export async function fetchBoardPreviews(
  supabase: SupabaseClient,
  conversationIds: string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const ids = Array.from(new Set(conversationIds.filter(Boolean)))
  if (ids.length === 0) return map

  // `.in()` va en la URL: se parte en lotes para no pasar el limite de longitud.
  const CHUNK = 100
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase
      .from('conversations')
      .select('id, last_message_text')
      .in('id', ids.slice(i, i + CHUNK))
    if (error) throw new Error(`fetchBoardPreviews: ${error.message}`)
    for (const c of (data ?? []) as { id: string; last_message_text: string | null }[]) {
      // Se guarda tambien el vacio ('') para no volver a pedirlo.
      map.set(c.id, c.last_message_text ?? '')
    }
  }
  return map
}
