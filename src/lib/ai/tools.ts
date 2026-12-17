// ============================================================
// Tool catalog for the AI auto-reply agent.
//
// Wraps the same tenant-scoped writes automations already trust
// (addContactTagIfAbsent, the tag_added fan-out, the allow-listed
// contact fields) so the model can act on a conversation — tag the
// contact, fix a typo'd name, record their company — instead of only
// producing text.
//
// First pass (still true for send_webhook/assign_conversation) was
// deliberately narrow: contact-level writes only (add_tag, remove_tag,
// update_contact_field). create_deal's own gap (touches money, needed
// its own validation + a real pipeline/stage picker) is what
// add_to_cart/confirm_order below now fill, purpose-built for a
// conversational order rather than a generic "create any deal" tool.
// NOT included, and why:
//   - send_webhook: an external destination driven by model output is
//     a prompt-injection/exfiltration risk even behind the existing
//     SSRF guard (isDeliverableUrl only blocks internal targets, not a
//     customer talking the model into POSTing transcript data to an
//     attacker's own public URL). Needs a "pick a pre-registered
//     webhook" redesign.
//   - assign_conversation: the existing [[HANDOFF]] sentinel in
//     generate.ts / defaults.ts already owns handing a thread to a
//     human for the GENERAL case. A second, competing handoff path
//     risks a race between the two rather than adding anything.
//
// lookup_order / cancel_order / request_return (added 2026-11-19) are
// the one exception, deliberately: Jose asked for the AI to resolve an
// order cancellation or a return request itself instead of always
// escalating. The evaluator-optimizer guardrail (evaluate.ts) already
// in place is what makes trusting the model with "touches a live
// order" acceptable now — each handler still re-checks ownership
// itself (account_id + contact_id) since these run on the
// service-role client (RLS does not apply), exactly like
// update_contact_field already does for custom fields.
// cancel_order is the ONLY tool that writes deals.status (to 'lost'),
// and only for an open, unshipped order with no pending/approved
// payment_proofs row; the AI never writes 'won' (marks paid). Payment
// and return tools refuse a cancelled ('lost') order.
//
// check_product (added 2026-11-19, same conversation) is the
// "Inventario" half of the same request: a read-only lookup against
// the account's own Catálogo (src/app/(dashboard)/catalog/page.tsx)
// so the agent can tell a customer whether something is in stock
// before promising it, instead of guessing. Account-scoped and
// read-only, so it carries none of the write tools' risk.
//
// add_to_cart / remove_from_cart / view_cart / confirm_order (added
// 2026-11-29) are the "own validation" this file's header used to say
// create_deal still needed before a model could touch it. The
// validation: every price comes from the account's own products row
// (never the model), stock is checked against the real
// stock_quantity, volume_discounts/delivery_zones are applied the
// same way DealForm applies them by hand, and confirm_order only ever
// creates an 'open' deal with an order_code — it never marks a deal
// "won" or touches payment. See src/lib/deals/conversation-cart.ts
// for the cart state itself (one draft deal per conversation,
// deals.source = 'ai_cart', migration 050) and
// src/lib/deals/orders-pipeline.ts for where a new order lands.
//
// send_payment_instructions / submit_payment_proof (added 2026-11-29)
// are Fase 4 (Pagos). The one non-negotiable rule for this whole
// phase: the AI NEVER confirms a payment itself. send_payment_instructions
// only relays accounts.payment_instructions VERBATIM (never invents
// bank/Nequi details — refuses and hands off if that's not configured)
// plus the order's real total. submit_payment_proof only FILES a
// pending payment_proofs row (migration 052, same SECURITY/shape as
// `returns`) for a human to review from Acciones — approving one there
// is the ONLY path that sets deals.status = 'won', which is what makes
// an order show up in Acciones' existing "Pedidos por despachar"
// section. See src/lib/payments/create-pending-payment-proof.ts.
//
// schedule_appointment / cancel_appointment (added 2026-12-17) let the
// model book a slot for the current contact in `conversation_appointments`
// (migration 067, source='ai'), which moves the conversation to "Agendada"
// on the board. They ONLY schedule: they never read or write deals,
// orders, payments or `deals.status` (the cancel_order / 'won' rules above
// are untouched). Logic lives in ./appointment-tools.ts: future time
// required, interpreted in the business timezone (America/Bogota, no
// per-account timezone exists), idempotent per slot, max 3 upcoming per
// conversation, Google Calendar best effort, and cancel only touches
// appointments the AI itself booked. conversation_id comes from
// ToolContext (the inbound thread), never from the model.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import { getTagChainDepth, MAX_TAG_CHAIN_DEPTH } from '@/lib/contacts/tag-chain'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { sendAdminAlert } from '@/lib/whatsapp/send-admin-alert'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import { formatCatalogLinkMessage } from '@/lib/catalog/format-product-message'
import { sendAccountPush } from '@/lib/push/send-push'
import { createPendingReturn } from '@/lib/returns/create-pending-return'
import { addToCart, removeFromCart, viewCart, confirmOrder } from '@/lib/deals/conversation-cart'
import { createPendingPaymentProof } from '@/lib/payments/create-pending-payment-proof'
import { formatCurrency } from '@/lib/currency'
import {
  APPOINTMENT_TIMEZONE,
  DEFAULT_APPOINTMENT_MINUTES,
  MAX_ACTIVE_APPOINTMENTS_PER_CONVERSATION,
  MAX_APPOINTMENT_MINUTES,
  MIN_APPOINTMENT_MINUTES,
  cancelAppointment,
  scheduleAppointment,
} from './appointment-tools'
import type { ToolDefinition } from './types'

