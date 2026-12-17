import type { DealStatus } from "@/types";

/** Filtro por estado de la lista de /orders: open = en curso, won = pagado, lost = cancelado. */
export type OrderStatusFilter = "all" | DealStatus;

/** Filtra pedidos por `deals.status` (un pedido sin status cuenta como "open"). */
export function filterOrders<T extends { status?: DealStatus | null }>(
  deals: readonly T[],
  filter: OrderStatusFilter,
): T[] {
  if (filter === "all") return [...deals];
  return deals.filter((d) => (d.status ?? "open") === filter);
}
