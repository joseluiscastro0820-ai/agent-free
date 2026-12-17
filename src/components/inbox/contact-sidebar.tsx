"use client";

import { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { cn } from "@/lib/utils";
import { formatCurrency } from "@/lib/currency";
import type { Contact, Deal, DealItem, ContactNote, Tag } from "@/types";
import {
  Phone,
  Mail,
  MapPin,
  Copy,
  Check,
  User,
  Tag as TagIcon,
  DollarSign,
  StickyNote,
  Undo2,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { format } from "date-fns";
import { useTranslations } from "next-intl";
import { Megaphone } from "lucide-react";
import { safeHttpsUrl } from "@/lib/whatsapp/ad-referral";
import type { AdReferral } from "@/lib/whatsapp/ad-referral";
import { useDateFnsLocale } from "@/i18n/date-locale";
import { toast } from "sonner";
import { ScheduleAppointment } from "@/components/inbox/schedule-appointment";
import { ContactFichaCard } from "@/components/inbox/contact-ficha-card";
import { ContactNoteInput } from "@/components/inbox/contact-note-input";

interface ContactSidebarProps {
  contact: Contact | null;
  /** Cambia cuando hay actividad nueva en la conversacion (p. ej. `last_message_at`); recarga la Ficha. */
  refreshKey?: string | null;
  /** Needed to send the "¿qué deseas devolver?" interactive list and for the Agenda (citas) section. */
  conversationId?: string | null;
  /** Click-to-WhatsApp: anuncio/post de origen de la conversacion (migracion 064). */
  adReferral?: AdReferral | null;
  /** Extra classes, e.g. `w-full border-l-0` when shown inside the mobile drawer. */
  className?: string;
}

export function ContactSidebar({ contact, refreshKey, conversationId, adReferral, className }: ContactSidebarProps) {
  const tSidebar = useTranslations("Inbox.sidebar");
  const tThread = useTranslations("Inbox.messageThread");
  const dateLocale = useDateFnsLocale();
  const canSend = useCan("send-messages");

  const { accountId } = useAuth();
  const [copied, setCopied] = useState(false);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [notes, setNotes] = useState<ContactNote[]>([]);
  const [tags, setTags] = useState<(Tag & { contact_tag_id: string })[]>([]);
  const [requestingReturn, setRequestingReturn] = useState(false);

  const fetchContactData = useCallback(async () => {
    if (!contact) return;

    const supabase = createClient();

    // Fetch deals, notes, and tags in parallel
    const [dealsRes, notesRes, tagsRes] = await Promise.all([
      supabase
        .from("deals")
        .select("*, stage:pipeline_stages(*)")
        .eq("contact_id", contact.id)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_notes")
        .select("*")
        .eq("contact_id", contact.id)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_tags")
        .select("id, tag_id, tags(*)")
        .eq("contact_id", contact.id),
    ]);

    if (dealsRes.data) setDeals(dealsRes.data);
    if (notesRes.data) setNotes(notesRes.data);
    if (tagsRes.data) {
      const mapped = tagsRes.data
        .filter((ct: Record<string, unknown>) => ct.tags)
        .map((ct: Record<string, unknown>) => ({
          ...(ct.tags as Tag),
          contact_tag_id: ct.id as string,
        }));
      setTags(mapped);
    }
  }, [contact]);

  // Load on contact change. setContactData/setTags run inside async
  // Supabase callbacks, not synchronously in the effect body.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchContactData();
  }, [fetchContactData]);

  const handleCopyPhone = useCallback(async () => {
    if (!contact?.phone) return;
    await navigator.clipboard.writeText(contact.phone);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    // Dep is the whole `contact` object (not `contact?.phone`) so the
    // React Compiler's inference agrees with the manual dep list —
    // fixes the `preserve-manual-memoization` lint error.
  }, [contact]);

  // Guarda la nota (tabla contact_notes). Devuelve true si se guardo, para
  // que ContactNoteInput borre el borrador solo en ese caso.
  const handleAddNote = useCallback(async (text: string): Promise<boolean> => {
    if (!contact || !text.trim()) return false;
    if (!accountId) return false;

    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;

    const { data, error } = await supabase
      .from("contact_notes")
      .insert({
        contact_id: contact.id,
        account_id: accountId,
        user_id: user?.id,
        note_text: text.trim(),
      })
      .select()
      .single();

    if (error || !data) {
      toast.error(tSidebar("noteSaveFailed"));
      return false;
    }
    setNotes((prev) => [data, ...prev]);
    return true;
  }, [contact, accountId, tSidebar]);

  const handleRequestReturn = useCallback(async () => {
    if (!contact || !conversationId) return;
    // Most recent won deal — `deals` is already ordered newest first.
    const wonDeal = deals.find((d) => d.status === "won");
    if (!wonDeal) {
      toast.error(tSidebar("returnNoWonDeal"));
      return;
    }
    setRequestingReturn(true);
    const supabase = createClient();
    const { data: dealItems } = await supabase
      .from("deal_items")
      .select("*")
      .eq("deal_id", wonDeal.id)
      .order("created_at");
    // Meta caps a list at 10 rows total across all sections.
    const rows = ((dealItems ?? []) as DealItem[]).slice(0, 10);
    if (rows.length === 0) {
      toast.error(tSidebar("returnNoItems"));
      setRequestingReturn(false);
      return;
    }

    const truncate = (s: string, max: number) =>
      s.length > max ? `${s.slice(0, max - 1)}…` : s;

    try {
      const res = await fetch("/api/whatsapp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversation_id: conversationId,
          message_type: "interactive",
          // The customer tapping a row is what actually creates the
          // pending return request — see the webhook's "return_item:"
          // handling. This message only offers the choice.
          interactive_payload: {
            kind: "list",
            body: tSidebar("returnListBody"),
            button_label: tSidebar("returnListButton"),
            sections: [
              {
                rows: rows.map((item) => ({
                  id: `return_item:${item.id}`,
                  title: truncate(item.product_name, 24),
                  description: truncate(
                    `${item.quantity} x ${formatCurrency(item.unit_price, item.currency)}`,
                    72,
                  ),
                })),
              },
            ],
          },
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data?.error || tSidebar("returnSendFailed"));
      } else {
        toast.success(tSidebar("returnSent"));
      }
    } catch {
      toast.error(tSidebar("returnSendFailed"));
    } finally {
      setRequestingReturn(false);
    }
  }, [contact, conversationId, deals, tSidebar]);

  if (!contact) {
    return (
      <div className={cn("flex h-full w-70 items-center justify-center border-l border-border bg-card", className)}>
        <p className="text-sm text-muted-foreground">{tThread("selectConversation")}</p>
      </div>
    );
  }

  const displayName = contact.name || contact.phone;
  const initials = displayName.charAt(0).toUpperCase();
  const adThumb = safeHttpsUrl(adReferral?.thumbnail_url ?? adReferral?.image_url ?? null);
  const adLink = safeHttpsUrl(adReferral?.source_url ?? null);

  return (
    <div className={cn("flex h-full w-70 flex-col border-l border-border bg-card", className)}>
      <ScrollArea className="flex-1">
        <div className="p-4">
          {/* Contact Info */}
          <div className="flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted text-lg font-semibold text-foreground">
              {contact.avatar_url ? (
                <img
                  src={contact.avatar_url}
                  alt={displayName}
                  className="h-16 w-16 rounded-full object-cover"
                />
              ) : (
                initials
              )}
            </div>
            <h3 className="mt-3 text-sm font-semibold text-foreground">
              {displayName}
            </h3>
            {contact.company && (
              <p className="text-xs text-muted-foreground">{contact.company}</p>
            )}
          </div>

          {/* Phone */}
          <div className="mt-4 space-y-2">
            <button
              onClick={handleCopyPhone}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted"
            >
              <Phone className="h-4 w-4 text-muted-foreground" />
              <span className="flex-1 text-left">{contact.phone}</span>
              {copied ? (
                <Check className="h-3 w-3 text-primary" />
              ) : (
                <Copy className="h-3 w-3 text-muted-foreground" />
              )}
            </button>

            {contact.email && (
              <div className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground">
                <Mail className="h-4 w-4 text-muted-foreground" />
                <span className="truncate">{contact.email}</span>
              </div>
            )}

            {contact.address && (
              <div className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="whitespace-pre-wrap">{contact.address}</span>
              </div>
            )}
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Ad origin (Click-to-WhatsApp) */}
          {adReferral && (
            <>
              <div>
                <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  <Megaphone className="h-3 w-3" />
                  {tSidebar("adOrigin")}
                </div>
                <div className="mt-2 flex gap-2 rounded-md border border-border p-2">
                  {adThumb && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={adThumb}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="h-12 w-12 shrink-0 rounded object-cover"
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                    />
                  )}
                  <div className="min-w-0 text-xs">
                    <p className="break-words font-medium text-foreground">
                      {adReferral.headline ??
                        tSidebar(adReferral.source_type === "post" ? "adOriginPost" : "adOriginAd")}
                    </p>
                    {adReferral.body && (
                      <p className="line-clamp-3 break-words text-muted-foreground">
                        {adReferral.body}
                      </p>
                    )}
                    {adLink && (
                      <a
                        href={adLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary underline"
                      >
                        {tSidebar("adOriginOpen")}
                      </a>
                    )}
                  </div>
                </div>
              </div>

              {/* Divider */}
              <div className="my-4 border-t border-border" />
            </>
          )}

          {/* Tags */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <TagIcon className="h-3 w-3" />
              {tSidebar("tags")}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {tags.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noTags")}</p>
              ) : (
                tags.map((tag) => (
                  <span
                    key={tag.contact_tag_id}
                    className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: `${tag.color}20`,
                      color: tag.color,
                    }}
                  >
                    {tag.name}
                  </span>
                ))
              )}
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Ficha: campos personalizados con valor (solo lectura) */}
          <ContactFichaCard
            key={contact.id}
            contactId={contact.id}
            refreshKey={refreshKey}
            canEdit={canSend}
          />

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Agenda: citas de la conversacion (la pasan a "Agendada" en el tablero) */}
          {conversationId && (
            <>
              <ScheduleAppointment conversationId={conversationId} canEdit={canSend} />
              <div className="my-4 border-t border-border" />
            </>
          )}

          {/* Active Deals */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <DollarSign className="h-3 w-3" />
              {tSidebar("deals")}
            </div>
            <div className="mt-2 space-y-2">
              {deals.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noDeals")}</p>
              ) : (
                deals.map((deal) => (
                  <div
                    key={deal.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="text-sm font-medium text-foreground">
                      {deal.title}
                    </p>
                    <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        {deal.currency ?? "$"}
                        {deal.value.toLocaleString()}
                      </span>
                      {deal.stage && (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px]"
                          style={{
                            backgroundColor: `${deal.stage.color}20`,
                            color: deal.stage.color,
                          }}
                        >
                          {deal.stage.name}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
            {canSend && deals.some((d) => d.status === "won") && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleRequestReturn}
                disabled={requestingReturn}
                className="mt-2 w-full border-border bg-transparent text-xs text-muted-foreground hover:bg-muted"
              >
                {requestingReturn ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Undo2 className="h-3 w-3" />
                )}
                {tSidebar("requestReturn")}
              </Button>
            )}
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Notes */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <StickyNote className="h-3 w-3" />
              {tSidebar("notes")}
            </div>
            <div className="mt-2">
              <ContactNoteInput
                key={contact.id}
                contactId={contact.id}
                onAdd={handleAddNote}
              />

              <div className="mt-2 space-y-2">
                {notes.map((note) => (
                  <div
                    key={note.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                      {note.note_text}
                    </p>
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      {format(new Date(note.created_at), "MMM d, yyyy HH:mm", {
                        locale: dateLocale,
                      })}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}
