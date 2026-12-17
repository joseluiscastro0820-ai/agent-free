"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { MESSAGE_PAGE_SIZE } from "@/lib/inbox/merge-messages";
import { shouldAutoScroll } from "@/lib/inbox/auto-scroll";
import {
  findMatches,
  stepIndex,
  CHAT_SEARCH_MIN_CHARS,
  type ChatJumpTarget,
} from "@/lib/inbox/chat-search";
import {
  buildTimeline,
  upsertById,
  type TimelineEvent,
  type TimelineNote,
} from "@/lib/inbox/timeline";
import { useAuth } from "@/hooks/use-auth";
import { usePresence } from "@/hooks/use-presence";
import { PresenceDot } from "@/components/presence/presence-dot";
import { presenceLabel } from "@/lib/presence";
import { cn } from "@/lib/utils";
import type {
  Conversation,
  Message,
  MessageReaction,
  Contact,
  ConversationStatus,
  MessageTemplate,
  Profile,
  InteractiveMessagePayload,
} from "@/types";
import {
  MessageSquare,
  ChevronDown,
  UserPlus,
  Check,
  Clock,
  ArrowLeft,
  RefreshCw,
  PanelRightOpen,
  PanelRightClose,
  Pin,
  PinOff,
  Search,
  ChevronUp,
  X,
} from "lucide-react";
import { format, isToday, isYesterday, differenceInHours } from "date-fns";
import type { Locale } from "date-fns";
import { useTranslations } from "next-intl";
import {
  OUTSIDE_24H_META_CODE,
  OUTSIDE_24H_WINDOW_CODE,
} from "@/lib/whatsapp/meta-errors";
import { isSessionExpired } from "@/lib/whatsapp/session-window";
import { useDateFnsLocale } from "@/i18n/date-locale";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { MessageRow } from "./message-row";
import { MediaLightbox } from "./media-lightbox";
import { collectMediaGallery } from "@/lib/media/gallery";
import {
  MessageComposer,
  CHAT_MEDIA_BUCKET,
  type SendMediaPayload,
} from "./message-composer";
import { deleteAccountMedia } from "@/lib/storage/upload-media";
import { TemplatePicker } from "./template-picker";
import { AiThreadBanner } from "./ai-thread-banner";
import { ThreadEvent, ThreadNote } from "./thread-annotations";
import { buildReplyPreview } from "./reply-quote";
import { renderTemplateBody } from "@/lib/whatsapp/template-body";
import { toast } from "sonner";

interface ReplyDraft {
  id: string;
  authorLabel: string;
  preview: string;
}

interface MessageThreadProps {
  conversation: Conversation | null;
  contact: Contact | null;
  messages: Message[];
  onMessagesLoaded: (messages: Message[]) => void;
  /** Older page (oldest first) fetched by "load earlier messages"; the parent prepends it. */
  onOlderMessagesLoaded?: (older: Message[]) => void;
  onNewMessage: (message: Message) => void;
  onUpdateMessage: (id: string, updates: Partial<Message>) => void;
  onStatusChange: (conversationId: string, status: ConversationStatus) => void;
  /** Pin/unpin the chat; `pinnedAt` null = unpinned. Optional so other mounts keep working. */
  onPinChange?: (conversationId: string, pinnedAt: string | null) => void;
  /** Jump request from the list's message search: open the chat on this message. */
  jumpTarget?: ChatJumpTarget | null;
  /** Called once the jump was resolved (or given up) so the parent clears it. */
  onJumpHandled?: () => void;
  onAssignChange: (
    conversationId: string,
    assignedAgentId: string | null,
  ) => void;
  /**
   * On mobile, the thread is shown full-screen with the conversation list
   * hidden. This callback lets the page deselect the active conversation
   * and reveal the list again. Rendered as a back-arrow in the header on
   * mobile only.
   */
  onBack?: () => void;
  /**
   * Increment to force the messages + reactions fetch effects to refire.
   * Parent bumps this on realtime reconnect / tab visibility → visible
   * so the open thread catches up on any events sent while the WS was
   * disconnected or the tab was throttled. Optional so existing callers
   * keep working.
   */
  resyncToken?: number;
  /**
   * Fired by the manual-refresh button in the thread header. The parent
   * typically bumps the same `resyncToken` it controls — this gives the
   * user a way to force a refetch when they suspect realtime missed an
   * event (or they're impatient). Optional so existing callers keep
   * working; the button is only rendered when this is provided.
   */
  onRefresh?: () => void;
  /**
   * Desktop-only contact-panel toggle. The page owns the open/closed
   * state (it's the one that renders the sidebar), so the thread just
   * reflects it and asks the page to flip it. Both optional so existing
   * callers keep working; the toggle button only renders when
   * `onToggleContactPanel` is wired up.
   */
  contactPanelOpen?: boolean;
  onToggleContactPanel?: () => void;
  /** Mobile/tablet: open the contact panel as a side drawer (the permanent panel is lg+ only). */
  onOpenContactDrawer?: () => void;
}

function formatDateSeparator(
  dateStr: string,
  t: ReturnType<typeof useTranslations>,
  dateLocale: Locale,
): string {
  const date = new Date(dateStr);
  if (isToday(date)) return t("today");
  if (isYesterday(date)) return t("yesterday");
  return format(date, "MMMM d, yyyy", { locale: dateLocale });
}

function groupMessagesByDate<T extends { created_at: string }>(messages: T[]) {
  const groups: { date: string; messages: T[] }[] = [];
  let currentDate = "";

  for (const msg of messages) {
    const day = format(new Date(msg.created_at), "yyyy-MM-dd");
    if (day !== currentDate) {
      currentDate = day;
      groups.push({ date: msg.created_at, messages: [msg] });
    } else {
      groups[groups.length - 1].messages.push(msg);
    }
  }

  return groups;
}

