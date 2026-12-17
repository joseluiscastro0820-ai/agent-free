import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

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

// schedule_appointment's Google Calendar step is best effort; stubbed so
// no test touches the network or the encrypted token store.
const cal = vi.hoisted(() => ({
  hasCalendarConnected: vi.fn(),
  createCalendarEvent: vi.fn(),
}))
vi.mock('@/lib/calendar/google-events', () => ({
  hasCalendarConnected: cal.hasCalendarConnected,
  createCalendarEvent: cal.createCalendarEvent,
}))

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


// ------------------------------------------------------------
// schedule_appointment / cancel_appointment
// ------------------------------------------------------------

interface ApptDbOpts {
  conversation?: unknown
  existing?: { id: string; starts_at: string; source: string; title?: string | null }[]
  existingError?: unknown
  insertError?: unknown
  updateRows?: unknown[]
}

/** Stand-in for the appointment tools: thenable query chains per table,
 *  recording every insert/update so tests can assert what was written. */
function apptDb(opts: ApptDbOpts = {}) {
  const inserts: Record<string, unknown>[] = []
  const updates: { table: string; payload: Record<string, unknown> }[] = []
  return {
    inserts,
    updates,
    from(table: string) {
      let mode: 'select' | 'insert' | 'update' = 'select'
      const selectResult =
        table === 'conversations'
          ? { data: opts.conversation === undefined ? { id: 'conv-1' } : opts.conversation, error: null }
          : { data: opts.existing ?? [], error: opts.existingError ?? null }
      const chain: Record<string, unknown> = {}
      const self = () => chain
      chain.select = self
      chain.eq = self
      chain.gte = self
      chain.order = self
      chain.maybeSingle = () => Promise.resolve(selectResult)
      chain.single = () =>
        Promise.resolve(
          mode === 'insert'
            ? opts.insertError
              ? { data: null, error: opts.insertError }
              : { data: { id: 'appt-new' }, error: null }
            : selectResult,
        )
      chain.insert = (payload: Record<string, unknown>) => {
        mode = 'insert'
        inserts.push(payload)
        return chain
      }
      chain.update = (payload: Record<string, unknown>) => {
        mode = 'update'
        updates.push({ table, payload })
        return chain
      }
      chain.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve(
          mode === 'update' ? { data: opts.updateRows ?? [{ id: 'appt-1' }], error: null } : selectResult,
        ).then(res, rej)
      return chain
    },
  }
}

// Fixed "now" so past/future checks are deterministic: 2026-12-17 10:00 Bogota.
const NOW = new Date('2026-12-17T15:00:00Z')