export interface ToolContext {
  accountId: string
  contactId: string
  conversationId: string
}

// 'address' (migration 048) is deliberately the only other contact
// column offered here besides the original three — a delivery address
// the customer states in chat is genuinely useful for Pedidos to act
// on. 'bank_account' (same migration) is NOT offered: there's no
// legitimate reason a customer would need to state their own bank
// account over chat, so that stays human-entered-only from Contacts.
const BUILTIN_CONTACT_FIELDS = new Set(['name', 'email', 'company', 'address'])

// payment_proofs.status values (migration 052) that stop the AI from
// cancelling an order: a claim awaiting human review, or one already
// approved. 'rejected' does not block — that customer never paid.
const PAYMENT_PROOF_BLOCKS_CANCEL = ['pending', 'approved'] as const

const MAX_PRODUCT_QUERY_LENGTH = 80

/**
 * Makes customer-typed text safe to embed in a PostgREST `.or()` filter
 * string with `ilike`. In that mini-language `,` separates conditions,
 * `(` `)` group them and `.` separates column/operator/value, while in
 * the LIKE pattern `%` `_` `*` are wildcards and `\` escapes — so any of
 * them (plus quotes) could break out of the intended filter or widen
 * the match. Each is replaced by a space (not deleted, so "a,b" does
 * not fuse into "ab") and whitespace is collapsed. Returns '' when
 * nothing searchable is left.
 */
