import { openingCashInPeriod } from "./domain";
import { dateLabel, money } from "./money";
import type { Book } from "./types";

export type ReportKind =
  "detailed" | "daily" | "monthly" | "boxes" | "outgoing" | "income" | "custom";
export const reportLabels: Record<ReportKind, string> = {
  detailed: "Libro detallado",
  daily: "Resumen diario",
  monthly: "Resumen mensual",
  boxes: "Recaudación por caja",
  outgoing: "Gastos y otras salidas",
  income: "Entradas de efectivo",
  custom: "Selección personalizada",
};
export interface ReportOptions {
  kind: ReportKind;
  paper: "A4" | "A3";
  landscape: boolean;
  corporate: boolean;
  notes: boolean;
  breakdown: boolean;
  partial: boolean;
  scope: string;
  boxIds?: string[];
  corrected?: boolean;
  hide_balance?: boolean;
  hide_provenance?: boolean;
}

export function reportOpeningCash(book: Book, options: ReportOptions) {
  const cash =
    options.partial || options.hide_balance ? null : openingCashInPeriod(book);
  if (!cash) return null;
  const date = dateLabel(cash.date);
  const amount = money(cash.cents);
  return {
    date,
    amount,
    cents: cash.cents,
    description: `El ${date} se incorporaron ${amount} al abrir el libro.`,
  };
}

export interface ReportPreset {
  name: string;
  options: Pick<
    ReportOptions,
    "kind" | "paper" | "landscape" | "corporate" | "notes" | "breakdown"
  >;
  corrected: boolean;
  hide_balance: boolean;
  hide_provenance: boolean;
}

// Keep the period and selection label at the start of the scope for all renderers.
export function reportScopeLabel(book: Book, options: ReportOptions) {
  if (options.corrected === undefined) return options.scope;
  const mode = options.corrected ? "Vista corregida" : "Vista original";
  return (
    options.scope +
    " · " +
    mode +
    " · " +
    new Date(book.generated_at).toLocaleString("es-ES")
  );
}
