import { describe, expect, it } from "vitest";
import { budgetRows, budgetTotals, budgetUsage } from "./budget-model";

describe("uso de límites mensuales", () => {
  it("distingue un límite de cero de la ausencia de límite", () => {
    expect(budgetUsage(50n, null)).toBeNull();
    expect(budgetUsage(0n, 0n)).toBe(0);
    expect(budgetUsage(1n, 0n)).toBe(100);
  });
  it("limita la barra sin perder precisión en el exceso", () => {
    const [row] = budgetRows(
      {
        revision: 1,
        items: [{ category: "Papel", cents: "6200" }],
        spent: { Papel: "6201" },
      },
      [],
    );
    expect(budgetTotals(row)).toEqual({
      remaining: -1n,
      limit: 6200n,
      invalid: false,
      usage: 100,
    });
    expect(budgetTotals({ ...row, input: "1,222" })).toMatchObject({
      usage: null,
      invalid: true,
    });
    expect(budgetUsage(8999999999999n, 9000000000000n)).toBe(99.99);
    expect(budgetUsage(-1n, 1n)).toBe(0);
  });
});
