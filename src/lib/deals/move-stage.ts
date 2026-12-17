import type { SupabaseClient } from "@supabase/supabase-js";
import { maybeSendDispatchTerms } from "@/lib/deals/dispatch-terms";

/**
 * Cambia la etapa de un pedido (deal). Es EXACTAMENTE la logica que tenia
 * `handleDealMoved` del antiguo kanban de /pipelines, extraida para que la
 * pagina /orders (y cualquier otro lugar) la reutilice sin duplicarla:
 *
 *   1. UPDATE deals SET stage_id = <nueva etapa> (RLS de la cuenta).
 *   2. Si el UPDATE salio bien, `maybeSendDispatchTerms` envia (una sola vez
 *      por pedido) la nota de condiciones de envio por WhatsApp cuando la
 *      etapa esta marcada `send_dispatch_terms`. Es fire-and-forget: un fallo
 *      de WhatsApp nunca deshace ni bloquea el cambio de etapa.
 *
 * NO toca `deals.status`, `in_process_at` ni `dispatched_at`: esos cambios
 * (y sus avisos al cliente) siguen viviendo en Acciones y en el formulario
 * del pedido (deal-form.tsx). Las reglas de stock las aplican los triggers de
 * la base de datos segun status/items, no la etapa.
 *
 * Devuelve `{ ok: false }` si Supabase rechaza el UPDATE.
 */
export async function moveDealToStage(
  supabase: SupabaseClient,
  dealId: string,
  newStageId: string,
): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabase
    .from("deals")
    .update({ stage_id: newStageId })
    .eq("id", dealId);
  if (error) return { ok: false, error: error.message };

  void maybeSendDispatchTerms(supabase, dealId, newStageId);
  return { ok: true };
}
