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

/**
 * Carry unsaved limits over to rows read after the categories changed. A limit
 * typed for one category cannot stand for the whole group it was merged into.
 */
export function keepBudgetEdits(
  rows: BudgetRow[],
  previous: BudgetRow[],
  currentName: (category: string) => string,
) {
  const sources = new Map<string, BudgetRow[]>();
  for (const row of previous) {
    const name = currentName(row.category);
    sources.set(name, [...(sources.get(name) ?? []), row]);
  }
  const edits = new Map<string, string>();
  let dropped = false;
  const names = new Set(rows.map((row) => row.category));
  for (const [category, group] of sources) {
    if (!group.some((row) => row.input !== row.saved)) continue;
    if (group.length === 1 && names.has(category))
      edits.set(category, group[0].input);
    else dropped = true;
  }
  return {
    rows: rows.map((row) => ({
      ...row,
      input: edits.get(row.category) ?? row.input,
    })),
    dropped,
  };
}

export function budgetTotals(row: BudgetRow) {
  try {
    const limit = row.input.trim() ? BigInt(parseMoney(row.input, true)) : null;
    return {
      limit,
      usage: budgetUsage(row.spent, limit),
      remaining: limit === null ? null : limit - row.spent,
      invalid: false,
    };
  } catch {
    return { limit: null, remaining: null, usage: null, invalid: true };
  }
}

// Keep the bar within its domain. The row shows the exact excess in euros.
export function budgetUsage(
  spent: bigint,
  limit: bigint | null,
): number | null {
  if (limit === null) return null;
  if (spent <= 0n) return 0;
  if (spent >= limit) return 100;
  return Number((spent * 10000n) / limit) / 100;
}
