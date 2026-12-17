import { describe, it, expect, vi, beforeEach } from 'vitest'

// Isolate tools.ts from tag-write.ts / automations/engine.ts internals —
// both have their own test coverage; here we only check that tools.ts
// calls them with the right arguments and handles their result.
const h = vi.hoisted(() => ({
  addContactTagIfAbsent: vi.fn(),
  runAutomationsForTrigger: vi.fn(),
}))
vi.mock('@/lib/contacts/tag-write', () => ({
  addContactTagIfAbsent: h.addContactTagIfAbsent,
}))
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: h.runAutomationsForTrigger,
}))

// cancel_order fires push + admin alert after a successful cancel; stub
// them so the guard tests below never touch Firebase/WhatsApp.
vi.mock('@/lib/push/send-push', () => ({ sendAccountPush: vi.fn() }))
vi.mock('@/lib/whatsapp/send-admin-alert', () => ({ sendAdminAlert: vi.fn() }))

import { buildAiTools, executeAiTool, sanitizeProductSearch } from './tools'

const CTX = { accountId: 'acct-1', contactId: 'contact-1', conversationId: 'conv-1' }

/** Minimal chainable Supabase-query-builder stand-in. Each call records
 *  itself and resolves `result` once the chain is awaited. */
function makeChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {}
  const self = () => chain
  chain.select = self
  chain.eq = self
  chain.order = () => Promise.resolve(result)
  chain.maybeSingle = () => Promise.resolve(result)
  chain.delete = self
  chain.update = self
  chain.upsert = () => Promise.resolve(result)
  return chain
}

function mockDb(byTable: Record<string, { data: unknown; error: unknown }>) {
  const calls: { table: string }[] = []
  return {
    calls,
    from: (table: string) => {
      calls.push({ table })
      return makeChain(byTable[table] ?? { data: null, error: null })
    },
  }
}

beforeEach(() => {
  h.addContactTagIfAbsent.mockReset()
  h.runAutomationsForTrigger.mockReset()
})

describe('buildAiTools', () => {
  it('offers add_tag/remove_tag with the account\'s real tag ids in the enum', async () => {
    const db = mockDb({
      tags: { data: [{ id: 'tag-1', name: 'VIP' }, { id: 'tag-2', name: 'Lead' }], error: null },
      custom_fields: { data: [], error: null },
    }) as never

    const tools = await buildAiTools(db, 'acct-1')

    const addTag = tools.find((t) => t.name === 'add_tag')
    expect(addTag).toBeTruthy()
    expect(addTag!.parameters.properties.tag_id.enum).toEqual(['tag-1', 'tag-2'])
    expect(addTag!.description).toContain('VIP')
    expect(tools.find((t) => t.name === 'remove_tag')).toBeTruthy()
  })

  it('omits add_tag/remove_tag when the account has no tags', async () => {
    const db = mockDb({
      tags: { data: [], error: null },
      custom_fields: { data: [], error: null },
    }) as never

    const tools = await buildAiTools(db, 'acct-1')

    expect(tools.find((t) => t.name === 'add_tag')).toBeUndefined()
    // update_contact_field is always offered — every account has the
    // three built-in columns.
    expect(tools.find((t) => t.name === 'update_contact_field')).toBeTruthy()
  })

  it('includes custom fields in update_contact_field, namespaced as custom:<id>', async () => {
    const db = mockDb({
      tags: { data: [], error: null },
      custom_fields: { data: [{ id: 'cf-1', field_name: 'Budget' }], error: null },
    }) as never

    const tools = await buildAiTools(db, 'acct-1')
    const field = tools.find((t) => t.name === 'update_contact_field')!
    expect(field.parameters.properties.field.enum).toContain('custom:cf-1')
    expect(field.description).toContain('Budget')
  })
})

