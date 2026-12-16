"use client";

import { memo, useCallback, useMemo } from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { Message, MessageReaction } from "@/types";
import { MessageActions } from "./message-actions";
import { MessageBubble } from "./message-bubble";
import { buildReplyPreview } from "./reply-quote";

export interface MessageRowProps {
  message: Message;
  /** Message this one replies to, if loaded (same object ref from messagesById). */
  replyParent: Message | null;
  /** contact.name || contact.phone || "Unknown" */
  contactLabel: string;
  reactions: MessageReaction[] | undefined;
  currentUserId: string | undefined;
  /** searchOpen && focusId === message.id */
  isFocus: boolean;
  /** searchOpen && matchSet.has(message.id) (independent of isFocus) */
  isMatch: boolean;
  onReply: (message: Message) => void;
  onReact: (messageId: string, emoji: string) => void | Promise<void>;
  onOpenMedia: (messageId: string | null) => void;
}

function sameReactions(a: MessageReaction[] | undefined, b: MessageReaction[] | undefined) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Exported for tests. Shallow compare + element-wise reactions compare
 * (reactionsByMessageId rebuilds every bucket array on any reaction change).
 *
 * WARNING: if you add a prop to MessageRowProps you MUST add it here too,
 * otherwise the row will not re-render when that prop changes.
 */
export function areMessageRowPropsEqual(prev: MessageRowProps, next: MessageRowProps) {
  return (
    prev.message === next.message &&
    prev.replyParent === next.replyParent &&
    prev.contactLabel === next.contactLabel &&
    prev.currentUserId === next.currentUserId &&
    prev.isFocus === next.isFocus &&
    prev.isMatch === next.isMatch &&
    prev.onReply === next.onReply &&
    prev.onReact === next.onReact &&
    prev.onOpenMedia === next.onOpenMedia &&
    sameReactions(prev.reactions, next.reactions)
  );
}

/**
 * One chat message: search ring wrapper (`data-msg-id` is what the thread's
 * in-chat search scrolls to) + hover actions + bubble. Memoized so a new
 * incoming message or a presence/typing tick doesn't re-render every bubble.
 */
export const MessageRow = memo(function MessageRow({
  message,
  replyParent,
  contactLabel,
  reactions,
  currentUserId,
  isFocus,
  isMatch,
  onReply,
  onReact,
  onOpenMedia,
}: MessageRowProps) {
  const t = useTranslations("Inbox.messageThread");
  const tQuote = useTranslations("Inbox.replyQuote");

  const reply = useMemo(
    () =>
      replyParent
        ? {
            authorLabel:
              replyParent.sender_type === "agent" || replyParent.sender_type === "bot"
                ? t("me")
                : contactLabel,
            preview: buildReplyPreview(replyParent, tQuote),
          }
        : null,
    [replyParent, contactLabel, t, tQuote],
  );

  const handleReply = useCallback(() => onReply(message), [onReply, message]);
  const handleReact = useCallback(
    (emoji: string) => {
      if (emoji) void onReact(message.id, emoji);
    },
    [onReact, message.id],
  );
  const handlePillToggle = useCallback(
    (emoji: string) => {
      const own = reactions?.find(
        (r) => r.actor_type === "agent" && r.actor_id === currentUserId,
      );
      const next = own?.emoji === emoji ? "" : emoji;
      void onReact(message.id, next);
    },
    [reactions, currentUserId, onReact, message.id],
  );

  return (
    <div
      data-msg-id={message.id}
      className={cn(
        "rounded-xl transition-shadow",
        isFocus ? "ring-2 ring-primary" : isMatch ? "ring-1 ring-primary/30" : "",
      )}
    >
      <MessageActions message={message} onReply={handleReply} onReact={handleReact}>
        <MessageBubble
          message={message}
          reply={reply}
          reactions={reactions}
          currentUserId={currentUserId}
          onToggleReaction={handlePillToggle}
          onOpenMedia={onOpenMedia}
        />
      </MessageActions>
    </div>
  );
}, areMessageRowPropsEqual);
