import type { Book, Kind } from "./types";
export const kindLabels: Record<Kind, string> = {
  collection: "Recaudación de cajas",
  other_income: "Otra entrada",
  expense: "Gasto",
  other_outgoing: "Otra salida",
  adjustment_positive: "Ajuste · aumenta el fondo",
  adjustment_negative: "Ajuste · reduce el fondo",
};
export const kindFilterLabels: Record<string, string> = {
  income: "Todas las entradas",
  outgoing: "Todas las salidas",
  adjustments: "Todos los ajustes",
  ordinary: "Entradas y salidas",
  ...kindLabels,
};
/** Money that leaves for a reason. Only these may name the box they left from. */
export function isOutgoing(kind: Kind) {
  return kind === "expense" || kind === "other_outgoing";
}
export function sign(kind: Kind): number {
  return ["expense", "other_outgoing", "adjustment_negative"].includes(kind)
    ? -1
    : 1;
}

export function openingCashInPeriod({ settings, query: { from, to } }: Book) {
  if (
    !settings ||
    !from ||
    from >= settings.opening_date ||
    (to && to < settings.opening_date) ||
    BigInt(settings.opening_cents) === 0n
  ) {
    return null;
  }

  return { date: settings.opening_date, cents: settings.opening_cents };
}
