import { describe, expect, it } from "vitest";
import { filterOrders } from "./orders-list";
import { findOrdersPipeline } from "./orders-pipeline";

describe("filterOrders", () => {
  const deals = [
    { id: "1", status: "open" as const },
    { id: "2", status: "won" as const },
    { id: "3", status: "lost" as const },
    { id: "4" },
  ];

  it("all devuelve todos", () => {
    expect(filterOrders(deals, "all").map((d) => d.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("filtra por estado y trata el status vacio como open", () => {
    expect(filterOrders(deals, "open").map((d) => d.id)).toEqual(["1", "4"]);
    expect(filterOrders(deals, "won").map((d) => d.id)).toEqual(["2"]);
    expect(filterOrders(deals, "lost").map((d) => d.id)).toEqual(["3"]);
  });
});

describe("findOrdersPipeline", () => {
  it("elige el pipeline con la etapa 'Nuevo pedido' (sin importar mayusculas/espacios)", () => {
    const res = findOrdersPipeline([
      { id: "p1", pipeline_stages: [{ id: "s1", name: "Nuevo lead" }] },
      { id: "p2", pipeline_stages: [{ id: "s2", name: "  nuevo PEDIDO " }, { id: "s3", name: "Entregado" }] },
    ]);
    expect(res).toEqual({ pipelineId: "p2", newOrderStageId: "s2" });
  });

  it("devuelve null si no hay ninguno", () => {
    expect(findOrdersPipeline([])).toBeNull();
    expect(findOrdersPipeline([{ id: "p1" }])).toBeNull();
  });
});