const STATUS_OPTIONS: { label: string; value: ConversationStatus; color: string }[] = [
  { label: "Open", value: "open", color: "text-primary" },
  { label: "Pending", value: "pending", color: "text-amber-400" },
  { label: "Closed", value: "closed", color: "text-muted-foreground" },
];

/**
 * WhatsApp-style doodle background applied to the chat area (both the
 * active thread and the empty state). The SVG tile lives at
 * `/public/inbox-doodle.svg`; the slate-950 colour sits underneath so
 * the doodles read as a subtle pattern rather than a stark grid.
 *
 * Defined once at module scope so the two render paths can't drift —
 * if we ever switch the asset, both spots update together.
 */
const DOODLE_BG_CLASSES =
  "bg-background bg-[url('/inbox-doodle.svg')] bg-repeat";

export function MessageThread({
  conversation,
  contact,
  messages,
  onMessagesLoaded,
  onOlderMessagesLoaded,
  onNewMessage,
  onUpdateMessage,
  onStatusChange,
  onPinChange,
  jumpTarget,
  onJumpHandled,
  onAssignChange,
  onBack,
  resyncToken = 0,
  onRefresh,
  contactPanelOpen,
  onToggleContactPanel,
  onOpenContactDrawer,
}: MessageThreadProps) {
  const t = useTranslations("Inbox.messageThread");
  const dateLocale = useDateFnsLocale();
  const tTimer = useTranslations("Inbox.sessionTimer");
  const tQuote = useTranslations("Inbox.replyQuote");
  const tMeta = useTranslations("Inbox.metaErrors");

  const { user } = useAuth();
  const { getPresence, getRow, now } = usePresence();
  const [loading, setLoading] = useState(false);
  // Pagination: the thread loads the latest MESSAGE_PAGE_SIZE messages and
  // fetches earlier pages on demand (scroll to top / button).
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const lastFetchedConvRef = useRef<string | undefined>(undefined);
  const prependAnchorRef = useRef<number | null>(null);
  const lastMsgIdRef = useRef<string | null>(null);
  const scrolledConvRef = useRef<string | undefined>(undefined);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [reactions, setReactions] = useState<MessageReaction[]>([]);
  // Purely visual spin state for the manual-refresh button. The actual
  // refetch is fire-and-forget through `onRefresh` (which bumps the
  // parent's resyncToken); the 700ms spin is just feedback so the click
  // doesn't feel like a no-op. Cleared via the timer ref on unmount.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);
  const handleRefreshClick = useCallback(() => {
    if (isRefreshing || !onRefresh) return;
    setIsRefreshing(true);
    onRefresh();
    refreshTimerRef.current = setTimeout(() => {
      setIsRefreshing(false);
      refreshTimerRef.current = null;
    }, 700);
  }, [isRefreshing, onRefresh]);
  const [replyTo, setReplyTo] = useState<ReplyDraft | null>(null);
  // Which attachment the media viewer is showing. Lives here rather than in
  // the bubble so the viewer can page through every image/video in the
  // thread (issue #373). Paired with the conversation it belongs to and read
  // back through that check below, so switching threads closes the viewer
  // without an effect racing the messages refetch.
  const [openMedia, setOpenMedia] = useState<{
    conversationId: string;
    messageId: string;
  } | null>(null);

  // Profiles are bounded by RLS to rows the current user is allowed to
  // see — today that's just the current user, but the dropdown keeps the
  // shape ready for shared-team workspaces without a refactor.
  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("profiles")
      .select("*")
      .order("full_name")
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.error("Failed to fetch profiles:", error);
          return;
        }
        setProfiles((data as Profile[]) ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 24-hour session timer
  const sessionInfo = useMemo(() => {
    if (!messages.length) return { expired: false, remaining: "" };

    // Find last customer message
    const lastCustomerMsg = [...messages]
      .reverse()
      .find((m) => m.sender_type === "customer");

    if (!lastCustomerMsg) return { expired: true, remaining: "No customer messages" };

    const hoursSince = differenceInHours(new Date(), new Date(lastCustomerMsg.created_at));
    // Same rule the server enforces on /api/whatsapp/send (409).
    const expired = isSessionExpired(lastCustomerMsg.created_at);

    if (expired) {
      return { expired: true, remaining: tTimer("expired") };
    }

    const hoursLeft = 24 - hoursSince;
    const remaining =
      hoursLeft >= 1
        ? tTimer("xhRemaining", { hours: Math.floor(hoursLeft) })
        : tTimer("xmRemaining", { minutes: Math.floor(hoursLeft * 60) });

    return { expired, remaining };
  }, [messages, tTimer]);

  // Store latest callback in a ref so fetchMessages doesn't need to
  // depend on `onMessagesLoaded` — otherwise parent re-renders cause
  // fetchMessages to change → useEffect re-fires → refetch → realtime
  // UPDATE on conversations.unread_count → parent re-renders → LOOP.
  // The ref is written inside an effect so the mutation doesn't happen
  // during render (React 19 refs rule); consumers only read `.current`
  // inside the async fetch completion, which runs after the render.
  const onMessagesLoadedRef = useRef(onMessagesLoaded);
  useEffect(() => {
    onMessagesLoadedRef.current = onMessagesLoaded;
  });

  const conversationId = conversation?.id;
  const unreadCount = conversation?.unread_count ?? 0;

  const mediaMessageId =
    openMedia && openMedia.conversationId === conversationId
      ? openMedia.messageId
      : null;
  const handleMediaChange = useCallback(
    (messageId: string | null) => {
      setOpenMedia(
        messageId && conversationId ? { conversationId, messageId } : null,
      );
    },
    [conversationId],
  );

  // Fetch messages whenever the selected conversation changes. Kept
  // separate from the unread-reset effect so that incoming messages
  // arriving while the thread is open don't trigger a full refetch —
  // they only flip unreadCount, which only the reset effect listens to.
  useEffect(() => {
    if (!conversationId) return;

    const supabase = createClient();
    let cancelled = false;

    (async () => {
      // Same conversation as the last fetch = a resync (tab back, WS
      // reconnect, manual refresh), not an open.
      const isResync = lastFetchedConvRef.current === conversationId;
      lastFetchedConvRef.current = conversationId;
      if (!isResync) setHasMore(false);
      setLoading(true);

      // Latest page only (newest first, then flipped) - older history is
      // loaded on demand so opening a long chat stays fast.
      const { data, error } = await supabase
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(MESSAGE_PAGE_SIZE);

      if (cancelled) return;

      if (error) {
        console.error("Failed to fetch messages:", error);
      } else {
        const rows = ((data ?? []) as Message[]).slice().reverse();
        onMessagesLoadedRef.current(rows);
        if (rows.length < MESSAGE_PAGE_SIZE) setHasMore(false);
        else if (!isResync) setHasMore(true);
      }

      if (!cancelled) setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus —
    // realtime is best-effort and any message events sent while the WS
    // was disconnected or throttled are otherwise lost.
  }, [conversationId, resyncToken]);

  // Reactions fetch — pulls the current state from the DB. Kept separate
  // from the channel subscription below so a `resyncToken` bump just
  // refetches the rows without also tearing down and rebuilding the
  // realtime channel.
  useEffect(() => {
    if (!conversationId) {
      setReactions([]);
      return;
    }
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("message_reactions")
        .select("*")
        .eq("conversation_id", conversationId);
      if (cancelled) return;
      if (error) {
        console.error("Failed to fetch reactions:", error);
        return;
      }
      setReactions((data as MessageReaction[]) ?? []);
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, resyncToken]);

  // Reactions realtime subscription per conversation. Subscribing here
  // (not at the page level) keeps the channel scoped to the visible
  // conversation and avoids cross-conversation chatter on a busy inbox.
  useEffect(() => {
    if (!conversationId) return;
    const supabase = createClient();

    const channel = supabase
      .channel(`reactions:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => {
            if (prev.some((r) => r.id === row.id)) return prev;
            // Swap any matching optimistic temp row for the real one so
            // the pill doesn't double up after a successful POST.
            const tempIdx = prev.findIndex(
              (r) =>
                r.id.startsWith("temp-") &&
                r.message_id === row.message_id &&
                r.actor_type === row.actor_type &&
                r.actor_id === row.actor_id,
            );
            if (tempIdx >= 0) {
              const copy = prev.slice();
              copy[tempIdx] = row;
              return copy;
            }
            return [...prev, row];
          });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => prev.map((r) => (r.id === row.id ? row : r)));
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const old = payload.old as Partial<MessageReaction>;
          if (!old?.id) return;
          setReactions((prev) => prev.filter((r) => r.id !== old.id));
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId]);

  // Internal notes (per contact) and conversation events (per conversation)
  // shown inline in the thread. Fetched on open + resync, kept live by a
  // realtime channel scoped to the visible conversation.
  const [notes, setNotes] = useState<TimelineNote[]>([]);
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const extrasKeyRef = useRef<string | null>(null);
  const contactId = contact?.id;

  useEffect(() => {
    if (!conversationId) {
      setNotes([]);
      setEvents([]);
      return;
    }
    const key = `${conversationId}:${contactId ?? ""}`;
    if (extrasKeyRef.current !== key) {
      extrasKeyRef.current = key;
      setNotes([]);
      setEvents([]);
    }
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const [notesRes, eventsRes] = await Promise.all([
        contactId
          ? supabase
              .from("contact_notes")
              .select("id, created_at, note_text, user_id")
              .eq("contact_id", contactId)
              .order("created_at", { ascending: true })
              .limit(200)
          : Promise.resolve({ data: [], error: null }),
        supabase
          .from("conversation_events")
          .select("id, created_at, type, payload, actor_user_id")
          .eq("conversation_id", conversationId)
          .order("created_at", { ascending: true })
          .limit(200),
      ]);
      if (cancelled) return;
      if (notesRes.error) {
        console.error("Failed to fetch notes:", notesRes.error);
      } else {
        setNotes((notesRes.data as TimelineNote[]) ?? []);
      }
      if (eventsRes.error) {
        console.error("Failed to fetch events:", eventsRes.error);
      } else {
        setEvents((eventsRes.data as TimelineEvent[]) ?? []);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, contactId, resyncToken]);

  useEffect(() => {
    if (!conversationId) return;
    const supabase = createClient();
    let channel = supabase
      .channel(`thread-extras:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "conversation_events",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as TimelineEvent;
          setEvents((prev) => upsertById(prev, row));
        },
      );
    if (contactId) {
      channel = channel
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "contact_notes",
            filter: `contact_id=eq.${contactId}`,
          },
          (payload) => {
            const row = payload.new as TimelineNote;
            setNotes((prev) => upsertById(prev, row));
          },
        )
        .on(
          "postgres_changes",
          {
            event: "DELETE",
            schema: "public",
            table: "contact_notes",
          },
          (payload) => {
            const old = payload.old as Partial<TimelineNote>;
            if (!old?.id) return;
            setNotes((prev) => prev.filter((n) => n.id !== old.id));
          },
        );
    }
    channel.subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId, contactId]);

  // Clear any in-progress reply draft when the active conversation changes —
  // a quote pulled from conversation A shouldn't bleed into conversation B.
  useEffect(() => {
    setReplyTo(null);
  }, [conversationId]);

  // Reset the server-side unread_count to 0 whenever an unread count
  // surfaces on the active conversation — covers both (a) opening a
  // conversation that had unread messages and (b) new messages arriving
  // while the user is already viewing the thread (webhook server-bumps
  // unread_count to N+1; the realtime UPDATE propagates it into the
  // client, which re-runs this effect and flips it back to 0).
  //
  // Depends on the raw count, not a derived "is it unread" boolean: two
  // messages landing back-to-back bump the server 0 -> 1 -> 2, and a
  // boolean dependency sees "true" both times, so React never detects a
  // change and skips the second reset — the row is left stuck unread in
  // the DB, which only becomes visible once the agent leaves the thread
  // (the badge reappears in the list even though they read everything).
  // The numeric dependency re-fires on every distinct count, 1 -> 2
  // included, and still stops once it reaches 0.
  useEffect(() => {
    if (!conversationId || unreadCount === 0) return;
    const supabase = createClient();
    supabase
      .from("conversations")
      .update({ unread_count: 0 })
      .eq("id", conversationId)
      .then(({ error }) => {
        if (error) console.error("Failed to reset unread_count:", error);
      });
  }, [conversationId, unreadCount]);

  const activeConvRef = useRef(conversationId);
  useEffect(() => {
    activeConvRef.current = conversationId;
  }, [conversationId]);

  // Fetch the page of messages just before the oldest one on screen.
  const loadOlder = useCallback(async () => {
    if (!conversationId || loadingOlder || !hasMore) return;
    const oldest = messages.find((m) => !m.id.startsWith("temp-"));
    if (!oldest) return;
    setLoadingOlder(true);
    const supabase = createClient();
    const { data, error } = await supabase
      .from("messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .lt("created_at", oldest.created_at)
      .order("created_at", { ascending: false })
      .limit(MESSAGE_PAGE_SIZE);
    // The agent switched chats while this was in flight - drop it.
    if (activeConvRef.current !== conversationId) {
      setLoadingOlder(false);
      return;
    }
    if (error) {
      console.error("Failed to fetch older messages:", error);
      setLoadingOlder(false);
      return;
    }
    const rows = ((data ?? []) as Message[]).slice().reverse();
    const el = scrollRef.current;
    // Remember distance from the bottom so the view does not jump when
    // the older page is prepended (see the auto-scroll effect below).
    if (rows.length > 0 && el) prependAnchorRef.current = el.scrollHeight - el.scrollTop;
    onOlderMessagesLoaded?.(rows);
    setHasMore(rows.length === MESSAGE_PAGE_SIZE);
    setLoadingOlder(false);
  }, [conversationId, loadingOlder, hasMore, messages, onOlderMessagesLoaded]);

  const handleMessagesScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (e.currentTarget.scrollTop < 120 && hasMore && !loadingOlder) void loadOlder();
    },
    [hasMore, loadingOlder, loadOlder],
  );

  // ---- In-chat search (lupa in the header) + jump from the list ----
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPos, setSearchPos] = useState(0);
  // Message to land on when it is not among the text matches (e.g. the
  // list matched it with different accent rules).
  const [jumpFocusId, setJumpFocusId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pendingJumpRef = useRef<ChatJumpTarget | null>(null);
  const jumpSawLoadingRef = useRef(false);
  const jumpPagesRef = useRef(0);
  const scrolledFocusRef = useRef<string | null>(null);

  const matchIds = useMemo(
    () => (searchOpen ? findMatches(messages, searchQuery) : []),
    [searchOpen, messages, searchQuery],
  );
  const matchSet = useMemo(() => new Set(matchIds), [matchIds]);
  const matchPos = matchIds.length
    ? Math.min(searchPos, matchIds.length - 1)
    : 0;
  const focusId = matchIds.length ? matchIds[matchPos] : searchOpen ? jumpFocusId : null;

  // Switching chats closes the search (a jump re-opens it below).
  useEffect(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchPos(0);
    setJumpFocusId(null);
    scrolledFocusRef.current = null;
    pendingJumpRef.current = null;
  }, [conversationId]);

  // Register a jump request for this conversation.
  useEffect(() => {
    if (!jumpTarget || jumpTarget.conversationId !== conversationId) return;
    pendingJumpRef.current = jumpTarget;
    jumpSawLoadingRef.current = false;
    jumpPagesRef.current = 0;
    scrolledFocusRef.current = null;
    setSearchOpen(true);
    setSearchQuery(jumpTarget.query);
    setSearchPos(Number.MAX_SAFE_INTEGER);
    setJumpFocusId(null);
  }, [jumpTarget, conversationId]);

  // Resolve the jump: wait for the first load, then page back until the
  // message is on screen (bounded), then hand control back to the parent.
  useEffect(() => {
    const target = pendingJumpRef.current;
    if (!target || target.conversationId !== conversationId) return;
    if (loading) {
      jumpSawLoadingRef.current = true;
      return;
    }
    if (!jumpSawLoadingRef.current) return;
    const idx = matchIds.indexOf(target.messageId);
    const loaded = messages.some((m) => m.id === target.messageId);
    if (loaded) {
      if (idx >= 0) setSearchPos(idx);
      else setJumpFocusId(target.messageId);
      pendingJumpRef.current = null;
      onJumpHandled?.();
      return;
    }
    if (hasMore && jumpPagesRef.current < 10) {
      if (!loadingOlder) {
        jumpPagesRef.current += 1;
        void loadOlder();
      }
      return;
    }
    pendingJumpRef.current = null;
    onJumpHandled?.();
  }, [
    jumpTarget,
    conversationId,
    loading,
    loadingOlder,
    hasMore,
    messages,
    matchIds,
    loadOlder,
    onJumpHandled,
  ]);

  // Bring the focused match into view (once per focus change).
  useEffect(() => {
    if (!focusId || scrolledFocusRef.current === focusId) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(
      '[data-msg-id="' + focusId + '"]',
    );
    if (!el) return;
    scrolledFocusRef.current = focusId;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusId, messages, searchOpen]);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  }, []);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchPos(0);
    setJumpFocusId(null);
    scrolledFocusRef.current = null;
  }, []);
  const stepSearch = useCallback(
    (dir: 1 | -1) => {
      if (matchIds.length === 0) return;
      scrolledFocusRef.current = null;
      setSearchPos(stepIndex(matchPos, matchIds.length, dir));
    },
    [matchIds.length, matchPos],
  );

  // Auto-scroll to the bottom only when it makes sense (conversation
  // opened, first load, or a new message while the agent is following
  // the chat). Keeps position for status ticks, identical refreshes and
  // when an older page was just prepended.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prependAnchorRef.current !== null) {
      el.scrollTop = el.scrollHeight - prependAnchorRef.current;
      prependAnchorRef.current = null;
      return;
    }
    const last = messages[messages.length - 1];
    const lastId = last?.id ?? null;
    const prevLastId = lastMsgIdRef.current;
    lastMsgIdRef.current = lastId;
    const convChanged = scrolledConvRef.current !== conversationId;
    scrolledConvRef.current = conversationId;
    if (
      shouldAutoScroll({
        convChanged,
        hadMessages: prevLastId !== null,
        lastChanged: lastId !== prevLastId,
        lastIsOptimistic: !!last && last.id.startsWith("temp-"),
        distanceFromBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
      })
    ) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, conversationId]);

  const handleSend = useCallback(
    async (text: string, replyToId?: string) => {
      if (!conversation) return;

      const tempId = `temp-${Date.now()}`;

      // Optimistic update — shows the message immediately with "sending" status
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "text",
        content_text: text,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "text",
            content_text: text,
            reply_to_message_id: replyToId,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const windowClosed = payload?.code === OUTSIDE_24H_WINDOW_CODE;
          const reason = windowClosed
            ? tMeta("outsideWindow")
            : payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send message:", reason);
          toast.error(windowClosed ? reason : `Failed to send: ${reason}`);
          // Mark the optimistic bubble as failed so the user sees what happened
          onUpdateMessage(
            tempId,
            windowClosed
              ? { status: "failed", error_code: OUTSIDE_24H_META_CODE }
              : { status: "failed" },
          );
          return;
        }

        // Success — the realtime INSERT event will replace the temp bubble
        // with the real DB row. If realtime hasn't arrived yet, at least
        // flip status to 'sent' so the UI stops showing "sending".
        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send message:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Failed to send: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, tMeta]
  );

  const handleSendMedia = useCallback(
    async (payload: SendMediaPayload) => {
      if (!conversation) return;

      // Documents show their filename in our own bubble (and to the
      // recipient as the Meta caption when no caption was typed); other
      // kinds use the caption as-is. Audio carries no caption.
      const contentText =
        payload.kind === "document"
          ? payload.caption || payload.filename || "Document"
          : payload.caption;

      const tempId = `temp-${Date.now()}`;
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: payload.kind,
        content_text: contentText,
        media_url: payload.mediaUrl,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: payload.replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: payload.kind,
            media_url: payload.mediaUrl,
            content_text: contentText,
            filename: payload.filename,
            reply_to_message_id: payload.replyToId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const windowClosed = data?.code === OUTSIDE_24H_WINDOW_CODE;
          const reason = windowClosed
            ? tMeta("outsideWindow")
            : data?.error || `HTTP ${res.status}`;
          console.error("Failed to send media:", reason);
          toast.error(windowClosed ? reason : `Failed to send: ${reason}`);
          onUpdateMessage(
            tempId,
            windowClosed
              ? { status: "failed", error_code: OUTSIDE_24H_META_CODE }
              : { status: "failed" },
          );
          // The upload never reached the recipient — GC the orphaned
          // object rather than leaving it in the public bucket forever.
          void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send media:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Failed to send: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
        void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
      }
    },
    [conversation, onNewMessage, onUpdateMessage, tMeta],
  );

  const handleSendInteractive = useCallback(
    async (payload: InteractiveMessagePayload, replyToId?: string) => {
      if (!conversation) return;

      const tempId = `temp-${Date.now()}`;
      // Optimistic bubble — renders the buttons/list immediately via the
      // interactive_payload, same as the persisted row will.
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "interactive",
        content_text: payload.body,
        interactive_payload: payload,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "interactive",
            interactive_payload: payload,
            reply_to_message_id: replyToId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const windowClosed = data?.code === OUTSIDE_24H_WINDOW_CODE;
          const reason = windowClosed
            ? tMeta("outsideWindow")
            : data?.error || `HTTP ${res.status}`;
          console.error("Failed to send interactive message:", reason);
          toast.error(windowClosed ? reason : `Failed to send: ${reason}`);
          onUpdateMessage(
            tempId,
            windowClosed
              ? { status: "failed", error_code: OUTSIDE_24H_META_CODE }
              : { status: "failed" },
          );
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send interactive message:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Failed to send: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, tMeta],
  );

  const handleStatusChange = useCallback(
    async (status: ConversationStatus) => {
      if (!conversation) return;

      const supabase = createClient();
      await supabase
        .from("conversations")
        .update({ status })
        .eq("id", conversation.id);

      onStatusChange(conversation.id, status);
    },
    [conversation, onStatusChange]
  );

  const handlePinToggle = useCallback(async () => {
    if (!conversation || !onPinChange) return;
    const prev = conversation.pinned_at ?? null;
    const next = prev ? null : new Date().toISOString();
    onPinChange(conversation.id, next);
    const supabase = createClient();
    const { error } = await supabase
      .from("conversations")
      .update({ pinned_at: next })
      .eq("id", conversation.id);
    if (error) {
      console.error("Failed to pin conversation:", error);
      onPinChange(conversation.id, prev);
      toast.error(t("pinError"));
    }
  }, [conversation, onPinChange, t]);

  const handleOpenTemplates = useCallback(() => {
    setTemplateModalOpen(true);
  }, []);

  const handleSendTemplate = useCallback(
    async (
      template: MessageTemplate,
      values: {
        body: string[];
        headerText?: string;
        buttonParams?: Record<number, string>;
      },
    ) => {
      if (!conversation) return;

      const renderedBody = renderTemplateBody(template.body_text, values.body);
      const tempId = `temp-${Date.now()}`;

      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "template",
        content_text: renderedBody,
        template_name: template.name,
        status: "sending",
        created_at: new Date().toISOString(),
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "template",
            template_name: template.name,
            template_language: template.language,
            // Structured params drive the new send-builder path
            // (header media + URL button substitution). Body values
            // are mirrored under both shapes so the route can fall
            // back if the template row isn't found locally.
            template_message_params: {
              body: values.body,
              headerText: values.headerText,
              buttonParams: values.buttonParams,
            },
            template_params: values.body,
            content_text: renderedBody,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send template:", reason);
          toast.error(`Failed to send template: ${reason}`);
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send template:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Failed to send template: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage],
  );

  // Build a quick id → Message map so reply quotes can be rendered without
  // an extra fetch — the thread already holds the full conversation.
  const messagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  // Images + videos in the thread, in order — the set the media viewer
  // pages through with ← / →.
  const mediaGallery = useMemo(() => collectMediaGallery(messages), [messages]);

  // Bucket reactions by their target message_id for O(1) per-bubble lookup.
  const reactionsByMessageId = useMemo(() => {
    const map = new Map<string, MessageReaction[]>();
    for (const r of reactions) {
      const bucket = map.get(r.message_id);
      if (bucket) bucket.push(r);
      else map.set(r.message_id, [r]);
    }
    return map;
  }, [reactions]);

  // Notes/events older than the oldest loaded message stay hidden until the
  // earlier page of messages is loaded, so the thread never "starts" with an
  // orphan annotation. Memoized: the thread re-renders on presence ticks,
  // typing, search, etc.
  const oldestLoadedAt = hasMore ? messages[0]?.created_at : null;
  const timeline = useMemo(
    () => buildTimeline(messages, notes, events, oldestLoadedAt),
    [messages, notes, events, oldestLoadedAt],
  );
  const messageGroups = useMemo(() => groupMessagesByDate(timeline), [timeline]);
  const replyContactLabel = contact?.name || contact?.phone || "Unknown";

  const contactDisplayName = contact?.name || contact?.phone || "Customer";

  // Author label for a quoted message: "You" when we sent the parent,
  // contact name when the customer sent it.
  const authorLabelFor = useCallback(
    (m: Message): string => {
      const isAgentMsg =
        m.sender_type === "agent" || m.sender_type === "bot";
      return isAgentMsg ? "You" : contactDisplayName;
    },
    [contactDisplayName],
  );

  const handleStartReply = useCallback(
    (msg: Message) => {
      setReplyTo({
        id: msg.id,
        authorLabel: authorLabelFor(msg),
        preview: buildReplyPreview(msg, tQuote),
      });
    },
    [authorLabelFor],
  );

  // Single reaction-set primitive. emoji === "" removes; otherwise adds/swaps.
  // The "toggle" semantic (pill click) is computed at the call site where the
  // current reactions for the bubble are already in scope — keeps this
  // function dependency-free w.r.t. the reaction list.
  const postReaction = useCallback(
    async (messageId: string, emoji: string) => {
      if (!user?.id || !conversationId) {
        console.warn("[reactions] missing user or conversation");
        return;
      }
      if (messageId.startsWith("temp-")) {
        toast.error("Wait for the message to finish sending");
        return;
      }

      const convId = conversationId;
      const userId = user.id;
      let snapshot: MessageReaction[] = [];

      // Functional updater — captures the freshest reactions list, never a
      // stale closure. Snapshot stored for rollback on POST failure.
      setReactions((prev) => {
        snapshot = prev;
        const own = prev.find(
          (r) =>
            r.message_id === messageId &&
            r.actor_type === "agent" &&
            r.actor_id === userId,
        );
        if (emoji === "") return own ? prev.filter((r) => r !== own) : prev;
        if (own) return prev.map((r) => (r === own ? { ...own, emoji } : r));
        return [
          ...prev,
          {
            id: `temp-${Date.now()}`,
            message_id: messageId,
            conversation_id: convId,
            actor_type: "agent",
            actor_id: userId,
            emoji,
            created_at: new Date().toISOString(),
          },
        ];
      });

      try {
        const res = await fetch("/api/whatsapp/react", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message_id: messageId, emoji }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Reaction failed: ${reason}`);
        setReactions(snapshot);
      }
    },
    [conversationId, user?.id],
  );

  const handleAssignChange = useCallback(
    async (agentId: string | null) => {
      if (!conversation) return;

      const supabase = createClient();
      const { error } = await supabase
        .from("conversations")
        .update({ assigned_agent_id: agentId })
        .eq("id", conversation.id);

      if (error) {
        console.error("Failed to update assignment:", error);
        toast.error("Failed to update assignment");
        return;
      }

      onAssignChange(conversation.id, agentId);
    },
    [conversation, onAssignChange],
  );

  // Empty state — same WhatsApp-style doodle background as the active
  // thread below, so swapping between empty/selected doesn't change the
  // pattern under the user's eye.
  if (!conversation || !contact) {
    return (
      <div className={cn("flex flex-1 flex-col items-center justify-center", DOODLE_BG_CLASSES)}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
          <MessageSquare className="h-8 w-8 text-muted-foreground" />
        </div>
        <h3 className="mt-4 text-sm font-medium text-muted-foreground">
          {t("selectConversation")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("selectConversationHint")}
        </p>
      </div>
    );
  }

  const displayName = contact.name || contact.phone;
  const currentStatus = STATUS_OPTIONS.find(
    (s) => s.value === conversation.status
  );
  const assignedAgentId = conversation.assigned_agent_id ?? null;
  const currentAssignee = profiles.find((p) => p.user_id === assignedAgentId);
  const assignLabel = assignedAgentId
    ? (currentAssignee?.full_name ?? t("assigned"))
    : t("assign");

  return (
    // `min-w-0` is load-bearing: the page already puts min-w-0 on the
    // thread's flex *wrapper* (issue #165), but this root keeps the
    // default `min-width: auto`, so a single wide message (long unbroken
    // URL/word) expands the whole thread past its flex share and the chat
    // paints on top of the contact sidebar at lg+ — outgoing bubbles get
    // clipped and the hover toolbar overlaps the Tags panel. Letting the
    // root shrink lets the bubbles' break-words / max-w caps apply.
    // Issue #257.
    <div className={cn("flex min-w-0 flex-1 flex-col", DOODLE_BG_CLASSES)}>
      {/* Header — solid card surface sits on top of the doodle so the
          name/avatar/dropdowns stay legible. */}
      <div className="flex items-center justify-between gap-2 border-b border-border bg-card px-3 py-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          {/* Back-to-list button — mobile only. Hidden on lg+ where the
              conversation list is always visible next to the thread. */}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label={t("backToConversations")}
              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
            {displayName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">{displayName}</h2>
            <p className="truncate text-xs text-muted-foreground">{contact.phone}</p>
          </div>
          {/* Session timer badge — hidden on the narrowest phones so
              the name + back arrow keep their room. */}
          <Badge
            variant="outline"
            className={cn(
              "ml-1 hidden gap-1 border-border text-[10px] sm:inline-flex sm:ml-2",
              sessionInfo.expired ? "text-red-400" : "text-primary"
            )}
          >
            <Clock className="h-3 w-3" />
            {sessionInfo.remaining}
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          {/* Contact-panel toggle — desktop only. The contact sidebar
              eats a chunk of horizontal width that crowds the thread on
              smaller laptops; this lets agents reclaim it when they just
              want to read and reply. Hidden on mobile, where the sidebar
              never renders as a permanent panel anyway. Issue #258. */}
          <button
            type="button"
            onClick={() => (searchOpen ? closeSearch() : openSearch())}
            aria-label={t("searchInChat")}
            title={t("searchInChat")}
            aria-pressed={searchOpen}
            className={cn(
              "inline-flex h-9 w-9 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground lg:h-7 lg:w-7",
              searchOpen ? "text-primary" : "text-muted-foreground",
            )}
          >
            <Search className="h-4 w-4" />
          </button>

          {onPinChange && (
            <button
              type="button"
              onClick={() => void handlePinToggle()}
              aria-label={conversation.pinned_at ? t("unpin") : t("pin")}
              title={conversation.pinned_at ? t("unpin") : t("pin")}
              aria-pressed={!!conversation.pinned_at}
              className={cn(
                "inline-flex h-9 w-9 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground lg:h-7 lg:w-7",
                conversation.pinned_at ? "text-primary" : "text-muted-foreground",
              )}
            >
              {conversation.pinned_at ? (
                <PinOff className="h-4 w-4" />
              ) : (
                <Pin className="h-4 w-4" />
              )}
            </button>
          )}

          {onOpenContactDrawer && (
            <button
              type="button"
              onClick={onOpenContactDrawer}
              aria-label={t("showContactPanel")}
              title={t("showContact")}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:hidden"
            >
              <PanelRightOpen className="h-4 w-4" />
            </button>
          )}

          {onToggleContactPanel && (
            <button
              type="button"
              onClick={onToggleContactPanel}
              aria-label={
                contactPanelOpen ? t("hideContactPanel") : t("showContactPanel")
              }
              title={contactPanelOpen ? t("hideContact") : t("showContact")}
              aria-pressed={contactPanelOpen}
              className={cn(
                "hidden h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground lg:inline-flex",
                contactPanelOpen ? "text-primary" : "text-muted-foreground",
              )}
            >
              {contactPanelOpen ? (
                <PanelRightClose className="h-4 w-4" />
              ) : (
                <PanelRightOpen className="h-4 w-4" />
              )}
            </button>
          )}

          {/* Manual refresh — forces a refetch of the messages + the
              conversation list (the parent bumps its resyncToken). Useful
              when realtime missed an event or the agent just wants to be
              sure nothing's stale. Only rendered when the parent wires
              up `onRefresh`. */}
          {onRefresh && (
            <button
              type="button"
              onClick={handleRefreshClick}
              disabled={isRefreshing}
              aria-label={t("refreshConversation")}
              title={t("refresh")}
              className={cn(
                "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60",
              )}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
              />
            </button>
          )}

          {/* Status dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  currentStatus?.color ?? "text-muted-foreground"
                )}>
                {currentStatus ? t(`status${currentStatus.label}`) : t("status")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {STATUS_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => handleStatusChange(opt.value)}
                  className={cn("text-sm", opt.color)}
                >
                  {t(`status${opt.label}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Assign dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                assignedAgentId ? "text-primary" : "text-muted-foreground"
              )}
            >
              <UserPlus className="h-3 w-3" />
              <span className="hidden sm:inline">{assignLabel}</span>
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {profiles.length === 0 ? (
                <DropdownMenuItem disabled className="text-sm text-muted-foreground">
                  {t("noTeammates")}
                </DropdownMenuItem>
              ) : (
                profiles.map((p) => {
                  const isSelected = p.user_id === assignedAgentId;
                  const presence = getPresence(p.user_id);
                  return (
                    <DropdownMenuItem
                      key={p.id}
                      onClick={() => handleAssignChange(p.user_id)}
                      className={cn(
                        "text-sm",
                        isSelected ? "text-primary" : "text-popover-foreground"
                      )}
                    >
                      <PresenceDot
                        status={presence}
                        label={presenceLabel(
                          presence,
                          getRow(p.user_id)?.last_seen_at ?? null,
                          now
                        )}
                        className="mr-2"
                      />
                      <span className="flex-1">
                        {p.full_name}
                        {p.user_id === user?.id ? t("me") : ""}
                      </span>
                      {isSelected && <Check className="ml-2 h-3 w-3" />}
                    </DropdownMenuItem>
                  );
                })
              )}
              {assignedAgentId && (
                <>
                  <DropdownMenuSeparator className="bg-border" />
                  <DropdownMenuItem
                    onClick={() => handleAssignChange(null)}
                    className="text-sm text-muted-foreground"
                  >
                    {t("unassign")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {searchOpen && (
        <div className="flex items-center gap-1.5 border-b border-border bg-background px-3 py-2">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchPos(Number.MAX_SAFE_INTEGER);
              setJumpFocusId(null);
              scrolledFocusRef.current = null;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                stepSearch(e.shiftKey ? 1 : -1);
              } else if (e.key === "Escape") {
                closeSearch();
              }
            }}
            placeholder={t("searchInChatPlaceholder")}
            className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            autoFocus
          />
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {matchIds.length > 0
              ? `${matchPos + 1}/${matchIds.length}`
              : searchQuery.trim().length >= CHAT_SEARCH_MIN_CHARS
                ? t("searchNoResults")
                : ""}
          </span>
          <button
            type="button"
            onClick={() => stepSearch(-1)}
            disabled={matchIds.length === 0}
            aria-label={t("searchPrev")}
            title={t("searchPrev")}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => stepSearch(1)}
            disabled={matchIds.length === 0}
            aria-label={t("searchNext")}
            title={t("searchNext")}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={closeSearch}
            aria-label={t("searchClose")}
            title={t("searchClose")}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {searchOpen && hasMore && searchQuery.trim().length >= CHAT_SEARCH_MIN_CHARS && (
        <div className="border-b border-border bg-muted/30 px-3 py-1 text-[11px] text-muted-foreground">
          {t("searchLoadedOnly")}
        </div>
      )}

      {/* Messages Area */}
      <div
        ref={scrollRef}
        onScroll={handleMessagesScroll}
        className="flex-1 overflow-y-auto px-4 py-4"
      >
        {/* Spinner only on a true first load: a refresh/resync keeps the
            messages already on screen instead of blanking them. */}
        {loading && messages.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : timeline.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12">
            <p className="text-sm text-muted-foreground">{t("noMessagesYet")}</p>
            <p className="text-xs text-muted-foreground">
              {t("sendTemplateHint")}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {hasMore && (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => void loadOlder()}
                  disabled={loadingOlder}
                  className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground hover:bg-muted/80 disabled:opacity-60"
                >
                  {loadingOlder ? t("loadingOlder") : t("loadOlder")}
                </button>
              </div>
            )}
            {messageGroups.map((group) => (
              <div key={group.date}>
                {/* Date separator */}
                <div className="mb-4 flex items-center justify-center">
                  <span className="rounded-full bg-muted px-3 py-1 text-[10px] font-medium text-muted-foreground">
                    {formatDateSeparator(group.date, t, dateLocale)}
                  </span>
                </div>
                {/* Messages */}
                <div className="space-y-2">
                  {group.messages.map((item) => {
                    if (item.kind === "note") {
                      return (
                        <ThreadNote
                          key={`note-${item.id}`}
                          note={item.note}
                          profiles={profiles}
                          dateLocale={dateLocale}
                        />
                      );
                    }
                    if (item.kind === "event") {
                      return (
                        <ThreadEvent
                          key={`event-${item.id}`}
                          event={item.event}
                          profiles={profiles}
                          dateLocale={dateLocale}
                        />
                      );
                    }
                    const msg = item.message;
                    return (
                      <MessageRow
                        key={msg.id}
                        message={msg}
                        replyParent={
                          msg.reply_to_message_id
                            ? (messagesById.get(msg.reply_to_message_id) ?? null)
                            : null
                        }
                        contactLabel={replyContactLabel}
                        reactions={reactionsByMessageId.get(msg.id)}
                        currentUserId={user?.id}
                        isFocus={searchOpen && focusId === msg.id}
                        isMatch={searchOpen && matchSet.has(msg.id)}
                        onReply={handleStartReply}
                        onReact={postReaction}
                        onOpenMedia={handleMediaChange}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* AI auto-reply banner — take over an active bot, or resume it
          after a handoff. Renders nothing unless the account has
          auto-reply configured. */}
      <AiThreadBanner
        conversationId={conversation.id}
        disabled={conversation.ai_autoreply_disabled ?? false}
        handoffSummary={conversation.ai_handoff_summary}
        pausedUntil={conversation.ai_paused_until}
        assignedAgentId={assignedAgentId}
        currentUserId={user?.id}
        onChange={(patch) => {
          if ("assigned_agent_id" in patch) {
            onAssignChange(conversation.id, patch.assigned_agent_id ?? null);
          }
        }}
      />

      {/* Composer */}
      <MessageComposer
        key={conversation.id}
        conversationId={conversation.id}
        sessionExpired={sessionInfo.expired}
        onSend={handleSend}
        onSendMedia={handleSendMedia}
        onSendInteractive={handleSendInteractive}
        onOpenTemplates={handleOpenTemplates}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
      />

      <TemplatePicker
        open={templateModalOpen}
        onOpenChange={setTemplateModalOpen}
        onSelect={handleSendTemplate}
      />

      {/* Full-size viewer for the thread's images/videos. Renders nothing
          until a bubble opens it. */}
      <MediaLightbox
        items={mediaGallery}
        activeId={mediaMessageId}
        onActiveIdChange={handleMediaChange}
        contactLabel={contactDisplayName}
      />
    </div>
  );
}
