"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format, formatDistanceToNow } from "date-fns";
import { useTranslations } from "next-intl";
import { AlertTriangle, CalendarClock, Loader2, RefreshCw } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useBoard } from "@/hooks/use-board";
import { useDateFnsLocale } from "@/i18n/date-locale";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { BoardState } from "@/types";
import { fetchBoardContacts, type BoardContact } from "@/lib/board/queries";
import { fetchBoardPreviews } from "@/lib/board/details";
import {
  groupBoardCards,
  missingDetailIds,
  visibleBoardStates,
  type BoardCard,
} from "@/lib/board/cards";
import { previewLabel } from "@/lib/inbox/preview-label";

// Full static class strings per column (Tailwind must see them literally).
const COLUMN_STYLE: Record<BoardState, { dot: string; badge: string }> = {
  needs_human: { dot: "bg-red-500", badge: "bg-red-500/15 text-red-400" },
  waiting: { dot: "bg-amber-500", badge: "bg-amber-500/15 text-amber-400" },
  scheduled: { dot: "bg-sky-500", badge: "bg-sky-500/15 text-sky-400" },
  answered: { dot: "bg-emerald-500", badge: "bg-emerald-500/15 text-emerald-400" },
  closed: { dot: "bg-slate-500", badge: "bg-slate-500/15 text-slate-400" },
};

/**
 * Tablero automatico de conversaciones. Las tarjetas NO se arrastran: la vista
 * SQL `conversation_board` decide en que columna cae cada conversacion y
 * `useBoard` la vuelve a leer en tiempo real. Clic en una tarjeta abre la
 * conversacion en la bandeja (/inbox?c=<id>).
 */
