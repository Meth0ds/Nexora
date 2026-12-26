import { describe, expect, it } from "vitest";
import { sameDaySelectionTotals } from "./selection-totals";
import type { Kind } from "./types";

const movement = (
  kind: Kind,
  cents: string,
  date = "2026-12-10",
  voided = false,
) => ({ kind, cents, date, voided });

describe("totales de la selección de una jornada", () => {
  it("suma entradas y ajustes positivos, resta salidas y ajustes negativos y omite anulados", () => {
    const entries = new Map([
      ["income", movement("collection", "12001")],
      ["expense", movement("expense", "3501")],
      ["increase", movement("adjustment_positive", "12")],
      ["decrease", movement("adjustment_negative", "4")],
      ["voided", movement("other_outgoing", "9000", undefined, true)],
      ["unselected", movement("other_income", "1000")],
    ]);
    expect(
      sameDaySelectionTotals(
        new Set(["income", "expense", "increase", "decrease", "voided"]),
        entries,
      ),
    ).toEqual({ income: 12013n, outgoing: 3505n, net: 8508n });
  });

  it("muestra cero, admite un neto negativo y evita cifras parciales", () => {
    const entries = new Map([
      ["income", movement("other_income", "100")],
      ["expense", movement("expense", "100")],
      ["decrease", movement("other_outgoing", "1")],
      ["tomorrow", movement("other_income", "500", "2026-12-11")],
    ]);
    expect(
      sameDaySelectionTotals(new Set(["income", "expense"]), entries)?.net,
    ).toBe(0n);
    expect(
      sameDaySelectionTotals(
        new Set(["income", "expense", "decrease"]),
        entries,
      )?.net,
    ).toBe(-1n);
    for (const ids of [
      ["income"],
      ["income", "missing"],
      ["income", "tomorrow"],
    ]) {
      expect(sameDaySelectionTotals(new Set(ids), entries)).toBeNull();
    }
  });
});