describe('executeAiTool', () => {
  it('add_tag: adds the tag and fans out tag_added when newly added', async () => {
    h.addContactTagIfAbsent.mockResolvedValue(true)
    const db = mockDb({}) as never

    const result = await executeAiTool(db, 'add_tag', { tag_id: 'tag-1' }, CTX)

    expect(result).toBe('tag added')
    expect(h.addContactTagIfAbsent).toHaveBeenCalledWith(db, {
      accountId: 'acct-1',
      contactId: 'contact-1',
      tagId: 'tag-1',
    })
    expect(h.runAutomationsForTrigger).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acct-1', triggerType: 'tag_added', contactId: 'contact-1' }),
    )
  })

  it('add_tag: does not fan out tag_added when the tag was already present', async () => {
    h.addContactTagIfAbsent.mockResolvedValue(false)
    const db = mockDb({}) as never

    const result = await executeAiTool(db, 'add_tag', { tag_id: 'tag-1' }, CTX)

    expect(result).toBe('the contact already had that tag')
    expect(h.runAutomationsForTrigger).not.toHaveBeenCalled()
  })

  it('update_contact_field: refuses a field outside the allow-list', async () => {
    const db = mockDb({}) as never
    const result = await executeAiTool(
      db,
      'update_contact_field',
      { field: 'id', value: 'drop me' },
      CTX,
    )
    expect(result).toContain('not writable')
  })

  it('update_contact_field: writes an allowed built-in field, scoped to the account', async () => {
    const dbObj = mockDb({})
    const result = await executeAiTool(
      dbObj as never,
      'update_contact_field',
      { field: 'company', value: 'Acme' },
      CTX,
    )
    expect(result).toBe('company updated')
    expect(dbObj.calls.some((c) => c.table === 'contacts')).toBe(true)
  })

  it('update_contact_field: offers address (migration 048) as a writable built-in field', async () => {
    const dbObj = mockDb({})
    const result = await executeAiTool(
      dbObj as never,
      'update_contact_field',
      { field: 'address', value: 'Calle 10 #5-20, Bogotá' },
      CTX,
    )
    expect(result).toBe('address updated')
    expect(dbObj.calls.some((c) => c.table === 'contacts')).toBe(true)
  })

  it('update_contact_field: refuses bank_account — human-entered only, never from chat', async () => {
    const db = mockDb({}) as never
    const result = await executeAiTool(
      db,
      'update_contact_field',
      { field: 'bank_account', value: '1234567890' },
      CTX,
    )
    expect(result).toContain('not writable')
  })

  it('update_contact_field: refuses a custom field id from another account', async () => {
    const db = mockDb({ custom_fields: { data: null, error: null } }) as never
    const result = await executeAiTool(
      db,
      'update_contact_field',
      { field: 'custom:not-mine', value: 'x' },
      CTX,
    )
    expect(result).toContain('not writable')
  })

  it('never throws on a DB error — returns it as a result string', async () => {
    h.addContactTagIfAbsent.mockRejectedValue(new Error('db unreachable'))
    const db = mockDb({}) as never
    const result = await executeAiTool(db, 'add_tag', { tag_id: 'tag-1' }, CTX)
    expect(result).toContain('tool failed')
  })

  it('reports an unknown tool name instead of throwing', async () => {
    const db = mockDb({}) as never
    const result = await executeAiTool(db, 'delete_everything', {}, CTX)
    expect(result).toBe('unknown tool: delete_everything')
  })
})

/** Recording stand-in for the order tools: one fixed result per table,
 *  every `.update(payload)` is captured so a test can assert that a
 *  guard stopped the write (or that it happened). */
function recDb(byTable: Record<string, { data: unknown; error?: unknown }>) {
  const updates: { table: string; payload: Record<string, unknown> }[] = []
  return {
    updates,
    from: (table: string) => {
      const result = { data: byTable[table]?.data ?? null, error: byTable[table]?.error ?? null }
      const chain: Record<string, unknown> = {}
      const self = () => chain
      chain.select = self
      chain.eq = self
      chain.in = self
      chain.or = self
      chain.limit = () => Object.assign(Promise.resolve(result), { maybeSingle: () => Promise.resolve(result) })
      chain.maybeSingle = () => Promise.resolve(result)
      chain.update = (payload: Record<string, unknown>) => {
        updates.push({ table, payload })
        return chain
      }
      return chain
    },
  }
}