export function sanitizeProductSearch(raw: string): string {
  return raw
    .replace(/[%,()._*\\"'`;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PRODUCT_QUERY_LENGTH)
    .trim()
}

/**
 * Builds this account's tool catalog, with enums filled from its real
 * tags / custom fields — the model is only ever offered ids that
 * genuinely exist, never free text it could hallucinate a UUID into.
 * Returns `[]` for an account with no tags configured yet (contact
 * fields are still offered — every account has those three columns).
 */
export async function buildAiTools(db: SupabaseClient, accountId: string): Promise<ToolDefinition[]> {
  const [{ data: tags }, { data: fields }, { data: zones }] = await Promise.all([
    db.from('tags').select('id, name').eq('account_id', accountId).order('name'),
    db.from('custom_fields').select('id, field_name').eq('account_id', accountId).order('field_name'),
    db.from('delivery_zones').select('id, label, fee').eq('account_id', accountId).order('label'),
  ])

  const tagList = (tags ?? []) as { id: string; name: string }[]
  const fieldList = (fields ?? []) as { id: string; field_name: string }[]
  const zoneList = (zones ?? []) as { id: string; label: string; fee: number }[]
  const tools: ToolDefinition[] = []

  if (tagList.length > 0) {
    const tagHelp = tagList.map((t) => `${t.id} = "${t.name}"`).join('; ')
    const tagIdParam = {
      type: 'string',
      description: 'The exact id of one of the available tags, never a made-up one.',
      enum: tagList.map((t) => t.id),
    }
    tools.push({
      name: 'add_tag',
      description: `Add a tag to the current contact, to categorize them (e.g. "interested", "VIP", "needs follow-up") based on what they said. Available tags (id = name): ${tagHelp}`,
      parameters: { type: 'object', properties: { tag_id: tagIdParam }, required: ['tag_id'] },
    })
    tools.push({
      name: 'remove_tag',
      description: `Remove a tag from the current contact, if it no longer applies. Available tags (id = name): ${tagHelp}`,
      parameters: { type: 'object', properties: { tag_id: tagIdParam }, required: ['tag_id'] },
    })
  }

  const fieldHelp = [
    ...Array.from(BUILTIN_CONTACT_FIELDS, (f) => `${f} = ${f}`),
    ...fieldList.map((f) => `custom:${f.id} = "${f.field_name}"`),
  ].join('; ')
  tools.push({
    name: 'update_contact_field',
    description: `Update a fact about the contact when the customer states it in the conversation (their name, email, company, delivery address, or a custom field). Available fields (value for "field" = what it stores): ${fieldHelp}`,
    parameters: {
      type: 'object',
      properties: {
        field: {
          type: 'string',
          description: 'One of the available fields, EXACTLY as it appears left of "=" above.',
          enum: [...BUILTIN_CONTACT_FIELDS, ...fieldList.map((f) => `custom:${f.id}`)],
        },
        value: { type: 'string', description: 'The new value, as the customer stated it.' },
      },
      required: ['field', 'value'],
    },
  })

  // Always offered — every account has deals/orders, unlike tags
  // (which need at least one configured). See this file's header note
  // on why these three are the one exception to the "no money-moving
  // tools" rule.
  tools.push(
    {
      name: 'lookup_order',
      description:
        'Look up one of the CURRENT contact\'s own orders by its code (format "AF-0001", given to the customer by WhatsApp when their order was confirmed). Use this before cancel_order or request_return, to see the order\'s items/status and get the right item id. If the code does not match one of THIS contact\'s own orders you get "not found" — even if the code is real but belongs to someone else. Never guess or make up a code.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'The order code the customer gave you, e.g. "AF-0001".' },
        },
        required: ['code'],
      },
    },
    {
      name: 'cancel_order',
      description:
        'Cancel one of the CURRENT contact\'s own orders — only works if it has not shipped yet. ALWAYS try once to understand why and offer to help or keep the sale before calling this; only call it once the customer still wants to cancel after that. This resolves it yourself — do not also hand off to a human for this.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'The order code, e.g. "AF-0001".' },
          reason: { type: 'string', description: "Why the customer wants to cancel, in their own words." },
        },
        required: ['code', 'reason'],
      },
    },
    {
      name: 'request_return',
      description:
        'File a return for ONE item from one of the CURRENT contact\'s own orders (call lookup_order first to see the order\'s items and get the right item_id). Always ask first whether the product arrived damaged/defective or it is a change of mind — this does NOT approve the return, it only files it for a human to review, so tell the customer an agent will check it soon, never that it is already approved or refunded.',
      parameters: {
        type: 'object',
        properties: {
          item_id: { type: 'string', description: "The deal item's id, exactly as lookup_order returned it." },
          reason: { type: 'string', description: 'Why the customer wants to return it, in their own words.' },
          reason_category: {
            type: 'string',
            description: 'Whether the product arrived damaged/defective ("warranty") or the customer simply changed their mind ("change_of_mind"). Ask if it is not already clear from the conversation.',
            enum: ['change_of_mind', 'warranty'],
          },
        },
        required: ['item_id', 'reason', 'reason_category'],
      },
    },
    {
      name: 'check_product',
      description:
        'Look up products in the business\'s own catalog by name or category to tell the customer the price and whether it is in stock, before promising anything. Only returns real, active products from THIS business\'s catalog — never invent a product, price, or stock status. Returns up to 5 matches.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'A product name or category to search for, as the customer said it.' },
        },
        required: ['query'],
      },
    },
    {
      name: 'send_catalog',
      description:
        'Send the customer a text message with the link to this business\'s full product catalog (every active product with photo, price and availability) — use this when they ask to see everything available, ask for "el catálogo"/"la lista de productos"/a menu, instead of trying to list every product yourself in chat.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'add_to_cart',
      description:
        'Add a product to the CURRENT contact\'s in-progress order (the cart survives across the whole conversation, even later messages — do not re-add something already confirmed). Call check_product first to get a real product and confirm it is in stock. If it fails (not enough stock), tell the customer instead of retrying with a smaller number without asking.',
      parameters: {
        type: 'object',
        properties: {
          product_id: { type: 'string', description: 'The product\'s id, exactly as check_product returned it (not its name).' },
          quantity: { type: 'integer', description: 'How many units to add, a whole number of at least 1.' },
        },
        required: ['product_id', 'quantity'],
      },
    },
    {
      name: 'remove_from_cart',
      description: 'Remove a product entirely from the current in-progress order.',
      parameters: {
        type: 'object',
        properties: {
          product_id: { type: 'string', description: 'The product\'s id, exactly as check_product or the cart summary returned it.' },
        },
        required: ['product_id'],
      },
    },
    {
      name: 'view_cart',
      description: 'See what is currently in the customer\'s in-progress order and the subtotal so far (no delivery fee yet). Use this to recap before calling confirm_order.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'confirm_order',
      description:
        `Finalize the customer's in-progress order into a real pedido with a tracking code. ALWAYS recap the items and total with view_cart and get explicit confirmation from the customer first — this cannot be undone by calling it again. This does NOT confirm or receive payment: tell the customer their order is placed and a human will confirm payment, never that payment itself is already confirmed.${zoneList.length > 0 ? ` Available delivery zones (id = label, fee): ${zoneList.map((z) => `${z.id} = "${z.label}" (${z.fee})`).join('; ')}.` : ' No delivery zones are configured for this business — omit delivery_zone_id and the account\'s default delivery fee (if any) is used.'}`,
      parameters: {
        type: 'object',
        properties: {
          delivery_zone_id: {
            type: 'string',
            description: 'The id of the customer\'s delivery zone/city, if the business has zones configured and the customer stated one. Omit otherwise.',
            ...(zoneList.length > 0 ? { enum: zoneList.map((z) => z.id) } : {}),
          },
          requested_delivery_date: {
            type: 'string',
            description: 'ISO 8601 date/time (e.g. "2026-12-05" or "2026-12-05T14:00:00") ONLY if the customer explicitly asked for delivery/pickup on a specific future date or time. Omit entirely if they did not mention one — never guess or infer a date.',
          },
        },
        required: [],
      },
    },
    {
      name: 'send_payment_instructions',
      description:
        'Tell the customer how to pay for one of their own CONFIRMED orders (bank account, Nequi/Daviplata, etc. — exactly as the business configured it) and the exact amount due. NEVER invent payment details yourself — always call this instead. If it fails because none are configured, tell the customer a human will send payment details shortly.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'The order code, e.g. "AF-0001".' },
        },
        required: ['code'],
      },
    },
    {
      name: 'submit_payment_proof',
      description:
        'File the customer\'s claim that they already paid for one of their own orders (e.g. they say "ya pagué" and/or send a photo of the transfer). This does NOT confirm payment — it only queues it for a human to verify against the bank and approve, so always tell the customer a human will confirm shortly, never that the order is paid or confirmed already.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'The order code, e.g. "AF-0001".' },
          note: { type: 'string', description: 'Anything useful the customer said about the payment (e.g. which method they used), in their own words. Optional.' },
        },
        required: ['code'],
      },
    },
    {
      name: 'schedule_appointment',
      description:
        `Book an appointment (visit, consultation, pickup slot...) for the CURRENT customer on this conversation, but ONLY after the customer clearly agreed to a specific day AND time — if either is missing or vague, ask first and never guess. starts_at is the business's LOCAL wall-clock time in ${APPOINTMENT_TIMEZONE}, formatted "YYYY-MM-DDTHH:mm" with NO timezone suffix (e.g. "2026-12-20T15:00"); work out relative dates ("mañana", "el viernes") from the current date given in the system prompt. It must be in the future. Booking the same slot twice does nothing, and a conversation can hold at most ${MAX_ACTIVE_APPOINTMENTS_PER_CONVERSATION} upcoming appointments. This only books a slot for the team — never promise anything beyond the day and time, and it never touches orders or payments.`,
      parameters: {
        type: 'object',
        properties: {
          starts_at: {
            type: 'string',
            description: `Local date and time in ${APPOINTMENT_TIMEZONE}, "YYYY-MM-DDTHH:mm", e.g. "2026-12-20T15:00".`,
          },
          title: {
            type: 'string',
            description: 'Short label for the appointment (what it is for), e.g. "Consulta inicial". Optional.',
          },
          duration_minutes: {
            type: 'integer',
            description: `Length in minutes (${MIN_APPOINTMENT_MINUTES}-${MAX_APPOINTMENT_MINUTES}). Optional; defaults to ${DEFAULT_APPOINTMENT_MINUTES}.`,
          },
        },
        required: ['starts_at'],
      },
    },
    {
      name: 'cancel_appointment',
      description:
        'Cancel an upcoming appointment that YOU booked for the CURRENT customer on this conversation, when the customer asks to cancel it. Appointments set by the team cannot be cancelled by you. If there is only one upcoming appointment you may omit starts_at; if there are several, ask which one and pass its starts_at (same local "YYYY-MM-DDTHH:mm" format). To change a time, cancel the old one and book the new one.',
      parameters: {
        type: 'object',
        properties: {
          starts_at: {
            type: 'string',
            description: `Local start of the appointment to cancel in ${APPOINTMENT_TIMEZONE}, "YYYY-MM-DDTHH:mm". Optional when there is only one.`,
          },
        },
        required: [],
      },
    },
  )

  return tools
}

