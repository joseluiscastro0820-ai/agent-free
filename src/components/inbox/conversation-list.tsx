"use client";

import { memo, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  isWaitingForReply,
  isWindowExpiringSoon,
  type ConversationActivity,
} from "@/lib/inbox/activity";
import {
  CONVERSATION_SELECT,
  matchesContactFilters,
  normalizeConversations,
} from "@/lib/inbox/conversations";
import { cn } from "@/lib/utils";
import type { Conversation, ConversationStatus, Tag } from "@/types";
import { Search, ChevronDown, X, Pin } from "lucide-react";
import { isPinned, sortPinnedFirst } from "@/lib/inbox/pinned";
import { useMessageSearch } from "@/hooks/use-message-search";
import { isTypingTarget, neighborId, resolveShortcut } from "@/lib/inbox/shortcuts";
import { MessageSearchResults } from "./message-search-results";
import { formatDistanceToNow } from "date-fns";
import { useTranslations } from "next-intl";
import { previewLabel } from "@/lib/inbox/preview-label";
import { useDateFnsLocale } from "@/i18n/date-locale";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  /** Open a chat from a message-search hit and land on that message. */
  onSelectMessage?: (
    conversation: Conversation,
    messageId: string,
    query: string,
  ) => void;
  conversations: Conversation[];
  /**
   * `complete` is false for the quick first page and true once the full
   * list (same query as before) has loaded.
   */
  onConversationsLoaded: (loaded: Conversation[], complete: boolean) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
}

const STATUS_COLORS: Record<ConversationStatus, string> = {
  open: "bg-primary",
  pending: "bg-amber-500",
  closed: "bg-muted-foreground",
};



type InboxFilter = ConversationStatus | "all" | "unread" | "waiting" | "expiring";

// Rows fetched for the quick first paint before the full list arrives.
const FIRST_PAGE_SIZE = 50;

