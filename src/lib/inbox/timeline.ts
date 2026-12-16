/**
 * Builds the chronological timeline shown in the message thread: customer /
 * agent messages interleaved with internal notes (contact_notes) and
 * conversation events (conversation_events: stage changes, assignment,
 * AI pause/resume/handoff). Pure so the ordering rules are unit-tested.
 */

export interface TimelineMessage {
  id: string
  created_at: string
}

export interface TimelineNote {
  id: string
  created_at: string
  note_text: string
  user_id: string | null
}

export type ConversationEventType =
  | "stage_changed"
  | "deal_status"
  | "assigned"
  | "ai_paused"
  | "ai_resumed"
  | "ai_handoff"
  | "call"
  | "ad_referral"

export interface TimelineEvent {
  id: string
  created_at: string
  type: ConversationEventType
  payload: Record<string, unknown>
  actor_user_id: string | null
}

export type TimelineItem<M extends TimelineMessage = TimelineMessage> =
  | { kind: "message"; id: string; created_at: string; message: M }
  | { kind: "note"; id: string; created_at: string; note: TimelineNote }
  | { kind: "event"; id: string; created_at: string; event: TimelineEvent }

const KIND_ORDER: Record<TimelineItem["kind"], number> = {
  message: 0,
  event: 1,
  note: 2,
}

function time(iso: string): number {
  const t = new Date(iso).getTime()
  return Number.isNaN(t) ? 0 : t
}

/**
 * Merge messages, notes and events ascending by created_at. Ties keep a
 * stable order (message, event, note), then input order.
 *
 * `since`: when older messages are not loaded yet (pagination), notes and
 * events older than the oldest loaded message are hidden so they don't
 * float above a thread that "starts" later; they appear once the older
 * page loads. Pass null/undefined when the whole history is loaded.
 */
export function buildTimeline<M extends TimelineMessage>(
  messages: M[],
  notes: TimelineNote[],
  events: TimelineEvent[],
  since?: string | null,
): TimelineItem<M>[] {
  const sinceMs = since ? time(since) : null
  const items: TimelineItem<M>[] = []
  for (const message of messages) {
    items.push({ kind: "message", id: message.id, created_at: message.created_at, message })
  }
  for (const note of notes) {
    if (sinceMs !== null && time(note.created_at) < sinceMs) continue
    items.push({ kind: "note", id: note.id, created_at: note.created_at, note })
  }
  for (const event of events) {
    if (sinceMs !== null && time(event.created_at) < sinceMs) continue
    items.push({ kind: "event", id: event.id, created_at: event.created_at, event })
  }

  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const dt = time(a.item.created_at) - time(b.item.created_at)
      if (dt !== 0) return dt
      const dk = KIND_ORDER[a.item.kind] - KIND_ORDER[b.item.kind]
      if (dk !== 0) return dk
      return a.index - b.index
    })
    .map((x) => x.item)
}

/** Insert or replace by id, keeping the list unsorted-safe (sorted later). */
export function upsertById<T extends { id: string }>(prev: T[], row: T): T[] {
  const i = prev.findIndex((r) => r.id === row.id)
  if (i === -1) return [...prev, row]
  const copy = prev.slice()
  copy[i] = row
  return copy
}

export function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null
}
