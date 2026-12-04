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
}
