import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// Finds (or creates) the pipeline/stage where the AI's conversational
// cart (src/lib/ai/tools.ts: add_to_cart/confirm_order) drops a new
// order.
//
// There is no account-wide "default pipeline" concept anywhere else
// in this app (DealForm always takes an explicit pipelineId prop from
// whichever kanban board the human has open) — accounts that already
// modeled orders by hand (the demo account's own "Ventas" pipeline:
// Nuevo pedido -> Confirmado -> En preparación -> Despachado ->
// Entregado -> Cancelado) just have it as a normal, editable pipeline,
// not a special one the code knows about by id.
//
// So the AI tools need their own way to find where a new order goes:
// reuse a pipeline that already has a stage literally named "Nuevo
// pedido" (case-insensitive) if one exists, otherwise provision a
// fresh "Pedidos" pipeline with that same 6-stage shape the first time
// an account's AI agent creates an order. Purely additive — never
// deletes or renames anything a human already set up.
// ============================================================

export interface OrdersStageRef {
  pipelineId: string
  /** The "Nuevo pedido" stage — where every new AI-created order starts. */
  newOrderStageId: string
}

const STANDARD_STAGES = [
  { name: 'Nuevo pedido', position: 0, send_dispatch_terms: false },
  { name: 'Confirmado', position: 1, send_dispatch_terms: true },
  { name: 'En preparación', position: 2, send_dispatch_terms: false },
  { name: 'Despachado', position: 3, send_dispatch_terms: false },
  { name: 'Entregado', position: 4, send_dispatch_terms: false },
  { name: 'Cancelado', position: 5, send_dispatch_terms: false },
] as const

/**
 * Pure lookup shared by `ensureOrdersStage` (server) and the /orders page
 * (client, read-only): the first pipeline that has a stage literally named
 * "Nuevo pedido" (case-insensitive, trimmed). Returns null if none exists.
 * Input rows are `pipelines` with their nested `pipeline_stages`.
 */
export function findOrdersPipeline(
  pipelines: ReadonlyArray<{ id?: unknown; pipeline_stages?: unknown }>,
): OrdersStageRef | null {
  for (const p of pipelines) {
    const stages = (p.pipeline_stages as { id: string; name: string }[] | undefined) ?? []
    const match = stages.find((s) => s.name.trim().toLowerCase() === 'nuevo pedido')
    if (match) return { pipelineId: p.id as string, newOrderStageId: match.id }
  }
  return null
}

/**
 * Returns the pipeline + "Nuevo pedido" stage new AI orders should
 * land in for this account, creating a "Pedidos" pipeline with the
 * standard 6 stages the first time it's needed. Idempotent: a second
 * call (for the same or a different conversation) finds the same
 * pipeline again rather than creating a duplicate.
 */
export async function ensureOrdersStage(
  db: SupabaseClient,
  accountId: string,
): Promise<OrdersStageRef> {
  const { data: pipelines } = await db
    .from('pipelines')
    .select('id, pipeline_stages(id, name, position)')
    .eq('account_id', accountId)

  const existing = findOrdersPipeline(pipelines ?? [])
  if (existing) return { pipelineId: existing.pipelineId, newOrderStageId: existing.newOrderStageId }

  const { data: newPipeline, error: pipelineError } = await db
    .from('pipelines')
    .insert({ account_id: accountId, name: 'Pedidos' })
    .select('id')
    .single()
  if (pipelineError || !newPipeline) {
    throw new Error(`could not create orders pipeline: ${pipelineError?.message ?? 'unknown error'}`)
  }

  const { data: newStages, error: stagesError } = await db
    .from('pipeline_stages')
    .insert(
      STANDARD_STAGES.map((s) => ({
        pipeline_id: newPipeline.id,
        name: s.name,
        position: s.position,
        send_dispatch_terms: s.send_dispatch_terms,
      })),
    )
    .select('id, name')
  if (stagesError || !newStages) {
    throw new Error(`could not create order stages: ${stagesError?.message ?? 'unknown error'}`)
  }

  const newOrderStage = newStages.find((s) => s.name === 'Nuevo pedido')
  if (!newOrderStage) throw new Error('orders pipeline created without a "Nuevo pedido" stage')

  return { pipelineId: newPipeline.id as string, newOrderStageId: newOrderStage.id as string }
}
