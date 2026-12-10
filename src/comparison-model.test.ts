import { describe, expect, it } from "vitest";
import { comparisonRanges } from "./comparison-model";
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
