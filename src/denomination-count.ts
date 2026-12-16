import { MAX_AMOUNT_CENTS } from "./money";
import type { CashDenomination } from "./types";

export const groups = [
  { label: "Billetes", values: [500, 1000, 2000, 5000, 10000, 20000, 50000] },
  { label: "Monedas", values: [1, 2, 5, 10, 20, 50, 100, 200] },
];
const denominations = groups.flatMap((group) => group.values);

export function denominationCount(quantities: Record<number,string>): {
  cents: string | null;
  denominations: CashDenomination[] | null;
  error?: string;
} {
    const counts: CashDenomination[] = [];
    let total = 0n;
    for (const cents of denominations) {
      const value = (quantities[cents] ?? "").trim();
      if (!value) continue;
      const quantity = Number(value);
      if (!/^\d+$/.test(value) || quantity > 0xffff_ffff) {
        return {
          cents: null,
          denominations: null,
          error:
            "Introduce cantidades enteras válidas para los billetes y monedas.",
        };
      }
      if (quantity > 0) counts.push({ cents, quantity });
      total += BigInt(cents) * BigInt(quantity);
    }
    if (total > MAX_AMOUNT_CENTS) {
      return {
        cents: null,
        denominations: null,
        error: "El importe no puede superar 90.000.000.000 €.",
      };
    }
    return {
      cents: Object.values(quantities).some((value) => value.trim())
        ? total.toString()
        : null,
      denominations: counts,
    };
  }