describe('cancel_order guards', () => {
  const openDeal = { id: 'deal-1', status: 'open', dispatched_at: null }

  it('cancels an open, unshipped order with no payment receipt (status -> lost, by the AI)', async () => {
    const db = recDb({ deals: { data: openDeal }, payment_proofs: { data: null } })
    const result = await executeAiTool(db as never, 'cancel_order', { code: 'af-0001', reason: 'changed mind' }, CTX)
    expect(result).toBe('order AF-0001 cancelled')
    expect(db.updates).toHaveLength(1)
    expect(db.updates[0].payload).toMatchObject({ status: 'lost', cancelled_by: 'ai' })
  })

  it('refuses to cancel when a payment receipt is pending or approved — a human resolves it', async () => {
    const db = recDb({ deals: { data: openDeal }, payment_proofs: { data: { id: 'proof-1' } } })
    const result = await executeAiTool(db as never, 'cancel_order', { code: 'AF-0001', reason: 'x' }, CTX)
    expect(result).toContain('cannot cancel')
    expect(result).toContain('human')
    expect(db.updates).toHaveLength(0)
  })

  it('does not cancel if the payment receipt lookup itself fails', async () => {
    const db = recDb({ deals: { data: openDeal }, payment_proofs: { data: null, error: { message: 'boom' } } })
    const result = await executeAiTool(db as never, 'cancel_order', { code: 'AF-0001', reason: 'x' }, CTX)
    expect(result).toContain('cancel_order failed')
    expect(db.updates).toHaveLength(0)
  })

  it('refuses a shipped order and an order that is not open', async () => {
    const shipped = recDb({ deals: { data: { ...openDeal, dispatched_at: '2026-12-01' } } })
    expect(await executeAiTool(shipped as never, 'cancel_order', { code: 'AF-1', reason: 'x' }, CTX)).toContain('already shipped')
    const won = recDb({ deals: { data: { ...openDeal, status: 'won' } } })
    expect(await executeAiTool(won as never, 'cancel_order', { code: 'AF-1', reason: 'x' }, CTX)).toContain('already "won"')
    expect(shipped.updates.length + won.updates.length).toBe(0)
  })
})

describe('cancelled orders are refused by payment/return tools', () => {
  it('send_payment_instructions refuses a lost order', async () => {
    const db = recDb({ deals: { data: { value: 10, currency: 'COP', delivery_fee: 0, status: 'lost' } } })
    const result = await executeAiTool(db as never, 'send_payment_instructions', { code: 'AF-0001' }, CTX)
    expect(result).toContain('was cancelled')
  })

  it('submit_payment_proof refuses a lost order and files nothing', async () => {
    const db = recDb({ deals: { data: { id: 'deal-1', status: 'lost' } } })
    const result = await executeAiTool(db as never, 'submit_payment_proof', { code: 'AF-0001' }, CTX)
    expect(result).toContain('was cancelled')
    expect(db.updates).toHaveLength(0)
  })

  it('request_return refuses an item of a lost order', async () => {
    const db = recDb({
      deal_items: {
        data: {
          id: 'item-1',
          deal_id: 'deal-1',
          product_id: 'p-1',
          product_name: 'Taza',
          quantity: 1,
          deals: { account_id: 'acct-1', contact_id: 'contact-1', status: 'lost' },
        },
      },
    })
    const result = await executeAiTool(
      db as never,
      'request_return',
      { item_id: 'item-1', reason: 'broken', reason_category: 'warranty' },
      CTX,
    )
    expect(result).toBe('cannot file a return — this order was cancelled')
  })
})

describe('check_product', () => {
  it('reports a query error instead of claiming there are no products', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const db = {
      from: () => {
        const result = { data: null, error: { message: 'syntax error in filter' } }
        const chain: Record<string, unknown> = {}
        const self = () => chain
        chain.select = self
        chain.eq = self
        chain.or = self
        chain.limit = () => Promise.resolve(result)
        return chain
      },
    }
    const out = await executeAiTool(db as never, 'check_product', { query: 'taza' }, CTX)
    expect(out).toContain('check_product failed')
    expect(out).not.toContain('no active products')
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('refuses a query that is only filter syntax', async () => {
    const db = recDb({})
    const out = await executeAiTool(db as never, 'check_product', { query: '%,().*_' }, CTX)
    expect(out).toContain('needs a query')
  })
})

describe('sanitizeProductSearch', () => {
  it('strips PostgREST filter and LIKE metacharacters', () => {
    expect(sanitizeProductSearch('taza%,category.eq.x')).toBe('taza category eq x')
    expect(sanitizeProductSearch('a(b)c*d_e\\f"g\'h')).toBe('a b c d e f g h')
  })

  it('keeps ordinary product text, accents and digits', () => {
    expect(sanitizeProductSearch('  Café 500 g  ')).toBe('Café 500 g')
  })

  it('returns empty when nothing searchable is left, and caps the length', () => {
    expect(sanitizeProductSearch('%,().')).toBe('')
    expect(sanitizeProductSearch('a'.repeat(300))).toHaveLength(80)
  })
})
