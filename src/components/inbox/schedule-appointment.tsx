"use client";

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { useTranslations } from "next-intl";
import { CalendarPlus, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useDateFnsLocale } from "@/i18n/date-locale";
import { isFutureIso, localInputToIso } from "@/lib/board/appointment-input";
import type { ConversationAppointment } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface ScheduleAppointmentProps {
  conversationId: string;
  /** Solo agentes+ pueden agendar o cancelar (mismo rol que exige /api/appointments). */
  canEdit: boolean;
}

/**
 * Seccion "Agenda" del panel de la conversacion: lista las citas futuras y
 * permite agendar (POST /api/appointments) o cancelar una (PATCH). Al guardar,
 * la vista `conversation_board` mueve sola la conversacion a "Agendada".
 */
export function ScheduleAppointment({ conversationId, canEdit }: ScheduleAppointmentProps) {
  const t = useTranslations("Inbox.sidebar");
  const dateLocale = useDateFnsLocale();

  const [appointments, setAppointments] = useState<ConversationAppointment[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [startsAt, setStartsAt] = useState("");
  const [title, setTitle] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await createClient()
      .from("conversation_appointments")
      .select("*")
      .eq("conversation_id", conversationId)
      .eq("status", "scheduled")
      .gte("starts_at", new Date().toISOString())
      .order("starts_at", { ascending: true });
    if (error) {
      console.error("[schedule] load failed:", error.message);
      setLoadFailed(true);
      return;
    }
    setLoadFailed(false);
    setAppointments((data ?? []) as ConversationAppointment[]);
  }, [conversationId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Tiempo real: una cita creada o cancelada por la IA (o por otro agente)
  // aparece sola. `conversation_appointments` esta en la publicacion
  // supabase_realtime (migracion 067); el RLS limita los eventos a la cuenta.
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      // Sufijo unico: el panel puede estar montado dos veces (cajon movil y
      // panel de escritorio) y un canal con el mismo nombre no admite
      // callbacks nuevos una vez suscrito.
      .channel(`appointments:${conversationId}:${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "conversation_appointments",
          filter: `conversation_id=eq.${conversationId}`,
        },
        () => void load(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId, load]);

  function openDialog() {
    setStartsAt("");
    setTitle("");
    setFormError(null);
    setOpen(true);
  }

  async function handleSave() {
    const iso = localInputToIso(startsAt);
    if (!iso || !isFutureIso(iso)) {
      setFormError(t("schedulePastError"));
      return;
    }
    setFormError(null);
    setSaving(true);
    try {
      const res = await fetch("/api/appointments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversation_id: conversationId,
          starts_at: iso,
          ...(title.trim() ? { title: title.trim() } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(t("scheduleFailed"));
        return;
      }
      toast.success(t("scheduleCreated"));
      if (body?.warning === "calendar_event_failed") {
        toast.warning(t("scheduleCalendarWarning"));
      }
      setOpen(false);
      void load();
    } catch {
      setFormError(t("scheduleFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function handleCancel(id: string) {
    setCancellingId(id);
    try {
      const res = await fetch("/api/appointments", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status: "cancelled" }),
      });
      if (!res.ok) {
        toast.error(t("scheduleCancelFailed"));
        return;
      }
      toast.success(t("scheduleCancelled"));
      setAppointments((prev) => prev.filter((a) => a.id !== id));
    } catch {
      toast.error(t("scheduleCancelFailed"));
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <div>
      <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <CalendarPlus className="h-3 w-3" />
        {t("scheduleTitle")}
      </div>

      <div className="mt-2 space-y-2">
        {loadFailed ? (
          <p role="alert" className="px-1 text-xs text-red-400">
            {t("scheduleLoadFailed")}
          </p>
        ) : appointments.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">{t("scheduleEmpty")}</p>
        ) : (
          appointments.map((a) => (
            <div
              key={a.id}
              className="flex items-start justify-between gap-2 rounded-lg bg-muted px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {a.title || t("scheduleDefaultTitle")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {format(new Date(a.starts_at), "PPp", { locale: dateLocale })}
                </p>
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => void handleCancel(a.id)}
                  disabled={cancellingId === a.id}
                  aria-label={t("scheduleCancelAppt")}
                  title={t("scheduleCancelAppt")}
                  className="shrink-0 rounded p-1 text-muted-foreground hover:bg-background hover:text-red-400 disabled:opacity-50"
                >
                  {cancellingId === a.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <X className="h-3.5 w-3.5" />
                  )}
                </button>
              )}
            </div>
          ))
        )}
      </div>

      {canEdit && (
        <Button
          variant="outline"
          size="sm"
          onClick={openDialog}
          className="mt-2 w-full border-border bg-transparent text-xs text-muted-foreground hover:bg-muted"
        >
          <CalendarPlus className="h-3 w-3" />
          {t("scheduleButton")}
        </Button>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm bg-popover border-border">
          <DialogHeader>
            <DialogTitle className="text-popover-foreground">
              {t("scheduleDialogTitle")}
            </DialogTitle>
            <DialogDescription>{t("scheduleDialogDesc")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="grid gap-2">
              <Label htmlFor="appointment-starts-at" className="text-muted-foreground">
                {t("scheduleDateLabel")}
              </Label>
              <Input
                id="appointment-starts-at"
                type="datetime-local"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                className="bg-muted border-border text-foreground"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="appointment-title" className="text-muted-foreground">
                {t("scheduleTitleLabel")}
              </Label>
              <Input
                id="appointment-title"
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("scheduleTitlePlaceholder")}
                className="bg-muted border-border text-foreground"
              />
            </div>
            {formError && (
              <p role="alert" className="text-xs text-red-400">
                {formError}
              </p>
            )}
          </div>
          <DialogFooter className="bg-popover/50 border-border">
            <Button
              variant="outline"
              onClick={() => setOpen(false)}
              className="border-border text-muted-foreground hover:bg-muted"
            >
              {t("scheduleDismiss")}
            </Button>
            <Button
              onClick={() => void handleSave()}
              disabled={saving || !startsAt}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {saving ? t("scheduleSaving") : t("scheduleSave")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