export function ConversationList({
  activeConversationId,
  onSelect,
  onSelectMessage,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  const tPreview = useTranslations("Inbox.preview");
  const dateLocale = useDateFnsLocale();
  
  const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = useMemo(() => [
    { label: t("filterAll"), value: "all" },
    { label: t("filterUnread"), value: "unread" },
    { label: t("filterWaiting"), value: "waiting" },
    { label: t("filterExpiring"), value: "expiring" },
    { label: t("filterOpen"), value: "open" },
    { label: t("filterPending"), value: "pending" },
    { label: t("filterClosed"), value: "closed" },
  ], [t]);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [loading, setLoading] = useState(true);
  // True while the full list is still loading after the first page painted.
  const [loadingRest, setLoadingRest] = useState(false);
  // Re-renders the rows once a minute so the relative "time ago" stays fresh
  // now that rows are memoized.
  const [minuteTick, setMinuteTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setMinuteTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
  // Customer-waiting / 24 h-window data for the "Esperando" and "Por
  // vencer" filters (RPC get_conversation_activity, migration 058).
  const [activity, setActivity] = useState<Record<string, ConversationActivity>>({});
  const [activityNow, setActivityNow] = useState(0);
  // Contact-based filters (issue #272). Tags use OR logic (a conversation
  // matches if its contact carries any selected tag), consistent with
  // Broadcast audience filtering. Company is an exact match on the field.
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  // Two-phase load: a small first page paints fast, then the full list
  // (same query as before) replaces it. Filters/search/deep-link all work
  // on the complete list, exactly as before. A resync (resyncToken > 0)
  // skips the partial page so the list never shrinks under the user.
  const isFirstLoadRef = useRef(true);
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    let fullDone = false;
    const firstLoad = isFirstLoadRef.current;
    isFirstLoadRef.current = false;

    const base = () =>
      supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .order("last_message_at", { ascending: false })
        .order("id", { ascending: false });

    // Supabase errors have non-enumerable properties - log fields explicitly
    const logError = (error: { message: string; details: string; hint: string; code: string }) =>
      console.error("Failed to fetch conversations:", {
        message: error.message,
        details: error.details,
        hint: error.hint,
        code: error.code,
      });

    if (firstLoad) {
      setLoadingRest(true);
      (async () => {
        const { data, error } = await base().limit(FIRST_PAGE_SIZE);
        if (cancelled || fullDone) return;
        if (error) {
          logError(error);
          return;
        }
        onConversationsLoadedRef.current(normalizeConversations(data ?? []), false);
        setLoading(false);
      })();
    }

    (async () => {
      const { data, error } = await base();
      if (cancelled) return;
      fullDone = true;
      setLoadingRest(false);
      if (error) {
        logError(error);
        setLoading(false);
        return;
      }
      onConversationsLoadedRef.current(normalizeConversations(data ?? []), true);
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus.
  }, [resyncToken]);

  // Re-read the activity whenever the list changes (a new message moves
  // the newest last_message_at), debounced so a burst is one request.
  const activityKey = useMemo(() => {
    let newest = "";
    for (const c of conversations) {
      const at = c.last_message_at ?? "";
      if (at > newest) newest = at;
    }
    return `${conversations.length}:${newest}`;
  }, [conversations]);
  useEffect(() => {
    if (conversations.length === 0) return;
    const supabase = createClient();
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { data, error } = await supabase.rpc("get_conversation_activity");
      if (cancelled) return;
      if (error) {
        console.error("Failed to fetch conversation activity:", error.message);
        return;
      }
      const next: Record<string, ConversationActivity> = {};
      for (const row of (data ?? []) as (ConversationActivity & { conversation_id: string })[]) {
        next[row.conversation_id] = {
          last_inbound_at: row.last_inbound_at,
          last_team_out_at: row.last_team_out_at,
        };
      }
      setActivity(next);
      setActivityNow(Date.now());
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // conversations is read only via activityKey on purpose
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activityKey, resyncToken]);

  // Tag definitions for the filter picker — loaded once so labels/colours
  // stay stable regardless of which conversations happen to be loaded.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("tags").select("*").order("name");
      if (!cancelled && data) setTags(data as Tag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Company options are derived from the loaded conversations — there's no
  // separate companies table, and only companies with a live conversation
  // are worth offering as an inbox filter.
  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const filtered = useMemo(() => {
    let result = conversations;

    if (filter === "unread") {
      result = result.filter((c) => c.unread_count > 0);
    } else if (filter === "waiting") {
      result = result.filter((c) => isWaitingForReply(activity[c.id]));
    } else if (filter === "expiring") {
      result = result.filter((c) => isWindowExpiringSoon(activity[c.id], activityNow));
    } else if (filter !== "all") {
      result = result.filter((c) => c.status === filter);
    }

    // Contact-based filters (tags via OR logic, exact company match).
    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        })
      );
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const lastMsg = previewLabel(c.last_message_text, (k) => tPreview(k)).toLowerCase();
        return name.includes(q) || phone.includes(q) || lastMsg.includes(q);
      });
    }

    return sortPinnedFirst(result);
  }, [conversations, filter, search, selectedTagIds, selectedCompany, activity, activityNow, tPreview]);

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
  }, []);

  const hasContactFilters = selectedTagIds.length > 0 || selectedCompany !== null;
  const filtersActive = filter !== "all" || search.trim() !== "" || hasContactFilters;

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  const handleSelectHit = useCallback(
    (conv: Conversation, messageId: string) => {
      if (onSelectMessage) onSelectMessage(conv, messageId, search.trim());
      else onSelect(conv);
    },
    [onSelect, onSelectMessage, search],
  );

  // Desktop shortcuts: "/" focuses the search, Alt+Up/Down moves through the
  // visible list. Skipped for typing targets and browser combos (see
  // lib/inbox/shortcuts.ts).
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const filteredRef = useRef(filtered);
  const activeIdRef = useRef(activeConversationId);
  useEffect(() => {
    filteredRef.current = filtered;
    activeIdRef.current = activeConversationId;
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const action = resolveShortcut(e, isTypingTarget(e.target as HTMLElement | null));
      if (!action) return;
      if (action === "focus-search") {
        const input = searchWrapRef.current?.querySelector("input");
        if (!input) return;
        e.preventDefault();
        input.focus();
        input.select();
        return;
      }
      const list = filteredRef.current;
      const id = neighborId(
        list.map((c) => c.id),
        activeIdRef.current,
        action,
      );
      const conv = id ? list.find((c) => c.id === id) : undefined;
      if (!conv) return;
      e.preventDefault();
      if (conv.id !== activeIdRef.current) onSelect(conv);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onSelect]);

  const activeFilter = FILTER_OPTIONS.find((o) => o.value === filter);

  // Search inside message bodies (the box above also filters by name,
  // phone and last message). Hits whose chat isn't loaded are dropped.
  const { hits: messageHits } = useMessageSearch(search);
  const hitRows = useMemo(() => {
    const byId = new Map(conversations.map((c) => [c.id, c]));
    return messageHits
      .map((hit) => ({ hit, conversation: byId.get(hit.conversation_id) }))
      .filter(
        (r): r is { hit: typeof r.hit; conversation: Conversation } =>
          r.conversation !== undefined,
      );
  }, [messageHits, conversations]);

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80 lg:border-r-0">
      {/* Search + Filter */}
      <div className="space-y-2 border-b border-border p-3">
        <div className="relative" ref={searchWrapRef}>
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={handleSearchChange}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSearch("");
                e.currentTarget.blur();
              }
            }}
            placeholder={t("searchPlaceholder")}
            className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center justify-center h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted">
                {activeFilter?.label ?? t("filterAll")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="border-border bg-popover"
            >
              {FILTER_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setFilter(opt.value)}
                  className={cn(
                    "text-sm",
                    filter === opt.value
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedTagIds.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("tags")}
                {selectedTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {tags.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={t.id}
                    checked={selectedTagIds.includes(t.id)}
                    onCheckedChange={() => toggleTag(t.id)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: t.color }}
                      />
                      <span className="truncate">{t.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedCompany
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span className="truncate">{selectedCompany ?? t("company")}</span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    "text-sm",
                    selectedCompany === null
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {t("allCompanies")}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      "text-sm",
                      selectedCompany === co
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {hasContactFilters && (
          <div className="flex flex-wrap items-center gap-1">
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  onClick={() => toggleTag(id)}
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag?.color ?? "var(--muted-foreground)" }}
                  />
                  <span className="max-w-24 truncate">{tag?.name ?? t("tags")}</span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                onClick={() => setSelectedCompany(null)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={clearContactFilters}
              className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {t("clearAll")}
            </button>
          </div>
        )}
      </div>

      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          loadingRest && filtersActive ? (
            <div className="flex items-center justify-center py-12">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : hitRows.length > 0 ? null : (
            <div className="px-4 py-12 text-center">
              <p className="text-sm text-muted-foreground">{t("noConversations")}</p>
            </div>
          )
        ) : (
          <>
          {loadingRest && filtersActive && (
            <p className="px-4 pt-2 text-[11px] text-muted-foreground">{t("loadingMore")}</p>
          )}
          <div className="flex flex-col gap-2 p-2">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={handleSelect}
                tick={minuteTick}
              />
            ))}
          </div>
          </>
        )}
        {!loading && (
          <MessageSearchResults
            rows={hitRows}
            query={search.trim()}
            title={t("messageResults")}
            dateLocale={dateLocale}
            onSelect={handleSelectHit}
          />
        )}
      </ScrollArea>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  /** Bumped every minute only to refresh the relative time. */
  tick: number;
}

