/**
 * Per-conversation unsent text drafts, kept in localStorage so switching
 * chats (or reloading) never loses - or leaks into another chat - what the
 * agent was typing. Storage is a per-device convenience: every access is
 * wrapped in try/catch because it can be missing or throw (private mode,
 * blocked site data).
 */
const PREFIX = 'agentfree:draft:'

/**
 * Draft id for a contact's unsent private note (inbox contact panel). Same
 * store as the message drafts, namespaced so a note never collides with a
 * conversation id.
 */
export function noteDraftKey(contactId: string): string {
  return `note:${contactId}`
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function defaultStorage(): DraftStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readDraft(
  conversationId: string,
  storage: DraftStorage | null = defaultStorage(),
): string {
  try {
    return storage?.getItem(PREFIX + conversationId) ?? ''
  } catch {
    return ''
  }
}

/** Saves the draft; an empty (or whitespace-only) draft removes the entry. */
export function writeDraft(
  conversationId: string,
  text: string,
  storage: DraftStorage | null = defaultStorage(),
): void {
  try {
    if (!storage) return
    if (text.trim() === '') storage.removeItem(PREFIX + conversationId)
    else storage.setItem(PREFIX + conversationId, text)
  } catch {
    // Persistence is best-effort.
  }
}