export function BoardView() {
  const t = useTranslations("Board");
  const tPreview = useTranslations("Inbox.preview");
  const dateLocale = useDateFnsLocale();
  const { accountId, profileLoading } = useAuth();

  const [includeClosed, setIncludeClosed] = useState(false);
  const board = useBoard(accountId, { includeClosed });

  const [contacts, setContacts] = useState<Map<string, BoardContact>>(() => new Map());
  const [previews, setPreviews] = useState<Map<string, string>>(() => new Map());
  const [detailsError, setDetailsError] = useState(false);

  const states = useMemo(() => visibleBoardStates(includeClosed), [includeClosed]);

  // Nombres de contacto y vista previa del ultimo mensaje (la vista SQL no los trae).
  useEffect(() => {
    const missing = missingDetailIds(board.rows, states, contacts, previews);
    if (missing.contactIds.length === 0 && missing.previews.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        const [contactMap, previewMap] = await Promise.all([
          fetchBoardContacts(supabase, missing.contactIds),
          fetchBoardPreviews(
            supabase,
            missing.previews.map((p) => p.conversationId),
          ),
        ]);
        if (cancelled) return;
        setContacts((prev) => {
          const next = new Map(prev);
          for (const id of missing.contactIds) {
            // Un contacto que no se pudo leer queda como "sin nombre" y no se reintenta en bucle.
            next.set(id, contactMap.get(id) ?? { name: null, phone: null });
          }
          return next;
        });
        setPreviews((prev) => {
          const next = new Map(prev);
          for (const p of missing.previews) next.set(p.key, previewMap.get(p.conversationId) ?? "");
          return next;
        });
        setDetailsError(false);
      } catch (err) {
        console.error("[board] could not load card details:", err);
        if (!cancelled) setDetailsError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [board.rows, states, contacts, previews]);

  const columns = useMemo(
    () => groupBoardCards(board.rows, contacts, previews),
    [board.rows, contacts, previews],
  );

  if (profileLoading) {
    return <BoardSkeleton />;
  }

  if (!accountId) {
    return (
      <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
        {t("noAccount")}
      </div>
    );
  }

  const initialLoading = board.loading && !board.error;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">{t("title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
            <Switch
              checked={includeClosed}
              onCheckedChange={(value) => setIncludeClosed(!!value)}
              aria-label={t("showClosed")}
            />
            {t("showClosed")}
          </label>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void board.refresh()}
            className="border-border bg-card text-foreground hover:bg-muted"
          >
            <RefreshCw className="mr-1 h-3.5 w-3.5" />
            {t("refresh")}
          </Button>
        </div>
      </div>

      {board.error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm"
        >
          <div className="flex items-start gap-2 text-red-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">{t("errorTitle")}</p>
              <p className="text-xs opacity-80">{board.error}</p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void board.refresh()}
            className="border-red-500/40 bg-transparent text-red-200 hover:bg-red-500/10"
          >
            {t("retry")}
          </Button>
        </div>
      )}

      {detailsError && (
        <p role="status" className="text-xs text-amber-400">
          {t("detailsError")}
        </p>
      )}

      {initialLoading ? (
        <BoardSkeleton />
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2">
          {states.map((state) => (
            <BoardColumn
              key={state}
              state={state}
              cards={columns[state]}
              total={board.counts[state]}
              truncated={board.truncated[state]}
              renderPreview={(raw) =>
                previewLabel(raw, (k) => tPreview(k)) || t("noMessages")
              }
              formatAgo={(iso) =>
                formatDistanceToNow(new Date(iso), { addSuffix: true, locale: dateLocale })
              }
              formatDate={(iso) => format(new Date(iso), "PPp", { locale: dateLocale })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function BoardSkeleton() {
  const t = useTranslations("Board");
  return (
    <div role="status" aria-label={t("loading")} className="space-y-3">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("loading")}
      </div>
      <div className="flex gap-3">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-72 w-72 shrink-0 animate-pulse rounded-xl bg-muted/50" />
        ))}
      </div>
    </div>
  );
}

interface BoardColumnProps {
  state: BoardState;
  cards: BoardCard[];
  total: number;
  truncated: boolean;
  renderPreview: (raw: string | null) => string;
  formatAgo: (iso: string) => string;
  formatDate: (iso: string) => string;
}

function BoardColumn({
  state,
  cards,
  total,
  truncated,
  renderPreview,
  formatAgo,
  formatDate,
}: BoardColumnProps) {
  const t = useTranslations("Board");
  const style = COLUMN_STYLE[state];

  return (
    <section
      aria-label={t(`columns.${state}`)}
      className="flex w-72 shrink-0 flex-col rounded-xl border border-border bg-card/60 lg:min-w-64 lg:flex-1"
    >
      <header className="border-b border-border px-3 py-2.5">
        <div className="flex items-center gap-2">
          <span className={cn("h-2.5 w-2.5 rounded-full", style.dot)} />
          <h2 className="flex-1 text-sm font-semibold text-foreground">
            {t(`columns.${state}`)}
          </h2>
          <span
            className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", style.badge)}
            aria-label={t("columnCount", { count: total })}
          >
            {total}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{t(`hints.${state}`)}</p>
      </header>

      <div className="flex max-h-[70vh] flex-1 flex-col gap-2 overflow-y-auto p-2">
        {cards.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            {t("emptyColumn")}
          </p>
        ) : (
          cards.map((card) => (
            <Link
              key={card.conversationId}
              href={`/inbox?c=${encodeURIComponent(card.conversationId)}`}
              className="block rounded-lg border border-border bg-background px-3 py-2.5 transition-colors hover:border-primary/50 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 truncate text-sm font-medium text-foreground">
                  {card.name ?? t("unknownContact")}
                </p>
                {card.unreadCount > 0 && (
                  <span
                    aria-label={t("unread", { count: card.unreadCount })}
                    className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
                  >
                    {card.unreadCount > 99 ? "99+" : card.unreadCount}
                  </span>
                )}
              </div>
              <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">
                {renderPreview(card.preview)}
              </p>
              {card.handoffSummary && (
                <div className="mt-2 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-red-300">
                    {t("handoffLabel")}
                  </p>
                  <p className="line-clamp-4 break-words text-xs text-red-100/90">
                    {card.handoffSummary}
                  </p>
                </div>
              )}
              <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>
                  {card.lastMessageAt ? formatAgo(card.lastMessageAt) : t("noMessages")}
                </span>
                {card.nextAppointmentAt && (
                  <span className="flex items-center gap-1 text-sky-400">
                    <CalendarClock className="h-3 w-3" />
                    {formatDate(card.nextAppointmentAt)}
                  </span>
                )}
              </div>
            </Link>
          ))
        )}
        {truncated && (
          <p className="px-2 py-2 text-center text-xs text-muted-foreground">
            {t("showingOf", { shown: cards.length, total })}
          </p>
        )}
      </div>
    </section>
  );
}
