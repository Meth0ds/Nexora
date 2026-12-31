import { describe, expect, it } from "vitest";
import { comparisonDocument, comparisonRanges } from "./comparison-model";
import { preview } from "./preview";
import { monthRange } from "./money";
import type { Query } from "./types";

const current = monthRange("2026-12");
const period = (from: string, to: string): Query => ({
  from,
  to,
  text: "",
  boxes: [],
  kind: "",
  category: "",
  min_cents: "",
  max_cents: "",
  include_voided: false,
  show_empty: false,
});

describe("periodos iniciales de la comparación", () => {
  it("al filtrar por caja compara entradas y salidas sin un neto que parezca su saldo", () => {
    const query = { ...period(current.from, current.to), boxes: ["2"] };
    const base = {
      query,
      totals: preview(query).totals,
      boxes: [],
      categories: { "": "150", Pan: "-20" },
    };
    const labels = comparisonDocument([base, base], "Prueba").rows.map(
      ({ label }) => label,
    );
    expect(labels).toContain("Entradas de la consulta");
    expect(labels).toContain("Salidas de la consulta");
    expect(labels).toContain("Saldo real al cierre");
    expect(labels.join()).not.toContain("neto");
    expect(labels.join()).not.toContain("Neto");
  });
  it("distingue la categoría llamada Sin categoría de los movimientos sin clasificar", () => {
    const query = period(current.from, current.to);
    const base = { query, totals: preview(query).totals, boxes: [] };
    const comparison = comparisonDocument(
      [
        { ...base, categories: { "": "150" } },
        { ...base, categories: { "Sin categoría": "230" } },
      ],
      "Prueba",
    );
    const empty = comparison.rows.find(
      ({ filter }) => filter?.without_category,
    );
    const named = comparison.rows.find(
      ({ filter }) => filter?.category === "Sin categoría",
    );
    expect(empty).toMatchObject({ first: "150", second: "0" });
    expect(named).toMatchObject({ first: "0", second: "230" });
    expect(empty!.label).not.toBe(named!.label);
  });
  it("parte de la apertura del libro cuando la consulta solo tiene fecha final", () => {
    expect(
      comparisonRanges(period("", "2024-02-29"), "2024-02-01", current),
    ).toEqual([
      ["2024-01-01", "2024-01-31"],
      ["2024-02-01", "2024-02-29"],
    ]);
  });

  it("conserva un límite explícito que queda fuera del mes actual", () => {
    expect(
      comparisonRanges(period("2027-01-02", ""), undefined, current)[1],
    ).toEqual(["2027-01-02", "2027-01-02"]);
    expect(
      comparisonRanges(period("", "2024-02-29"), "2026-12-01", current)[1],
    ).toEqual(["2024-02-29", "2024-02-29"]);
  });
});

it("identifica una comparación corregida sin enviar importes proyectados al libro", () => {
  const query = { ...period(current.from, current.to), corrected: true };
  const base = {
    query,
    totals: preview(query).totals,
    boxes: [],
    categories: { Luz: "-8000" },
  };
  const report = comparisonDocument([base, base], "Tienda");
  expect(report.perspective).toContain("Vista corregida");
  expect(
    report.rows.filter((item) => item.filter).map((item) => item.label),
  ).toEqual(["Saldo real al cierre"]);
  expect(report.rows.find((item) => item.label.includes("Luz"))?.first).toBe(
    "-8000",
  );
});
