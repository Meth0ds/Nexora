import { inputMoney, parseMoney } from "./money";

export interface MonthlyBudget {
  revision: number;
  items: { category: string; cents: string }[];
  original_spent?: Record<string, string>;
  spent: Record<string, string>;
}

export interface BudgetRow {
  category: string;
  input: string;
  saved: string;
  original: bigint;
  spent: bigint;
}

export function budgetRows(
  month: MonthlyBudget,
  available: string[],
): BudgetRow[] {
  const limits = new Map(
    month.items.map((item) => [item.category, inputMoney(item.cents)]),
  );
  const amounts = month.original_spent ?? month.spent;
  const names = new Set([
    ...Object.keys(amounts),
    ...limits.keys(),
    ...Object.keys(month.spent),
    ...available,
  ]);
  return [...names]
    .sort((a, b) => a.localeCompare(b, "es"))
    .map((category) => {
      const saved = limits.get(category) ?? "";
      const spent = Object.hasOwn(month.spent, category)
        ? BigInt(month.spent[category])
        : 0n;
      const original = Object.hasOwn(amounts, category)
        ? BigInt(amounts[category])
        : 0n;
      return { category, input: saved, saved, spent, original };
    });
}

export function budgetTotals(row: BudgetRow) {
  try {
    const limit = row.input.trim() ? BigInt(parseMoney(row.input, true)) : null;
    return {
      limit,
      remaining: limit === null ? null : limit - row.spent,
      invalid: false,
    };
  } catch {
    return { limit: null, remaining: null, invalid: true };
  }
}
