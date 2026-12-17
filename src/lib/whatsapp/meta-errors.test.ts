import { describe, expect, it } from 'vitest'
import en from '../../../messages/en.json'
import es from '../../../messages/es.json'
import ko from '../../../messages/ko.json'
import {
  META_ERROR_KEYS,
  isMetaTokenError,
  isMissingColumnError,
  knownMetaErrorCodes,
  metaErrorKey,
  summarizeStatusErrors,
} from './meta-errors'

describe('metaErrorKey', () => {
  it.each([
    [131047, 'outsideWindow'],
    [131026, 'notDeliverable'],
    [131048, 'spamLimit'],
    [131049, 'marketingLimit'],
    [130429, 'rateLimit'],
    [131056, 'pairRateLimit'],
    [132000, 'templateParams'],
    [132012, 'templateParams'],
    [132001, 'templateMissing'],
    [132015, 'templatePaused'],
    [132016, 'templateDisabled'],
    [190, 'tokenInvalid'],
    [100, 'invalidParam'],
  ])('maps %i to %s', (code, key) => {
    expect(metaErrorKey(code)).toBe(key)
  })

  it('returns null for unmapped, null and undefined codes', () => {
    expect(metaErrorKey(999999)).toBeNull()
    expect(metaErrorKey(null)).toBeNull()
    expect(metaErrorKey(undefined)).toBeNull()
  })

  it('only ever returns declared keys', () => {
    for (const code of knownMetaErrorCodes()) {
      expect(META_ERROR_KEYS).toContain(metaErrorKey(code))
    }
  })
})

describe('Inbox.metaErrors translations', () => {
  for (const [locale, messages] of [
    ['es', es],
    ['en', en],
    ['ko', ko],
  ] as const) {
    it(`${locale} has a non-empty text for every key`, () => {
      const ns = (messages as unknown as { Inbox: { metaErrors: Record<string, string> } })
        .Inbox.metaErrors
      for (const key of META_ERROR_KEYS) {
        expect(typeof ns[key], `${locale}.${key}`).toBe('string')
        expect(ns[key].trim().length, `${locale}.${key}`).toBeGreaterThan(0)
      }
      // and no stray keys the code does not know about
      expect(Object.keys(ns).sort()).toEqual([...META_ERROR_KEYS].sort())
    })
  }
})

describe('isMetaTokenError', () => {
  it('is true for code 190, and for code 0 only with HTTP 401', () => {
    expect(isMetaTokenError({ code: 190, status: 400 })).toBe(true)
    expect(isMetaTokenError({ code: 0, status: 401 })).toBe(true)
    expect(isMetaTokenError({ code: 0, status: 400 })).toBe(false)
    expect(isMetaTokenError({ code: 100, status: 400 })).toBe(false)
    expect(isMetaTokenError({ code: null, status: 401 })).toBe(false)
  })
})

describe('isMissingColumnError', () => {
  it('recognises Postgres and PostgREST missing-column errors', () => {
    expect(isMissingColumnError({ code: '42703' })).toBe(true)
    expect(isMissingColumnError({ code: 'PGRST204' })).toBe(true)
    expect(
      isMissingColumnError({ message: 'column "error_code" of relation "messages" does not exist' })
    ).toBe(true)
    expect(
      isMissingColumnError({ message: "Could not find the 'error_code' column of 'messages' in the schema cache" })
    ).toBe(true)
  })
  it('is false for other errors and for null', () => {
    expect(isMissingColumnError({ code: '23505', message: 'duplicate key' })).toBe(false)
    expect(isMissingColumnError(null)).toBe(false)
  })
})

describe('summarizeStatusErrors', () => {
  it('returns null when there is nothing usable', () => {
    expect(summarizeStatusErrors(undefined)).toBeNull()
    expect(summarizeStatusErrors([])).toBeNull()
    expect(summarizeStatusErrors([null])).toBeNull()
    expect(summarizeStatusErrors([{}])).toBeNull()
  })

  it('takes the first error: code, message (else title) and extra details', () => {
    expect(
      summarizeStatusErrors([
        { code: 131047, title: 'Re-engagement', message: 'More than 24 hours', error_data: { details: 'Window closed' } },
        { code: 1 },
      ])
    ).toEqual({ code: 131047, message: 'More than 24 hours - Window closed' })
    expect(summarizeStatusErrors([{ code: 131026, title: 'Undeliverable' }])).toEqual({
      code: 131026,
      message: 'Undeliverable',
    })
    expect(summarizeStatusErrors([{ code: 5 }])).toEqual({ code: 5, message: null })
  })

  it('does not repeat details already in the message and caps the length', () => {
    expect(
      summarizeStatusErrors([{ code: 1, message: 'Window closed today', error_data: { details: 'Window closed' } }])
    ).toEqual({ code: 1, message: 'Window closed today' })
    const long = summarizeStatusErrors([{ code: 1, message: 'x'.repeat(900) }])
    expect(long?.message?.length).toBe(503)
  })
})
