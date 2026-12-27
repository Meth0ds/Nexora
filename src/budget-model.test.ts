import { describe, expect, it } from "vitest";
import {
  budgetRows,
  budgetTotals,
  budgetUsage,
  keepBudgetEdits,
} from "./budget-model";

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

describe("límites sin guardar al cambiar las categorías", () => {
  const rows = (limits: Record<string, string>) =>
    budgetRows(
      {
        revision: 1,
        items: Object.entries(limits).map(([category, cents]) => ({
          category,
          cents,
        })),
        spent: {},
      },
      [],
    );
  const edit = (values: ReturnType<typeof rows>, category: string) =>
    values.map((row) =>
      row.category === category ? { ...row, input: "150" } : row,
    );

  it("sigue a una categoría renombrada", () => {
    const before = edit(rows({ Compras: "1000", Luz: "2000" }), "Compras");
    const result = keepBudgetEdits(
      rows({ Suministros: "1000", Luz: "2000" }),
      before,
      (name) => (name === "Compras" ? "Suministros" : name),
    );
    expect(result.dropped).toBe(false);
    expect(result.rows.map(({ category, input }) => [category, input])).toEqual(
      [
        ["Luz", "20,00"],
        ["Suministros", "150"],
      ],
    );
  });
  it("no aplica a una fusión un límite escrito para una de sus partes", () => {
    const before = edit(rows({ Compras: "1000", Luz: "2000" }), "Compras");
    const result = keepBudgetEdits(rows({ Luz: "3000" }), before, () => "Luz");
    expect(result.dropped).toBe(true);
    expect(result.rows[0].input).toBe("30,00");
  });
  it("avisa si la categoría editada ya no aparece", () => {
    const before = edit(rows({ Compras: "1000" }), "Compras");
    expect(keepBudgetEdits(rows({}), before, (name) => name)).toEqual({
      rows: [],
      dropped: true,
    });
  });
});
