import { describe, expect, it } from "vitest";
import { selectionTotals } from "./selection-totals";
import type { Kind } from "./types";

const movement = (
  kind: Kind,
  cents: string,
  date = "2026-12-10",
  voided = false,
) => ({ kind, cents, date, voided });

describe("totales de la selección", () => {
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
      selectionTotals(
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
    ]);
    expect(selectionTotals(new Set(["income", "expense"]), entries)?.net).toBe(
      0n,
    );
    expect(
      selectionTotals(new Set(["income", "expense", "decrease"]), entries)?.net,
    ).toBe(-1n);
    for (const ids of [[], ["income", "missing"]]) {
      expect(selectionTotals(new Set(ids), entries)).toBeNull();
    }
  });

  it("suma un solo movimiento y movimientos de días distintos", () => {
    const entries = new Map([
      ["income", movement("other_income", "100")],
      ["tomorrow", movement("expense", "30", "2026-12-11")],
    ]);
    expect(selectionTotals(new Set(["income"]), entries)).toEqual({
      income: 100n,
      outgoing: 0n,
      net: 100n,
    });
    expect(selectionTotals(new Set(["income", "tomorrow"]), entries)).toEqual({
      income: 100n,
      outgoing: 30n,
      net: 70n,
    });
  });
});
