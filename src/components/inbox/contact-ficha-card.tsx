"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ClipboardList, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { buildFichaEntries, type FichaEntry } from "@/lib/inbox/ficha";

interface ContactFichaCardProps {
  contactId: string;
  /**
   * Any value that changes when something new happened in the conversation
   * (the sidebar passes the conversation's `last_message_at`). A change
   * re-reads the ficha silently, so a field the AI just saved shows up
   * without reloading. `contact_custom_values` is not in the realtime
   * publication, so this is the refresh signal.
   */
  refreshKey?: string | null;
  /** Show the link to the full contact view (only people who can edit). */
  canEdit: boolean;
}

type Status = "loading" | "ready" | "error";

/**
 * "Ficha" of the contact in the inbox panel: the values of the account's
 * custom fields that have data, read-only. Uses the user's own Supabase
 * client, so RLS decides what is visible. Mount it with `key={contactId}` so
 * switching contact starts from the loading state.
 */
export function ContactFichaCard({ contactId, refreshKey, canEdit }: ContactFichaCardProps) {
  const t = useTranslations("Inbox.sidebar");
  const [entries, setEntries] = useState<FichaEntry[]>([]);
  const [status, setStatus] = useState<Status>("loading");
  // A slow read must never overwrite a newer one (or one after unmount).
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const supabase = createClient();
    try {
      const [fieldsRes, valuesRes] = await Promise.all([
        supabase.from("custom_fields").select("id, field_name").order("field_name"),
        supabase
          .from("contact_custom_values")
          .select("custom_field_id, value")
          .eq("contact_id", contactId),
      ]);
      if (mine !== seq.current) return;
      if (fieldsRes.error || valuesRes.error) {
        console.error("[ficha] load failed:", fieldsRes.error?.message ?? valuesRes.error?.message);
        // Keep what is on screen on a background refresh failure.
        setStatus((s) => (s === "ready" ? s : "error"));
        return;
      }
      setEntries(buildFichaEntries(fieldsRes.data ?? [], valuesRes.data ?? []));
      setStatus("ready");
    } catch (err) {
      if (mine !== seq.current) return;
      console.error("[ficha] load failed:", err);
      setStatus((s) => (s === "ready" ? s : "error"));
    }
  }, [contactId]);

  useEffect(() => {
    // setState only runs after the awaited reads, never synchronously here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const current = seq;
    return () => {
      current.current++; // discard reads still in flight
    };
  }, [load, refreshKey]);

  // Coming back to the tab is another cheap moment to pick up a change
  // made elsewhere (e.g. editing the field from the contact view).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  return (
    <div>
      <div className="flex items-center justify-between gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <span className="flex items-center gap-2">
          <ClipboardList className="h-3 w-3" />
          {t("fichaTitle")}
        </span>
        {canEdit && (
          <Link
            href={`/contacts?contact=${encodeURIComponent(contactId)}`}
            className="text-[10px] font-medium normal-case tracking-normal text-primary underline"
          >
            {t("fichaEdit")}
          </Link>
        )}
      </div>

      <div className="mt-2">
        {status === "loading" && (
          <p className="flex items-center gap-2 px-1 text-xs text-muted-foreground" role="status">
            <Loader2 className="h-3 w-3 animate-spin" />
            {t("fichaLoading")}
          </p>
        )}

        {status === "error" && (
          <div className="px-1 text-xs text-muted-foreground" role="alert">
            <p>{t("fichaLoadFailed")}</p>
            <button
              type="button"
              onClick={() => {
                setStatus("loading");
                void load();
              }}
              className="mt-1 text-primary underline"
            >
              {t("fichaRetry")}
            </button>
          </div>
        )}

        {status === "ready" && entries.length === 0 && (
          <p className="px-1 text-xs text-muted-foreground">{t("fichaEmpty")}</p>
        )}

        {status === "ready" && entries.length > 0 && (
          <dl className="space-y-2">
            {entries.map((entry) => (
              <div key={entry.id} className="rounded-lg bg-muted px-3 py-2">
                <dt className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  {entry.label}
                </dt>
                <dd className="mt-0.5 whitespace-pre-wrap break-words text-xs text-foreground">
                  {entry.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}
