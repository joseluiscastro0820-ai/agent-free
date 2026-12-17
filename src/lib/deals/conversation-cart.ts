import type { SupabaseClient } from '@supabase/supabase-js'
import { formatCurrency } from '@/lib/currency'
import { ensureOrdersStage } from './orders-pipeline'
import { ensureOrderCode } from './order-code'
import { maybeSendDispatchTermsServer } from './dispatch-terms'
import { sendAdminAlert } from '@/lib/whatsapp/send-admin-alert'
import { sendAccountPush } from '@/lib/push/send-push'
import { isWithinBusinessHours, nextBusinessOpen } from '@/lib/time/business-hours'
import { createCalendarEvent, hasCalendarConnected } from '@/lib/calendar/google-events'

// ============================================================
// Conversational cart for the AI auto-reply agent (migration 050:
// deals.source). A customer builds up an order across several
// WhatsApp messages — add_to_cart / remove_from_cart / view_cart in
// src/lib/ai/tools.ts each call into here — backed by one real
// "draft" deal per conversation (source = 'ai_cart', order_code still
// null) so the cart survives between separate inbound messages
// instead of living only in the model's own context window.
//
// confirm_order assigns the order_code right away (ensureOrderCode is
// idempotent and timing-agnostic — see order-code.ts) so the customer
// has something to reference with lookup_order/cancel_order/
// request_return immediately, well before a human marks the deal
// "won". The deal itself stays in the orders pipeline's "Nuevo
// pedido" stage, status 'open' — nothing here ever marks a payment as
// received or moves the deal further; that stays a human's call,
// exactly like cancel_order/request_return never finalize themselves.
//
// Stock IS touched here, though (migration 053, Jose's decision after
// the Fase 7 race-condition finding): confirm_order calls
// reserve_stock_for_deal, which atomically decrements every
// track_stock product in the cart, all-or-nothing, before the
// order_code is assigned. If stock ran out for any item in the
// meantime, the whole reservation aborts (nothing is partially
// decremented) and the draft cart is left exactly as it was so the
// customer can adjust the quantity and try confirming again —
// order_code is never assigned for a failed reservation. Cancelling
// later (cancel_order, which only sets status='lost') restores the
// stock automatically via the deals_stock_on_status_change trigger,
// no extra code needed here.
// ============================================================

interface DraftItem {
  id: string
  product_id: string
  product_name: string
  unit_price: number
  currency: string
  quantity: number
}

interface DraftDeal {
  id: string
  currency: string
  deal_items: DraftItem[]
}