const ConversationItem = memo(function ConversationItem({
  conversation,
  isActive,
  onSelect,
  tick,
}: ConversationItemProps) {
  const t = useTranslations("Inbox.conversationList");
  const contact = conversation.contact;
  const displayName = contact?.name || contact?.phone || t("unknown");
  const initials = displayName.charAt(0).toUpperCase();
  const dateLocale = useDateFnsLocale();
  const tPreview = useTranslations("Inbox.preview");

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const timeAgo = useMemo(
    () =>
      conversation.last_message_at
        ? formatDistanceToNow(new Date(conversation.last_message_at), {
            addSuffix: false,
            locale: dateLocale,
          })
        : "",
    // tick intentionally busts the memo every minute
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversation.last_message_at, dateLocale, tick],
  );

  return (
    <button
      onClick={handleClick}
      className={cn(
        // Each conversation reads as its own card — rounded, bordered,
        // spaced from its neighbors (the gap-2/p-2 on the list wrapper
        // above) — rather than a flat row only set off by hover state.
        "flex w-full items-start gap-3 rounded-xl border border-border/60 bg-muted/20 px-3 py-3 text-left shadow-sm transition-colors hover:border-border hover:bg-muted/50",
        isActive && "border-primary/50 bg-primary/5 hover:bg-primary/10"
      )}
    >
      {/* Avatar */}
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
        {contact?.avatar_url ? (
          <img
            src={contact.avatar_url}
            alt={displayName}
            className="h-10 w-10 rounded-full object-cover"
          />
        ) : (
          initials
        )}
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {displayName}
          </span>
          <span className="flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
            {isPinned(conversation) && (
              <Pin className="h-3 w-3 text-primary" aria-label={t("pinned")} />
            )}
            {timeAgo}
          </span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {previewLabel(conversation.last_message_text, (k) => tPreview(k)) || t("noMessagesYet")}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {conversation.unread_count > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {conversation.unread_count}
              </span>
            )}
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                STATUS_COLORS[conversation.status]
              )}
              title={conversation.status}
            />
          </div>
        </div>
      </div>
    </button>
  );
});
