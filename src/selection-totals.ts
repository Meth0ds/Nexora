import { sign } from "./domain";
import type { Entry } from "./types";

export type SelectedMovement = Pick<Entry, "kind" | "cents" | "voided">;

export interface SelectionTotals {
  income: bigint;
  outgoing: bigint;
  net: bigint;
}

export function selectionTotals(
  ids: ReadonlySet<string>,
  entries: ReadonlyMap<string, SelectedMovement>,
): SelectionTotals | null {
  if (!ids.size) return null;
  let income = 0n;
  let outgoing = 0n;
  for (const id of ids) {
    const entry = entries.get(id);
    // Part of the selection would pass for all of it.
    if (!entry) return null;
    if (entry.voided) continue;
    if (sign(entry.kind) > 0) income += BigInt(entry.cents);
    else outgoing += BigInt(entry.cents);
  }
  return { income, outgoing, net: income - outgoing };
}
