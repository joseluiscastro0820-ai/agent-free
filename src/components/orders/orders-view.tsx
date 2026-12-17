"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { useTranslations } from "next-intl";
import { AlertTriangle, Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { useDateFnsLocale } from "@/i18n/date-locale";
import { formatCurrency } from "@/lib/currency";
import { findOrdersPipeline } from "@/lib/deals/orders-pipeline";
import { moveDealToStage } from "@/lib/deals/move-stage";
import { filterOrders, type OrderStatusFilter } from "@/lib/deals/orders-list";
import { DealForm } from "@/components/pipelines/deal-form";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Deal, DealStatus, PipelineStage } from "@/types";

const ORDERS_LIMIT = 500;

const STATUS_STYLE: Record<DealStatus, string> = {
  open: "bg-sky-500/15 text-sky-400",
  won: "bg-emerald-500/15 text-emerald-400",
  lost: "bg-red-500/15 text-red-400",
};

const FILTERS: OrderStatusFilter[] = ["all", "open", "won", "lost"];

/**
 * Lista simple de pedidos (deals del pipeline "Pedidos"). Sin arrastrar: la
 * etapa se cambia con un desplegable que reutiliza `moveDealToStage` (la misma
 * logica del antiguo kanban, incluido el aviso de condiciones por WhatsApp).
 * El estado pagado/cancelado (`deals.status`) solo se cambia desde el
 * formulario del pedido (DealForm) o desde Acciones, nunca desde la IA.
 */
