import { sign } from "./domain";
import type { Entry } from "./types";

type SelectedMovement = Pick<Entry, "date" | "kind" | "cents" | "voided">;

export interface SelectionTotals {
  income: bigint;
  outgoing: bigint;
  net: bigint;
}

export function sameDaySelectionTotals(
  ids: ReadonlySet<string>,
  entries: ReadonlyMap<string, SelectedMovement>,
): SelectionTotals | null {
  if (ids.size < 2) return null;
  let date: string | undefined;
  let income = 0n;
  let outgoing = 0n;
  for (const id of ids) {
    const entry = entries.get(id);
    if (!entry || (date !== undefined && date !== entry.date)) return null;
    date = entry.date;
    if (entry.voided) continue;
    if (sign(entry.kind) > 0) income += BigInt(entry.cents);
    else outgoing += BigInt(entry.cents);
  }
  return { income, outgoing, net: income - outgoing };
}