type ToolHandler = (
  db: SupabaseClient,
  args: Record<string, unknown>,
  ctx: ToolContext,
) => Promise<string>

const handlers: Record<string, ToolHandler> = {
  add_tag: async (db, args, ctx) => {
    const tagId = typeof args.tag_id === 'string' ? args.tag_id : ''
    if (!tagId) return 'add_tag needs a tag_id'
    const added = await addContactTagIfAbsent(db, {
      accountId: ctx.accountId,
      contactId: ctx.contactId,
      tagId,
    })
    if (!added) return 'the contact already had that tag'

    // Mirror automations/engine.ts's tag_added fan-out, same depth
    // guard — a tool-driven tag starts the chain at depth 0.
    const depth = getTagChainDepth()
    if (depth < MAX_TAG_CHAIN_DEPTH) {
      await runAutomationsForTrigger({
        accountId: ctx.accountId,
        triggerType: 'tag_added',
        contactId: ctx.contactId,
        context: {
          conversation_id: ctx.conversationId,
          tag_id: tagId,
          vars: { _tag_chain_depth: depth + 1 },
        },
      })
    }
    return 'tag added'
  },

  remove_tag: async (db, args, ctx) => {
    const tagId = typeof args.tag_id === 'string' ? args.tag_id : ''
    if (!tagId) return 'remove_tag needs a tag_id'
    await db.from('contact_tags').delete().eq('contact_id', ctx.contactId).eq('tag_id', tagId)
    return 'tag removed'
  },

  update_contact_field: async (db, args, ctx) => {
    const field = typeof args.field === 'string' ? args.field : ''
    const value = typeof args.value === 'string' ? args.value : ''
    if (!field) return 'update_contact_field needs a field'

    if (field.startsWith('custom:')) {
      const customFieldId = field.slice('custom:'.length)
      if (!customFieldId) return `field ${field} is not writable`
      const { data: cf } = await db
        .from('custom_fields')
        .select('id')
        .eq('id', customFieldId)
        .eq('account_id', ctx.accountId)
        .maybeSingle()
      if (!cf) return `field ${field} is not writable`
      await db
        .from('contact_custom_values')
        .upsert(
          { contact_id: ctx.contactId, custom_field_id: customFieldId, value },
          { onConflict: 'contact_id,custom_field_id' },
        )
      return 'custom field updated'
    }

    if (!BUILTIN_CONTACT_FIELDS.has(field)) return `field ${field} is not writable`
    await db
      .from('contacts')
      .update({ [field]: value, updated_at: new Date().toISOString() })
      .eq('id', ctx.contactId)
      .eq('account_id', ctx.accountId)
    return `${field} updated`
  },

  lookup_order: async (db, args, ctx) => {
    const code = typeof args.code === 'string' ? args.code.trim().toUpperCase() : ''
    if (!code) return 'lookup_order needs a code'

    // Scoped to THIS contact — the ownership check that makes the
    // order code safe to hand a customer at all (see migration 046's
    // header note). Never relax this to "any contact on the account".
    const { data: deal } = await db
      .from('deals')
      .select('id, title, status, dispatched_at, deal_items(id, product_name, quantity)')
      .eq('order_code', code)
      .eq('account_id', ctx.accountId)
      .eq('contact_id', ctx.contactId)
      .maybeSingle()
    if (!deal) return `no order found with code ${code} for this contact`

    const items = (deal.deal_items ?? []) as { id: string; product_name: string; quantity: number }[]
    const itemsText =
      items.length > 0
        ? items.map((i) => `${i.id} = ${i.quantity}x "${i.product_name}"`).join('; ')
        : 'no items on file'
    const shipped = deal.dispatched_at ? 'already shipped' : 'not shipped yet'
    return `order ${code} "${deal.title}" — status: ${deal.status}, ${shipped}. Items (item_id = description): ${itemsText}`
  },

  cancel_order: async (db, args, ctx) => {
    const code = typeof args.code === 'string' ? args.code.trim().toUpperCase() : ''
    const reason = typeof args.reason === 'string' ? args.reason.trim() : ''
    if (!code || !reason) return 'cancel_order needs a code and a reason'

    const { data: deal } = await db
      .from('deals')
      .select('id, status, dispatched_at')
      .eq('order_code', code)
      .eq('account_id', ctx.accountId)
      .eq('contact_id', ctx.contactId)
      .maybeSingle()
    if (!deal) return `no order found with code ${code} for this contact`
    if (deal.dispatched_at) return 'cannot cancel — this order has already shipped'
    if (deal.status !== 'open') return `cannot cancel — this order is already "${deal.status}"`

    // Money guard: the AI may cancel an order, but never one the
    // customer already paid for or has a payment claim in flight for —
    // that is a refund/dispute decision for a human. 'approved' flips
    // the deal to 'won' (already refused above) but is checked anyway
    // as defense in depth; 'pending' is the case that actually matters.
    const { data: activeProof, error: proofError } = await db
      .from('payment_proofs')
      .select('id')
      .eq('deal_id', deal.id)
      .in('status', [...PAYMENT_PROOF_BLOCKS_CANCEL])
      .limit(1)
      .maybeSingle()
    if (proofError) return 'cancel_order failed — tell the customer a human will follow up'
    if (activeProof) {
      return `cannot cancel — order ${code} has a payment receipt that is pending review or already approved; a human will resolve it. Tell the customer a human will follow up`
    }

    const { error } = await db
      .from('deals')
      .update({
        status: 'lost',
        cancelled_by: 'ai',
        cancellation_reason: reason,
        updated_at: new Date().toISOString(),
      })
      .eq('id', deal.id)
    if (error) return 'cancel_order failed — tell the customer a human will follow up'

    // Informational only — Jose explicitly asked for this NOT to wait
    // on him (2026-11-19): it's already resolved by the time he sees
    // either notification, whenever he next opens the app/WhatsApp.
    void sendAccountPush(ctx.accountId, {
      title: 'La IA canceló un pedido',
      body: `${code}: ${reason}`,
      path: '/pipelines',
    })
    void sendAdminAlert(ctx.accountId, `La IA canceló el pedido ${code}: ${reason}`)

    return `order ${code} cancelled`
  },

  request_return: async (db, args, ctx) => {
    const itemId = typeof args.item_id === 'string' ? args.item_id.trim() : ''
    const reason = typeof args.reason === 'string' ? args.reason.trim() : ''
    const reasonCategory =
      args.reason_category === 'warranty' || args.reason_category === 'change_of_mind'
        ? args.reason_category
        : null
    if (!itemId || !reason) return 'request_return needs an item_id and a reason'
    if (!reasonCategory) return 'request_return needs reason_category: ask the customer whether it arrived damaged/defective (warranty) or they changed their mind (change_of_mind)'

    const { data: item } = await db
      .from('deal_items')
      .select('id, deal_id, product_id, product_name, quantity, deals!inner(account_id, contact_id, status)')
      .eq('id', itemId)
      .maybeSingle()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const deal = item?.deals as any
    if (!item || !deal || deal.account_id !== ctx.accountId || deal.contact_id !== ctx.contactId) {
      return "that item does not belong to this contact's orders"
    }
    if (deal.status === 'lost') return 'cannot file a return — this order was cancelled'

    const { error } = await createPendingReturn(db, {
      accountId: ctx.accountId,
      conversationId: ctx.conversationId,
      contactId: ctx.contactId,
      item: {
        id: item.id,
        deal_id: item.deal_id,
        product_id: item.product_id,
        product_name: item.product_name,
        quantity: item.quantity,
      },
      customerNote: reason,
      reasonCategory,
    })
    if (error) return 'request_return failed — tell the customer a human will follow up'

    return 'return filed, pending human review'
  },

  check_product: async (db, args, ctx) => {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query) return 'check_product needs a query'

    // Read-only and scoped to THIS account's own Catálogo — a stranger
    // can never use this to see another business's products or prices.
    // sanitizeProductSearch keeps customer-typed PostgREST/LIKE syntax
    // (% , ( ) . * _ \ quotes) from turning into an unintended filter.
    const escaped = sanitizeProductSearch(query)
    if (!escaped) return 'check_product needs a query with letters or numbers'
    const { data: products, error } = await db
      .from('products')
      .select('id, name, category, price, currency, stock_quantity, track_stock, low_stock_threshold')
      .eq('account_id', ctx.accountId)
      .eq('is_active', true)
      .or(`name.ilike.%${escaped}%,category.ilike.%${escaped}%`)
      .limit(5)
    if (error) {
      // A failed lookup is NOT "no products": telling the customer the
      // item does not exist would be a false statement about stock.
      console.error('[check_product] query failed', {
        accountId: ctx.accountId,
        query: escaped,
        error,
      })
      return 'check_product failed — could not check the catalog right now; do not say the product is unavailable, tell the customer a human will confirm it shortly'
    }
    if (!products || products.length === 0) return `no active products match "${query}"`

    return products
      .map((p) => {
        const availability = !p.track_stock
          ? 'made to order'
          : p.stock_quantity <= 0
            ? 'out of stock'
            : p.stock_quantity <= p.low_stock_threshold
              ? `low stock (${p.stock_quantity} left)`
              : `in stock (${p.stock_quantity})`
        const label = p.category ? `${p.name} [${p.category}]` : p.name
        // id is first so add_to_cart/remove_from_cart always have a
        // real product_id to use — never the display name.
        return `${p.id} = ${label} — ${formatCurrency(p.price, p.currency)}, ${availability}`
      })
      .join('; ')
  },

  send_catalog: async (db, _args, ctx) => {
    const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || '').replace(/\/+$/, '')
    if (!siteUrl) return 'send_catalog failed — NEXT_PUBLIC_SITE_URL is not configured, tell the customer a human will follow up'
    const catalogUrl = `${siteUrl}/catalog/${ctx.accountId}`

    // Text only: the business name + the link. No QR image - the
    // customer is already on WhatsApp, so a tappable link is enough.
    const { data: account } = await db
      .from('accounts')
      .select('name')
      .eq('id', ctx.accountId)
      .maybeSingle()

    try {
      await sendMessageToConversation(db, ctx.accountId, {
        conversationId: ctx.conversationId,
        messageType: 'text',
        contentText: formatCatalogLinkMessage(account?.name, catalogUrl),
      })
    } catch (err) {
      // Non-fatal - the model still gets the link below and can paste
      // it in its own reply even if this send failed.
      console.warn('[send_catalog] link send failed:', err)
    }

    return `catalog link sent as a text message: ${catalogUrl} - do not repeat the link in your reply unless the customer asks for it again`
  },

  add_to_cart: async (db, args, ctx) => {
    const productId = typeof args.product_id === 'string' ? args.product_id : ''
    const quantity = typeof args.quantity === 'number' ? args.quantity : Number(args.quantity)
    if (!productId) return 'add_to_cart needs a product_id'
    if (!Number.isFinite(quantity)) return 'add_to_cart needs a numeric quantity'
    return addToCart(db, ctx, productId, quantity)
  },

  remove_from_cart: async (db, args, ctx) => {
    const productId = typeof args.product_id === 'string' ? args.product_id : ''
    if (!productId) return 'remove_from_cart needs a product_id'
    return removeFromCart(db, ctx, productId)
  },

  view_cart: async (db, _args, ctx) => viewCart(db, ctx),

  confirm_order: async (db, args, ctx) => {
    const deliveryZoneId = typeof args.delivery_zone_id === 'string' && args.delivery_zone_id ? args.delivery_zone_id : null
    // Parsed defensively: an invalid/unparseable string from the model
    // (it should only ever send a real date, but never trust it) is
    // treated the same as "no date given" rather than failing the
    // whole order confirmation over a Calendar nicety.
    const rawDate = typeof args.requested_delivery_date === 'string' ? args.requested_delivery_date : ''
    const parsedDate = rawDate ? new Date(rawDate) : null
    const requestedDeliveryDate = parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate : null
    return confirmOrder(db, ctx, deliveryZoneId, requestedDeliveryDate)
  },

  send_payment_instructions: async (db, args, ctx) => {
    const code = typeof args.code === 'string' ? args.code.trim().toUpperCase() : ''
    if (!code) return 'send_payment_instructions needs a code'

    const { data: deal } = await db
      .from('deals')
      .select('value, currency, delivery_fee, status')
      .eq('order_code', code)
      .eq('account_id', ctx.accountId)
      .eq('contact_id', ctx.contactId)
      .maybeSingle()
    if (!deal) return `no order found with code ${code} for this contact`
    if (deal.status === 'lost') return `order ${code} was cancelled — do not send payment instructions for it`

    const { data: account } = await db
      .from('accounts')
      .select('payment_instructions')
      .eq('id', ctx.accountId)
      .maybeSingle()
    // Never invent bank/Nequi details — if the business hasn't
    // configured any yet, this is a hand-off, not a guess.
    if (!account?.payment_instructions) {
      return 'no payment instructions are configured for this business yet — tell the customer a human will send payment details shortly'
    }

    const total = Number(deal.value) + Number(deal.delivery_fee ?? 0)
    return `amount due for order ${code}: ${formatCurrency(total, deal.currency)}. Payment instructions (relay exactly as given, do not paraphrase the account/number details): ${account.payment_instructions}`
  },

  submit_payment_proof: async (db, args, ctx) => {
    const code = typeof args.code === 'string' ? args.code.trim().toUpperCase() : ''
    const note = typeof args.note === 'string' ? args.note.trim() : null
    if (!code) return 'submit_payment_proof needs a code'

    const { data: deal } = await db
      .from('deals')
      .select('id, status')
      .eq('order_code', code)
      .eq('account_id', ctx.accountId)
      .eq('contact_id', ctx.contactId)
      .maybeSingle()
    if (!deal) return `no order found with code ${code} for this contact`
    if (deal.status === 'won') return `order ${code} is already confirmed paid`
    if (deal.status === 'lost') return `order ${code} was cancelled — a payment claim cannot be filed for it`

    const { data: existingPending } = await db
      .from('payment_proofs')
      .select('id')
      .eq('deal_id', deal.id)
      .eq('status', 'pending')
      .maybeSingle()
    if (existingPending) {
      return `order ${code} already has a payment claim waiting for human review — tell the customer a human will confirm it soon, no need to file another one`
    }

    const { error } = await createPendingPaymentProof(db, {
      accountId: ctx.accountId,
      conversationId: ctx.conversationId,
      contactId: ctx.contactId,
      dealId: deal.id,
      orderCode: code,
      customerNote: note,
    })
    if (error) return 'submit_payment_proof failed — tell the customer a human will follow up'

    return `payment claim filed for order ${code}, pending human verification — tell the customer a human will confirm it soon, never that it is already confirmed`
  },

  schedule_appointment: async (db, args, ctx) => scheduleAppointment(db, ctx, args),

  cancel_appointment: async (db, args, ctx) => cancelAppointment(db, ctx, args),
}

/**
 * Run one tool call by name. Never throws — a failure (bad args, a DB
 * error) becomes a string result the model sees on its next turn, the
 * same contract automations/engine.ts uses for a failed step, so one
 * bad tool call degrades the reply rather than crashing the dispatch.
 */
export async function executeAiTool(
  db: SupabaseClient,
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<string> {
  const handler = handlers[name]
  if (!handler) return `unknown tool: ${name}`
  try {
    return await handler(db, args, ctx)
  } catch (err) {
    return `tool failed: ${err instanceof Error ? err.message : String(err)}`
  }
}
