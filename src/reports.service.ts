import { Injectable } from "@angular/core";
import { api, call, desktop, saveFile } from "./api";
import { today } from "./money";
import type { Book, Query } from "./types";
import type { ReportOptions, ReportKind } from "./reportDocument";
export const reportLabels: Record<ReportKind, string> = {
  detailed: "Libro detallado",
  daily: "Resumen diario",
  monthly: "Resumen mensual",
  boxes: "Recaudación por caja",
  outgoing: "Gastos y otras salidas",
  income: "Entradas",
  custom: "Selección personalizada",
};
export interface PreparedReport {
  snapshot: Book;
  options: ReportOptions;
  blob: Blob;
}
@Injectable({ providedIn: "root" })
export class ReportsService {
  async prepare(
    query: Query,
    ids: string[] | null,
    options: ReportOptions,
  ): Promise<PreparedReport> {
    const snapshot = await api.snapshot(query, ids, options.kind);
    const renderer = await import("./reportDocument");
    const blob = await renderer.generatePdf(snapshot, options);
    return { snapshot, options: { ...options }, blob };
  }
  async export(report: PreparedReport, type: "pdf" | "csv" | "xlsx") {
    const renderer = await import("./reportDocument");
    const bytes =
      type === "pdf"
        ? new Uint8Array(await report.blob.arrayBuffer())
        : type === "csv"
          ? renderer.generateCsv(report.snapshot, report.options)
          : await renderer.generateXlsx(report.snapshot, report.options);
    return saveFile(`Nexora-${report.options.kind}-${today()}.${type}`, bytes);
  }
  async print(report: PreparedReport, url: string) {
    if (desktop)
      return call<boolean>("print_pdf", {
        bytes: Array.from(new Uint8Array(await report.blob.arrayBuffer())),
      });
    if (!window.open(url, "_blank"))
      throw Error("Permite abrir la vista PDF para imprimir.");
    return false;
  }
}
