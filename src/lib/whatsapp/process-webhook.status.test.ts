import { beforeEach, describe, expect, it, vi } from 'vitest'

// Delivery-status handling of processWebhook: failure reason capture
// (migration 069), forward-only status writes, replay mode.

const h = vi.hoisted(() => ({
  dispatchWebhookEvent: vi.fn(),
  state: {
    messageUpdates: [] as {
      patch: Record<string, unknown>
      eq: Record<string, unknown>
      inStatuses: unknown
    }[],
    /** Results handed to successive messages.update() calls. */
    messageUpdateResults: [] as { error: unknown }[],
    recipient: null as { id: string; status: string } | null,
    recipientUpdates: [] as Record<string, unknown>[],
    msgRow: { conversation_id: 'conv-1', conversations: { account_id: 'acc-1' } } as unknown,
  },
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from(table: string) {
      if (table === 'messages') {
        return {
          update: (patch: Record<string, unknown>) => {
            const entry = { patch, eq: {} as Record<string, unknown>, inStatuses: undefined as unknown }
            h.state.messageUpdates.push(entry)
            const b = {
              eq: (c: string, v: unknown) => ((entry.eq[c] = v), b),
              in: (_c: string, v: unknown) => ((entry.inStatuses = v), b),
              then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
                Promise.resolve(h.state.messageUpdateResults.shift() ?? { error: null }).then(res, rej),
            }
            return b
          },
          // fan-out lookup: select().eq().limit(1).maybeSingle()
          select: () => ({
            eq: () => ({
              limit: () => ({ maybeSingle: () => Promise.resolve({ data: h.state.msgRow }) }),
            }),
          }),
        }
      }
      if (table === 'broadcast_recipients') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () => Promise.resolve({ data: h.state.recipient, error: null }),
            }),
          }),
          update: (patch: Record<string, unknown>) => {
            h.state.recipientUpdates.push(patch)
            return { eq: () => Promise.resolve({ error: null }) }
          },
        }
      }
      throw new Error(`unexpected table: ${table}`)
    },
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: () => 'tok' }))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  getMediaUrl: vi.fn(),
  downloadMedia: vi.fn(),
  rejectCall: vi.fn(),
}))
vi.mock('@/lib/flows/meta-send', () => ({ engineSendText: vi.fn() }))
vi.mock('@/lib/whatsapp/mirror-inbound-media', () => ({ mirrorInboundMedia: vi.fn() }))
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: vi.fn(),
  isUniqueViolation: () => false,
}))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: vi.fn() }))
vi.mock('@/lib/flows/engine', () => ({ dispatchInboundToFlows: vi.fn() }))
vi.mock('@/lib/ai/auto-reply', () => ({ dispatchInboundToAiReply: vi.fn() }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: h.dispatchWebhookEvent }))
vi.mock('@/lib/whatsapp/send-message', () => ({ sendMessageToConversation: vi.fn() }))
vi.mock('@/lib/returns/create-pending-return', () => ({ createPendingReturn: vi.fn() }))

import { processWebhook, type WebhookBody } from './process-webhook'

function statusBody(status: Record<string, unknown>): WebhookBody {
  return {
    entry: [
      {
        id: 'e1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '1', phone_number_id: 'pn-1' },
              statuses: [
                { id: 'wamid.S1', timestamp: '1700000000', recipient_id: '15551230000', ...status },
              ] as never,
            },
          },
        ],
      },
    ],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  h.state.messageUpdates = []
  h.state.messageUpdateResults = []
  h.state.recipient = null
  h.state.recipientUpdates = []
  h.state.msgRow = { conversation_id: 'conv-1', conversations: { account_id: 'acc-1' } }
  h.dispatchWebhookEvent.mockResolvedValue(undefined)
})

describe('status updates: failure reason', () => {
  it("stores Meta's error code and text when a message fails", async () => {
    await processWebhook(
      statusBody({
        status: 'failed',
        errors: [
          {
            code: 131047,
            title: 'Re-engagement message',
            message: 'Message failed to send because more than 24 hours have passed',
            error_data: { details: 'Message failed to send' },
          },
        ],
      })
    )
    expect(h.state.messageUpdates).toHaveLength(1)
    const u = h.state.messageUpdates[0]
    expect(u.patch).toMatchObject({ status: 'failed', error_code: 131047 })
    expect(String(u.patch.error_message)).toContain('more than 24 hours')
    expect(u.eq).toEqual({ message_id: 'wamid.S1' })
    // failed may only apply to not-yet-delivered rows (or re-apply to failed)
    expect(u.inStatuses).toEqual(['sending', 'sent', 'failed'])
  })

  it('writes just the status when a failed event carries no errors', async () => {
    await processWebhook(statusBody({ status: 'failed' }))
    expect(h.state.messageUpdates[0].patch).toEqual({ status: 'failed' })
  })

  it('tolerates migration 069 not being applied: retries without the error columns', async () => {
    h.state.messageUpdateResults = [
      { error: { code: '42703', message: 'column "error_code" of relation "messages" does not exist' } },
      { error: null },
    ]
    await processWebhook(
      statusBody({ status: 'failed', errors: [{ code: 131026, message: 'Message undeliverable' }] })
    )
    expect(h.state.messageUpdates).toHaveLength(2)
    expect(h.state.messageUpdates[0].patch).toHaveProperty('error_code', 131026)
    expect(h.state.messageUpdates[1].patch).toEqual({ status: 'failed' })
    // not logged as an error: the status itself was saved
    expect(console.error).not.toHaveBeenCalled()
  })

  it("keeps the reason on the broadcast recipient's existing error_message column", async () => {
    h.state.recipient = { id: 'r1', status: 'sent' }
    await processWebhook(
      statusBody({ status: 'failed', errors: [{ code: 131049, message: 'Not delivered to maintain healthy ecosystem engagement' }] })
    )
    expect(h.state.recipientUpdates[0]).toMatchObject({ status: 'failed' })
    expect(String(h.state.recipientUpdates[0].error_message)).toMatch(/^131049 Not delivered/)
  })
})

describe('status updates: forward-only writes', () => {
  it.each([
    ['delivered', ['sending', 'sent']],
    ['read', ['sending', 'sent', 'delivered']],
    ['sent', ['sending']],
  ])("'%s' only applies on top of earlier states", async (status, from) => {
    await processWebhook(statusBody({ status }))
    expect(h.state.messageUpdates[0].inStatuses).toEqual(from)
    expect(h.state.messageUpdates[0].patch).toEqual({ status })
  })

  it('does not write an unknown status at all', async () => {
    await processWebhook(statusBody({ status: 'deleted' }))
    expect(h.state.messageUpdates).toHaveLength(0)
  })
})

describe('status updates: replay mode', () => {
  it('announces the status to API subscribers on the live path', async () => {
    await processWebhook(statusBody({ status: 'delivered' }))
    expect(h.dispatchWebhookEvent).toHaveBeenCalledTimes(1)
    expect(h.dispatchWebhookEvent.mock.calls[0][2]).toBe('message.status_updated')
  })

  it('does NOT re-announce it when replaying from the inbox, but still applies the status', async () => {
    await processWebhook(statusBody({ status: 'delivered' }), { replay: true })
    expect(h.state.messageUpdates).toHaveLength(1)
    expect(h.dispatchWebhookEvent).not.toHaveBeenCalled()
  })
})