export function OrdersView() {
  const t = useTranslations("Orders");
  const dateLocale = useDateFnsLocale();
  const canEdit = useCan("send-messages");
  const { accountId, profileLoading } = useAuth();

  const [pipelineId, setPipelineId] = useState<string | null>(null);
  const [stages, setStages] = useState<PipelineStage[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<OrderStatusFilter>("all");
  const [busyId, setBusyId] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingDeal, setEditingDeal] = useState<Deal | null>(null);

  const load = useCallback(async () => {
    try {
      const supabase = createClient();
      const { data: pipelines, error: plError } = await supabase
        .from("pipelines")
        .select(
          "id, pipeline_stages(id, pipeline_id, name, position, color, send_dispatch_terms, created_at)",
        );
      if (plError) throw new Error(plError.message);

      const ref = findOrdersPipeline(pipelines ?? []);
      if (!ref) {
        setPipelineId(null);
        setStages([]);
        setDeals([]);
        setError(null);
        return;
      }

      const rawStages =
        (pipelines ?? []).find((p) => p.id === ref.pipelineId)?.pipeline_stages ?? [];
      const sortedStages = [...(rawStages as PipelineStage[])].sort(
        (a, b) => a.position - b.position,
      );

      const { data: dealRows, error: dealsError } = await supabase
        .from("deals")
        .select("*, contact:contacts(*), assignee:profiles!deals_assigned_to_fkey(*)")
        .eq("pipeline_id", ref.pipelineId)
        .order("created_at", { ascending: false })
        .limit(ORDERS_LIMIT);
      if (dealsError) throw new Error(dealsError.message);

      setPipelineId(ref.pipelineId);
      setStages(sortedStages);
      setDeals((dealRows ?? []) as Deal[]);
      setError(null);
    } catch (err) {
      console.error("[orders] load failed:", err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (profileLoading || !accountId) return;
    void load();
  }, [profileLoading, accountId, load]);

  const handleStageChange = useCallback(
    async (deal: Deal, newStageId: string) => {
      if (!newStageId || newStageId === deal.stage_id) return;
      const previousStageId = deal.stage_id;
      setBusyId(deal.id);
      // Optimistic update; reverted if the write fails.
      setDeals((prev) =>
        prev.map((d) => (d.id === deal.id ? { ...d, stage_id: newStageId } : d)),
      );
      const res = await moveDealToStage(createClient(), deal.id, newStageId);
      setBusyId(null);
      if (!res.ok) {
        setDeals((prev) =>
          prev.map((d) => (d.id === deal.id ? { ...d, stage_id: previousStageId } : d)),
        );
        toast.error(t("stageChangeFailed"));
        return;
      }
      toast.success(t("stageChanged"));
    },
    [t],
  );

  const visibleDeals = useMemo(() => filterOrders(deals, filter), [deals, filter]);

  if (profileLoading || (accountId && loading && !error)) {
    return (
      <div role="status" aria-label={t("loading")} className="space-y-3">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("loading")}
        </div>
        <div className="h-64 animate-pulse rounded-xl bg-muted/50" />
      </div>
    );
  }

  if (!accountId) {
    return (
      <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
        {t("noAccount")}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">{t("title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as OrderStatusFilter)}
            aria-label={t("filterLabel")}
            className="h-9 rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary"
          >
            {FILTERS.map((f) => (
              <option key={f} value={f}>
                {t(`filters.${f}`)}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setLoading(true);
              void load();
            }}
            className="border-border bg-card text-foreground hover:bg-muted"
          >
            <RefreshCw className="mr-1 h-3.5 w-3.5" />
            {t("refresh")}
          </Button>
          {pipelineId && (
            <Button
              size="sm"
              disabled={!canEdit}
              onClick={() => {
                setEditingDeal(null);
                setFormOpen(true);
              }}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <Plus className="mr-1 h-4 w-4" />
              {t("newOrder")}
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm"
        >
          <div className="flex items-start gap-2 text-red-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">{t("errorTitle")}</p>
              <p className="text-xs opacity-80">{error}</p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setLoading(true);
              void load();
            }}
            className="border-red-500/40 bg-transparent text-red-200 hover:bg-red-500/10"
          >
            {t("retry")}
          </Button>
        </div>
      )}

      {!error && !pipelineId ? (
        <div className="rounded-xl border border-dashed border-border px-6 py-14 text-center">
          <p className="text-sm font-medium text-foreground">{t("noPipelineTitle")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("noPipelineBody")}</p>
        </div>
      ) : pipelineId && visibleDeals.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-6 py-14 text-center">
          <p className="text-sm font-medium text-foreground">{t("emptyTitle")}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {deals.length === 0 ? t("emptyBody") : t("emptyFiltered")}
          </p>
        </div>
      ) : pipelineId ? (
        <div className="overflow-x-auto rounded-xl border border-border bg-card/60">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <thead className="border-b border-border text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-3 py-2.5 font-medium">{t("columns.code")}</th>
                <th className="px-3 py-2.5 font-medium">{t("columns.customer")}</th>
                <th className="px-3 py-2.5 font-medium">{t("columns.total")}</th>
                <th className="px-3 py-2.5 font-medium">{t("columns.stage")}</th>
                <th className="px-3 py-2.5 font-medium">{t("columns.status")}</th>
                <th className="px-3 py-2.5 font-medium">{t("columns.date")}</th>
                <th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {visibleDeals.map((deal) => {
                const status: DealStatus = deal.status ?? "open";
                const customer =
                  deal.contact?.name?.trim() || deal.contact?.phone || t("noContact");
                const code = deal.order_code || t("noCode");
                return (
                  <tr key={deal.id} className="hover:bg-muted/40">
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-foreground">
                      {code}
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="max-w-56 truncate text-foreground">{customer}</p>
                      <p className="max-w-56 truncate text-xs text-muted-foreground">
                        {deal.title}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-foreground">
                      {formatCurrency(deal.value ?? 0, deal.currency)}
                      {deal.delivery_fee ? (
                        <p className="text-xs text-muted-foreground">
                          {t("deliveryFee", {
                            amount: formatCurrency(deal.delivery_fee, deal.currency),
                          })}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5">
                      <select
                        value={deal.stage_id}
                        disabled={!canEdit || busyId === deal.id}
                        onChange={(e) => void handleStageChange(deal, e.target.value)}
                        aria-label={t("stageSelectLabel", { code })}
                        className="h-9 w-44 rounded-lg border border-border bg-muted px-2 text-sm text-foreground outline-none focus:border-primary disabled:opacity-60"
                      >
                        {stages.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs font-medium",
                          STATUS_STYLE[status],
                        )}
                      >
                        {t(`statuses.${status}`)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-muted-foreground">
                      {format(new Date(deal.created_at), "PP", { locale: dateLocale })}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setEditingDeal(deal);
                          setFormOpen(true);
                        }}
                        className="text-primary hover:bg-primary/10"
                      >
                        {t("open")}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {deals.length >= ORDERS_LIMIT && (
        <p className="text-xs text-muted-foreground">{t("limitNote", { count: ORDERS_LIMIT })}</p>
      )}

      {pipelineId && (
        <DealForm
          open={formOpen}
          onOpenChange={setFormOpen}
          deal={editingDeal}
          pipelineId={pipelineId}
          stages={stages}
          defaultStageId={stages[0]?.id}
          onSaved={() => void load()}
        />
      )}
    </div>
  );
}