describe('schedule_appointment', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    cal.hasCalendarConnected.mockReset().mockResolvedValue(false)
    cal.createCalendarEvent.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is offered in the catalog, always, with starts_at required', async () => {
    const db = mockDb({
      tags: { data: [], error: null },
      custom_fields: { data: [], error: null },
    }) as never
    const tools = await buildAiTools(db, 'acct-1')
    const sched = tools.find((t) => t.name === 'schedule_appointment')!
    expect(sched).toBeTruthy()
    expect(sched.parameters.required).toEqual(['starts_at'])
    expect(sched.description).toContain('America/Bogota')
    expect(tools.find((t) => t.name === 'cancel_appointment')).toBeTruthy()
  })

  it('books a future slot as source=ai, in Bogota local time, 30 min by default', async () => {
    const db = apptDb()
    const result = await executeAiTool(
      db as never,
      'schedule_appointment',
      { starts_at: '2026-12-20T15:00', title: 'Consulta inicial' },
      CTX,
    )
    expect(result).toContain('appointment scheduled for 2026-12-20 15:00')
    expect(db.inserts).toHaveLength(1)
    expect(db.inserts[0]).toMatchObject({
      account_id: 'acct-1',
      conversation_id: 'conv-1',
      contact_id: 'contact-1',
      title: 'Consulta inicial',
      starts_at: '2026-12-20T20:00:00.000Z',
      ends_at: '2026-12-20T20:30:00.000Z',
      source: 'ai',
    })
    // The AI scheduler never writes a deal.
    expect(db.updates).toHaveLength(0)
  })

  it('clamps a silly duration and honours a sensible one', async () => {
    const db = apptDb()
    await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-20T15:00', duration_minutes: 90 }, CTX)
    await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-21T15:00', duration_minutes: 99999 }, CTX)
    expect(db.inserts[0].ends_at).toBe('2026-12-20T21:30:00.000Z')
    // 99999 min is clamped to the 240 min maximum.
    expect(db.inserts[1].ends_at).toBe('2026-12-22T00:00:00.000Z')
  })

  it('rejects a past date and writes nothing', async () => {
    const db = apptDb()
    const result = await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-17T09:00' }, CTX)
    expect(result).toContain('in the past')
    expect(db.inserts).toHaveLength(0)
  })

  it('rejects an unparseable or date-only starts_at, and one too far away', async () => {
    const db = apptDb()
    expect(await executeAiTool(db as never, 'schedule_appointment', { starts_at: 'mañana' }, CTX)).toContain('not a valid date and time')
    expect(await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-20' }, CTX)).toContain('not a valid date and time')
    expect(await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2030-01-01T10:00' }, CTX)).toContain('days away')
    expect(await executeAiTool(db as never, 'schedule_appointment', {}, CTX)).toContain('needs starts_at')
    expect(db.inserts).toHaveLength(0)
  })

  it('is idempotent: the same slot already scheduled is not duplicated', async () => {
    const db = apptDb({ existing: [{ id: 'a1', starts_at: '2026-12-20T20:00:00+00:00', source: 'ai' }] })
    const result = await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-20T15:00' }, CTX)
    expect(result).toContain('already scheduled')
    expect(result).toContain('nothing was duplicated')
    expect(db.inserts).toHaveLength(0)
  })

  it('refuses a 4th upcoming appointment on the same conversation', async () => {
    const existing = ['2026-12-21', '2026-12-22', '2026-12-23'].map((d, i) => ({
      id: `a${i}`,
      starts_at: `${d}T20:00:00+00:00`,
      source: 'ai',
    }))
    const db = apptDb({ existing })
    const result = await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-24T15:00' }, CTX)
    expect(result).toContain('already has 3 upcoming appointments')
    expect(result).toContain('human')
    expect(db.inserts).toHaveLength(0)
  })

  it('rejects a conversation that is not this contact\'s (other account / other contact)', async () => {
    const db = apptDb({ conversation: null })
    const result = await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-20T15:00' }, CTX)
    expect(result).toBe('cannot schedule — this conversation does not belong to this contact')
    expect(db.inserts).toHaveLength(0)
  })

  it('tells the model to hand off when the insert fails', async () => {
    const db = apptDb({ insertError: { message: 'boom' } })
    const result = await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-20T15:00' }, CTX)
    expect(result).toContain('schedule_appointment failed')
  })

  it('saves the Google Calendar event id when a calendar is connected', async () => {
    cal.hasCalendarConnected.mockResolvedValue(true)
    cal.createCalendarEvent.mockResolvedValue('evt-1')
    const db = apptDb()
    const result = await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-20T15:00' }, CTX)
    expect(result).toContain('appointment scheduled')
    expect(cal.createCalendarEvent).toHaveBeenCalledWith(
      db,
      'acct-1',
      expect.objectContaining({ durationMinutes: 30, start: new Date('2026-12-20T20:00:00Z') }),
    )
    expect(db.updates).toEqual([{ table: 'conversation_appointments', payload: { google_event_id: 'evt-1' } }])
  })

  it('never fails because Google Calendar threw', async () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cal.hasCalendarConnected.mockRejectedValue(new Error('token revoked'))
    const db = apptDb()
    const result = await executeAiTool(db as never, 'schedule_appointment', { starts_at: '2026-12-20T15:00' }, CTX)
    expect(result).toContain('appointment scheduled')
    expect(db.inserts).toHaveLength(1)
    spy.mockRestore()
  })
})

describe('cancel_appointment', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const ai = (id: string, startsAt: string) => ({ id, starts_at: startsAt, source: 'ai' })

  it('cancels the only upcoming AI appointment (status -> cancelled, nothing else)', async () => {
    const db = apptDb({ existing: [ai('a1', '2026-12-20T20:00:00+00:00')] })
    const result = await executeAiTool(db as never, 'cancel_appointment', {}, CTX)
    expect(result).toContain('cancelled')
    expect(db.updates).toEqual([{ table: 'conversation_appointments', payload: { status: 'cancelled' } }])
  })

  it('asks which one when there are several and no starts_at', async () => {
    const db = apptDb({ existing: [ai('a1', '2026-12-20T20:00:00+00:00'), ai('a2', '2026-12-21T20:00:00+00:00')] })
    const result = await executeAiTool(db as never, 'cancel_appointment', {}, CTX)
    expect(result).toContain('ask the customer which one')
    expect(db.updates).toHaveLength(0)
  })

  it('cancels the one matching starts_at', async () => {
    const db = apptDb({ existing: [ai('a1', '2026-12-20T20:00:00+00:00'), ai('a2', '2026-12-21T20:00:00+00:00')] })
    const result = await executeAiTool(db as never, 'cancel_appointment', { starts_at: '2026-12-21T15:00' }, CTX)
    expect(result).toContain('2026-12-21 15:00')
    expect(db.updates).toHaveLength(1)
  })

  it('will not cancel an appointment set by the team or tied to an order', async () => {
    const db = apptDb({ existing: [{ id: 'm1', starts_at: '2026-12-20T20:00:00+00:00', source: 'manual' }] })
    const result = await executeAiTool(db as never, 'cancel_appointment', {}, CTX)
    expect(result).toContain('set by the team')
    expect(db.updates).toHaveLength(0)
  })

  it('reports nothing to cancel, and refuses another contact\'s conversation', async () => {
    expect(await executeAiTool(apptDb() as never, 'cancel_appointment', {}, CTX)).toContain('no upcoming appointment')
    const other = apptDb({ conversation: null })
    expect(await executeAiTool(other as never, 'cancel_appointment', {}, CTX)).toContain('does not belong to this contact')
    expect(other.updates).toHaveLength(0)
  })
})