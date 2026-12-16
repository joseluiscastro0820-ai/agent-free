import { describe, expect, it } from "vitest"
import type { Conversation } from "@/types"
import { patchConversationById } from "./patch-conversation"

const conv = (id: string, unread_count = 0, last_message_text = "hi") =>
  ({ id, unread_count, last_message_text }) as unknown as Conversation

describe("patchConversationById", () => {
  it("returns the same array when the id is not in the list", () => {
    const list = [conv("a"), conv("b")]
    expect(patchConversationById(list, "zzz", { unread_count: 3 })).toBe(list)
  })

  it("returns the same array when every patched field is already equal", () => {
    const list = [conv("a", 2), conv("b")]
    expect(patchConversationById(list, "a", { unread_count: 2 })).toBe(list)
  })

  it("replaces only the patched row; the others keep their identity", () => {
    const a = conv("a", 0)
    const b = conv("b", 1)
    const c = conv("c", 5)
    const list = [a, b, c]
    const next = patchConversationById(list, "b", { unread_count: 0 })
    expect(next).not.toBe(list)
    expect(next[0]).toBe(a)
    expect(next[2]).toBe(c)
    expect(next[1]).not.toBe(b)
    expect(next[1]).toMatchObject({ id: "b", unread_count: 0, last_message_text: "hi" })
    // input is not mutated
    expect(list[1]).toBe(b)
    expect(b.unread_count).toBe(1)
  })

  it("supports a function patch and treats a null result as no change", () => {
    const list = [conv("a", 1)]
    expect(patchConversationById(list, "a", () => null)).toBe(list)
    const next = patchConversationById(list, "a", (c) => ({ unread_count: c.unread_count + 1 }))
    expect(next).not.toBe(list)
    expect(next[0].unread_count).toBe(2)
  })
})