async function findDraftOrder(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  conversationId: string,
): Promise<DraftDeal | null> {
  const { data } = await db
    .from('deals')
    .select('id, currency, deal_items(id, product_id, product_name, unit_price, currency, quantity)')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('conversation_id', conversationId)
    .eq('source', 'ai_cart')
    .is('order_code', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return (data as DraftDeal | null) ?? null
}

function summarize(deal: DraftDeal): string {
  const items = deal.deal_items ?? []
  if (items.length === 0) return 'cart is empty'
  const lines = items.map(
    (i) => `${i.quantity}x "${i.product_name}" @ ${formatCurrency(i.unit_price, i.currency)} = ${formatCurrency(i.unit_price * i.quantity, i.currency)}`,
  )
  const subtotal = items.reduce((sum, i) => sum + i.unit_price * i.quantity, 0)
  return `Cart: ${lines.join('; ')}. Subtotal: ${formatCurrency(subtotal, deal.currency)} (delivery fee not included yet).`
}

async function recomputeValue(db: SupabaseClient, dealId: string): Promise<void> {
  const { data: items } = await db.from('deal_items').select('unit_price, quantity').eq('deal_id', dealId)
  const total = (items ?? []).reduce((sum, i) => sum + Number(i.unit_price) * Number(i.quantity), 0)
  await db.from('deals').update({ value: total, updated_at: new Date().toISOString() }).eq('id', dealId)
}

export async function addToCart(
  db: SupabaseClient,
  ctx: { accountId: string; contactId: string; conversationId: string },
  productId: string,
  quantity: number,
): Promise<string> {
  if (!Number.isFinite(quantity) || quantity < 1) return 'quantity must be a whole number of at least 1'

  const { data: product } = await db
    .from('products')
    .select('id, name, price, currency, stock_quantity, track_stock, is_active')
    .eq('id', productId)
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  if (!product || !product.is_active) return 'that product is not available in the catalog'

  let draft = await findDraftOrder(db, ctx.accountId, ctx.contactId, ctx.conversationId)
  const existing = draft?.deal_items.find((i) => i.product_id === productId)
  const newQuantity = (existing?.quantity ?? 0) + Math.trunc(quantity)

  if (product.track_stock && newQuantity > product.stock_quantity) {
    return `only ${product.stock_quantity} of "${product.name}" in stock — cart already has ${existing?.quantity ?? 0}, cannot add ${quantity} more`
  }

  const { data: discounts } = await db
    .from('volume_discounts')
    .select('min_quantity, discount_percent')
    .eq('account_id', ctx.accountId)
    .order('min_quantity', { ascending: true })
  const rule = (discounts ?? []).reduce<{ min_quantity: number; discount_percent: number } | null>(
    (best, d) => (newQuantity >= d.min_quantity ? d : best),
    null,
  )
  const unitPrice = rule ? Math.round(product.price * (1 - rule.discount_percent / 100) * 100) / 100 : product.price

  if (!draft) {
    const { pipelineId, newOrderStageId } = await ensureOrdersStage(db, ctx.accountId)

    // deals.user_id is NOT NULL — normally whoever created the deal by
    // hand (DealForm sets it to the logged-in user). There is no human
    // session here, so an AI-created order attributes to the account's
    // owner, same as every other "no real actor" case in this app.
    const { data: account } = await db
      .from('accounts')
      .select('owner_user_id')
      .eq('id', ctx.accountId)
      .maybeSingle()
    if (!account) return 'could not start a new order — tell the customer a human will follow up'

    const { data: newDeal, error } = await db
      .from('deals')
      .insert({
        account_id: ctx.accountId,
        user_id: account.owner_user_id,
        contact_id: ctx.contactId,
        conversation_id: ctx.conversationId,
        pipeline_id: pipelineId,
        stage_id: newOrderStageId,
        title: `Pedido IA — ${product.name}`,
        value: 0,
        currency: product.currency,
        status: 'open',
        source: 'ai_cart',
      })
      .select('id, currency, deal_items(id, product_id, product_name, unit_price, currency, quantity)')
      .single()
    if (error || !newDeal) return 'could not start a new order — tell the customer a human will follow up'
    draft = newDeal as DraftDeal
  }

  if (existing) {
    await db.from('deal_items').update({ quantity: newQuantity, unit_price: unitPrice }).eq('id', existing.id)
  } else {
    await db.from('deal_items').insert({
      deal_id: draft.id,
      product_id: productId,
      product_name: product.name,
      unit_price: unitPrice,
      currency: product.currency,
      quantity: newQuantity,
    })
  }
  await recomputeValue(db, draft.id)

  const refreshed = await findDraftOrder(db, ctx.accountId, ctx.contactId, ctx.conversationId)
  return refreshed ? summarize(refreshed) : 'item added'
}

export async function removeFromCart(
  db: SupabaseClient,
  ctx: { accountId: string; contactId: string; conversationId: string },
  productId: string,
): Promise<string> {
  const draft = await findDraftOrder(db, ctx.accountId, ctx.contactId, ctx.conversationId)
  if (!draft) return 'cart is empty'
  const item = draft.deal_items.find((i) => i.product_id === productId)
  if (!item) return 'that product is not in the cart'

  await db.from('deal_items').delete().eq('id', item.id)
  const remaining = draft.deal_items.filter((i) => i.id !== item.id)

  if (remaining.length === 0) {
    // Nothing left — remove the empty draft itself rather than leaving
    // a zero-item card sitting in the orders pipeline.
    await db.from('deals').delete().eq('id', draft.id)
    return 'item removed — cart is now empty'
  }

  await recomputeValue(db, draft.id)
  const refreshed = await findDraftOrder(db, ctx.accountId, ctx.contactId, ctx.conversationId)
  return refreshed ? summarize(refreshed) : 'item removed'
}

export async function viewCart(
  db: SupabaseClient,
  ctx: { accountId: string; contactId: string; conversationId: string },
): Promise<string> {
  const draft = await findDraftOrder(db, ctx.accountId, ctx.contactId, ctx.conversationId)
  return draft ? summarize(draft) : 'cart is empty'
}

export async function confirmOrder(
  db: SupabaseClient,
  ctx: { accountId: string; contactId: string; conversationId: string },
  deliveryZoneId: string | null,
  requestedDeliveryDate: Date | null = null,
): Promise<string> {
  const draft = await findDraftOrder(db, ctx.accountId, ctx.contactId, ctx.conversationId)
  if (!draft || draft.deal_items.length === 0) {
    return 'the cart is empty — add at least one item with add_to_cart before confirming'
  }

  const { error: reserveError } = await db.rpc('reserve_stock_for_deal', { p_deal_id: draft.id })
  if (reserveError) {
    const message = reserveError.message ?? ''
    if (message.startsWith('out_of_stock:')) {
      const productName = message.slice('out_of_stock:'.length)
      return `cannot confirm — "${productName}" no longer has enough stock for the quantity in the cart. Ask the customer to lower the quantity (or remove it) with add_to_cart/remove_from_cart and try confirming again.`
    }
    return 'could not confirm the order — tell the customer a human will follow up'
  }

  let deliveryFee: number | null = null
  if (deliveryZoneId) {
    const { data: zone } = await db
      .from('delivery_zones')
      .select('fee')
      .eq('id', deliveryZoneId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()
    if (!zone) return 'that delivery zone is not valid — ask the customer which zone/city again'
    deliveryFee = Number(zone.fee)
  } else {
    const { data: account } = await db
      .from('accounts')
      .select('default_delivery_fee')
      .eq('id', ctx.accountId)
      .maybeSingle()
    deliveryFee = account?.default_delivery_fee != null ? Number(account.default_delivery_fee) : null
  }

  await db
    .from('deals')
    .update({ delivery_fee: deliveryFee, updated_at: new Date().toISOString() })
    .eq('id', draft.id)

  const code = await ensureOrderCode(db, draft.id)
  if (!code) return 'could not finalize the order — tell the customer a human will follow up'

  // Move into whichever stage of THIS pipeline is flagged
  // send_dispatch_terms (named "Confirmado" on the standard 6-stage
  // shape ensureOrdersStage provisions, but an account may have
  // renamed/reconfigured it) and fire the same one-time delivery
  // policy disclosure a human moving the kanban card by hand would
  // trigger. An AI-created order otherwise sits in "Nuevo pedido"
  // forever — this was the real gap behind "conectar el flujo de
  // catálogo+carrito con el resto del ciclo" (Fase 3). Best-effort:
  // never fails confirm_order itself if a stage lookup or the
  // WhatsApp send hiccups.
  try {
    const { data: dealRow } = await db.from('deals').select('pipeline_id, stage_id').eq('id', draft.id).maybeSingle()
    if (dealRow?.pipeline_id) {
      const { data: stages } = await db
        .from('pipeline_stages')
        .select('id, name, send_dispatch_terms')
        .eq('pipeline_id', dealRow.pipeline_id)
      const confirmedStage = (stages ?? []).find((s) => s.name.trim().toLowerCase() === 'confirmado')
      if (confirmedStage && confirmedStage.id !== dealRow.stage_id) {
        await db.from('deals').update({ stage_id: confirmedStage.id }).eq('id', draft.id)
        await maybeSendDispatchTermsServer(db, ctx.accountId, draft.id, ctx.conversationId, confirmedStage.id)
      }
    }
  } catch (err) {
    console.warn('[confirm_order] move-to-Confirmado/dispatch-terms step failed:', err)
  }

  void sendAccountPush(ctx.accountId, {
    title: 'La IA creó un pedido nuevo',
    body: code,
    path: '/pipelines',
  })
  void sendAdminAlert(ctx.accountId, `La IA creó el pedido ${code} a partir de la conversación.`)

  // Calendar (Fase 6, 2026-11-30): best-effort, never blocks or fails
  // confirm_order itself — same contract as the dispatch-terms step
  // above. Two independent triggers, an order can hit zero, one, or
  // both:
  //   1. Confirmed outside business hours → a reminder on the next
  //      business-hours opening, so the owner doesn't have to rely on
  //      remembering to check Acciones.
  //   2. Customer asked for a specific future delivery/pickup date.
  // Both are skipped (no Google API call) if the account has no
  // Calendar connected — hasCalendarConnected is one cheap read, not
  // a Google round-trip, so an unconnected account pays almost
  // nothing here.
  // 2026-12-01: `requested_delivery_at`/`calendar_reminder_at` are now
  // persisted on the deal regardless of whether Google Calendar is
  // connected, so the in-app Calendario screen
  // (src/app/(dashboard)/calendar/page.tsx) can show both triggers
  // even for accounts that never connected Google. Pushing to Google
  // Calendar (when connected) stays best-effort on top of that and
  // never blocks or fails confirm_order.
  try {
    const afterHours = !isWithinBusinessHours()
    const reminderAt = afterHours ? nextBusinessOpen() : null
    const dealUpdate: Record<string, string> = {}
    if (requestedDeliveryDate) dealUpdate.requested_delivery_at = requestedDeliveryDate.toISOString()
    if (reminderAt) dealUpdate.calendar_reminder_at = reminderAt.toISOString()

    let deliveryEventId: string | null = null
    if (await hasCalendarConnected(db, ctx.accountId)) {
      const eventIds: string[] = []
      if (reminderAt) {
        const eventId = await createCalendarEvent(db, ctx.accountId, {
          summary: `Revisar pedido ${code} (confirmado fuera de horario)`,
          description:
            'Este pedido se confirmó mientras el negocio estaba cerrado. Revisa el pago y el pedido en Acciones.',
          start: reminderAt,
        })
        if (eventId) eventIds.push(eventId)
      }
      if (requestedDeliveryDate) {
        const eventId = await createCalendarEvent(db, ctx.accountId, {
          summary: `Entrega pedido ${code}`,
          description: 'Fecha de entrega/recogida pedida por el cliente durante la conversación.',
          start: requestedDeliveryDate,
        })
        if (eventId) {
          eventIds.push(eventId)
          deliveryEventId = eventId
        }
      }
      if (eventIds[0]) dealUpdate.calendar_event_id = eventIds[0]
    }

    if (Object.keys(dealUpdate).length > 0) {
      await db.from('deals').update(dealUpdate).eq('id', draft.id)
    }

    // Tablero automático (migración 067): la fecha de entrega pedida por el
    // cliente también queda como cita de la conversación (source 'order'),
    // para que pase sola a "Agendada". Independiente de Google Calendar y
    // best-effort: nunca rompe confirm_order. El recordatorio fuera de
    // horario es un aviso para el dueño, no una cita del cliente, y no se
    // registra aquí.
    if (requestedDeliveryDate) {
      try {
        const startsAt = requestedDeliveryDate.toISOString()
        const { data: existing } = await db
          .from('conversation_appointments')
          .select('id')
          .eq('conversation_id', ctx.conversationId)
          .eq('source', 'order')
          .eq('starts_at', startsAt)
          .maybeSingle()
        if (!existing) {
          await db.from('conversation_appointments').insert({
            account_id: ctx.accountId,
            conversation_id: ctx.conversationId,
            contact_id: ctx.contactId,
            title: `Entrega pedido ${code}`,
            starts_at: startsAt,
            source: 'order',
            google_event_id: deliveryEventId,
          })
        }
      } catch (err) {
        console.warn('[confirm_order] conversation appointment step failed:', err)
      }
    }
  } catch (err) {
    console.warn('[confirm_order] calendar step failed:', err)
  }

  const subtotal = draft.deal_items.reduce((sum, i) => sum + i.unit_price * i.quantity, 0)
  const total = subtotal + (deliveryFee ?? 0)
  const feeText = deliveryFee != null ? formatCurrency(deliveryFee, draft.currency) : 'por confirmar'
  // The bot itself answers 24/7 (Jose's call, 2026-11-29) — only the
  // ORDER gets a special note when confirmed outside business hours,
  // so the customer knows it was received but won't be picked up by a
  // human (payment review, dispatch) until the business reopens.
  const afterHoursNote = isWithinBusinessHours()
    ? ''
    : ' This order was confirmed outside business hours (08:00–19:00) — tell the customer their order is registered and will be reviewed/processed as soon as the business opens.'
  return `order confirmed, code ${code}. Subtotal: ${formatCurrency(subtotal, draft.currency)}. Delivery fee: ${feeText}. Total: ${formatCurrency(total, draft.currency)}. Payment is NOT confirmed yet — a human must verify payment before this order moves forward; never tell the customer the payment itself is confirmed.${afterHoursNote}`
}
