import { describe, expect, it, vi } from "vitest"
import type { Message, MessageReaction } from "@/types"
import { areMessageRowPropsEqual, type MessageRowProps } from "./message-row"

const message = { id: "m1" } as unknown as Message
const reaction = (id: string) => ({ id }) as unknown as MessageReaction

const onReply = vi.fn()
const onReact = vi.fn()
const onOpenMedia = vi.fn()

const base = (over: Partial<MessageRowProps> = {}): MessageRowProps => ({
  message,
  replyParent: null,
  contactLabel: "Ana",
  reactions: undefined,
  currentUserId: "u1",
  isFocus: false,
  isMatch: false,
  onReply,
  onReact,
  onOpenMedia,
  ...over,
})

describe("areMessageRowPropsEqual", () => {
  it("is true when nothing changed", () => {
    expect(areMessageRowPropsEqual(base(), base())).toBe(true)
  })

  it("is true for a new reactions array with the same elements", () => {
    const r1 = reaction("r1")
    const r2 = reaction("r2")
    expect(
      areMessageRowPropsEqual(base({ reactions: [r1, r2] }), base({ reactions: [r1, r2] })),
    ).toBe(true)
  })

  it("is false when a reaction element differs or the length changes", () => {
    const r1 = reaction("r1")
    expect(
      areMessageRowPropsEqual(base({ reactions: [r1] }), base({ reactions: [reaction("r1")] })),
    ).toBe(false)
    expect(areMessageRowPropsEqual(base({ reactions: [r1] }), base({ reactions: [r1, r1] }))).toBe(
      false,
    )
    expect(areMessageRowPropsEqual(base({ reactions: [r1] }), base({ reactions: undefined }))).toBe(
      false,
    )
  })

  it("is false when isFocus or isMatch changes", () => {
    expect(areMessageRowPropsEqual(base(), base({ isFocus: true }))).toBe(false)
    expect(areMessageRowPropsEqual(base(), base({ isMatch: true }))).toBe(false)
  })

  it("is false when a failed message gets its Meta error code (realtime UPDATE => new ref)", () => {
    const failed = { id: "m1", status: "failed" } as unknown as Message
    const withReason = { ...failed, error_code: 131047 } as unknown as Message
    expect(
      areMessageRowPropsEqual(base({ message: failed }), base({ message: withReason })),
    ).toBe(false)
  })

  it("is false when the message gets a new reference", () => {
    expect(
      areMessageRowPropsEqual(base(), base({ message: { id: "m1" } as unknown as Message })),
    ).toBe(false)
  })
})
