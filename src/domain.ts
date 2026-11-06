import type { Kind } from "./types";
export const kindLabels: Record<Kind, string> = {
  collection: "Recaudación de cajas",
  other_income: "Otra entrada",
  expense: "Gasto",
  other_outgoing: "Otra salida",
  adjustment_positive: "Ajuste · aumenta el fondo",
  adjustment_negative: "Ajuste · reduce el fondo",
};
export function sign(kind: Kind): number {
  return ["expense", "other_outgoing", "adjustment_negative"].includes(kind)
    ? -1
    : 1;
}
