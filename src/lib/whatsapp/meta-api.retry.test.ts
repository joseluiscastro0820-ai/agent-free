import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MetaApiError,
  SEND_RETRY,
  backoffDelayMs,
  isRetryableSendStatus,
  parseRetryAfterMs,
  sendReactionMessage,
  sendTextMessage,
} from './meta-api'

// fetch is stubbed per test; timers are fake so the backoff never really waits.

const OK_BODY = { messages: [{ id: 'wamid.OK' }] }

function reply(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), { status, headers })
}

const sendArgs = {
  phoneNumberId: 'pn-1',
  accessToken: 'tok',
  to: '15551230000',
  text: 'hola',
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // random() = 0.5 => delay = 75% of the ceiling
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('helpers', () => {
  it('retries only 429 and 5xx', () => {
    expect(isRetryableSendStatus(429)).toBe(true)
    expect(isRetryableSendStatus(500)).toBe(true)
    expect(isRetryableSendStatus(503)).toBe(true)
    expect(isRetryableSendStatus(400)).toBe(false)
    expect(isRetryableSendStatus(401)).toBe(false)
    expect(isRetryableSendStatus(404)).toBe(false)
    expect(isRetryableSendStatus(409)).toBe(false)
  })

  it('backoff grows exponentially, is jittered between 50% and 100%, and is capped', () => {
    expect(backoffDelayMs(0, () => 0)).toBe(250)
    expect(backoffDelayMs(0, () => 1)).toBe(500)
    expect(backoffDelayMs(1, () => 1)).toBe(1000)
    expect(backoffDelayMs(2, () => 1)).toBe(2000)
    expect(backoffDelayMs(10, () => 1)).toBe(SEND_RETRY.maxDelayMs)
  })

  it('parses Retry-After as seconds or as an HTTP date, null otherwise', () => {
    expect(parseRetryAfterMs('2')).toBe(2000)
    expect(parseRetryAfterMs('0.5')).toBe(500)
    expect(parseRetryAfterMs(null)).toBeNull()
    expect(parseRetryAfterMs('soon')).toBeNull()
    const now = Date.parse('2026-01-01T00:00:00Z')
    expect(parseRetryAfterMs('Thu, 01 Jan 2026 00:00:03 GMT', now)).toBe(3000)
    expect(parseRetryAfterMs('Wed, 31 Dec 2025 23:00:00 GMT', now)).toBe(0)
  })
})

describe('message send retries', () => {
  it('does not retry (or wait) when the first attempt succeeds', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, OK_BODY))
    await expect(sendTextMessage(sendArgs)).resolves.toEqual({ messageId: 'wamid.OK' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries a 503 once with backoff and then succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(reply(503, { error: { message: 'down', code: 2 } }))
      .mockResolvedValueOnce(reply(200, OK_BODY))
    const p = sendTextMessage(sendArgs)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // attempt 0 backoff = 500 * 0.75 = 375 ms
    await vi.advanceTimersByTimeAsync(374)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(p).resolves.toEqual({ messageId: 'wamid.OK' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('honours Retry-After on a 429', async () => {
    fetchMock
      .mockResolvedValueOnce(
        reply(429, { error: { message: 'slow down', code: 130429 } }, { 'retry-after': '2' })
      )
      .mockResolvedValueOnce(reply(200, OK_BODY))
    const p = sendTextMessage(sendArgs)
    await vi.advanceTimersByTimeAsync(1999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(p).resolves.toEqual({ messageId: 'wamid.OK' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('gives up after 2 retries (3 requests) and throws the last MetaApiError', async () => {
    fetchMock.mockImplementation(async () =>
      reply(500, { error: { message: 'boom', code: 1 } })
    )
    const p = expect(sendTextMessage(sendArgs)).rejects.toMatchObject({
      name: 'MetaApiError',
      status: 500,
      code: 1,
      message: 'boom',
    })
    await vi.advanceTimersByTimeAsync(60_000)
    await p
    expect(fetchMock).toHaveBeenCalledTimes(1 + SEND_RETRY.maxRetries)
  })

  it('never retries a 4xx validation error', async () => {
    fetchMock.mockResolvedValueOnce(
      reply(400, { error: { message: 'bad param', code: 100 } })
    )
    const err = await sendTextMessage(sendArgs).catch((e) => e)
    expect(err).toBeInstanceOf(MetaApiError)
    expect(err).toMatchObject({ status: 400, code: 100, message: 'bad param' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('never retries an expired token (401 / code 190)', async () => {
    fetchMock.mockResolvedValueOnce(
      reply(401, { error: { message: 'Error validating access token', code: 190 } })
    )
    const err = await sendTextMessage(sendArgs).catch((e) => e)
    expect(err).toMatchObject({ status: 401, code: 190 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('never retries a network failure: the POST may already have been accepted', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    await expect(sendTextMessage(sendArgs)).rejects.toThrow('fetch failed')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not wait out a Retry-After longer than the cap', async () => {
    fetchMock.mockResolvedValueOnce(
      reply(429, { error: { message: 'later', code: 130429 } }, { 'retry-after': '120' })
    )
    const err = await sendTextMessage(sendArgs).catch((e) => e)
    expect(err).toMatchObject({ status: 429, retryAfterMs: 120_000 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the plain message text for non-JSON error bodies', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>gateway</html>', { status: 404 }))
    const err = await sendTextMessage(sendArgs).catch((e) => e)
    expect(err).toMatchObject({ status: 404, code: null, message: 'Meta API error: 404' })
  })

  it('applies to the other send helpers too (reaction)', async () => {
    fetchMock
      .mockResolvedValueOnce(reply(502, { error: { message: 'bad gateway' } }))
      .mockResolvedValueOnce(reply(200, OK_BODY))
    const p = sendReactionMessage({
      phoneNumberId: 'pn-1',
      accessToken: 'tok',
      to: '15551230000',
      targetMessageId: 'wamid.X',
      emoji: 'ok',
    })
    await vi.advanceTimersByTimeAsync(1000)
    await expect(p).resolves.toEqual({ messageId: 'wamid.OK' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
