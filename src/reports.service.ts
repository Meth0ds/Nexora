import { Injectable } from "@angular/core";
import { api, callBinary, desktop, saveFile, savePdfWithPassword } from "./api";
import { today } from "./money";
import type { Book, Query } from "./types";
import type { ReportOptions } from "./report-model";
import { renderReport } from "./report-engine";
export { reportLabels } from "./report-model";

export interface PreparedReport {
  snapshot: Book;
  options: ReportOptions;
  blob?: Blob;
}
@Injectable({ providedIn: "root" })
export class ReportsService {
  /** Capture the immutable financial snapshot independently of document rendering. */
  async prepare(
    query: Query,
    ids: string[] | null,
    options: ReportOptions,
  ): Promise<PreparedReport> {
    const snapshot = await api.snapshot(query, ids, options.kind, options.notes);
    return { snapshot, options: { ...options } };
  }
  async pdf(report: PreparedReport, signal?: AbortSignal): Promise<Blob> {
    const bytes = await renderReport({ ...report, format: "pdf" }, signal);
    try {
      return new Blob([bytes], { type: "application/pdf" });
    } finally {
      bytes.fill(0);
    }
  }
  async export(
    report: PreparedReport,
    type: "pdf" | "csv" | "xlsx",
    signal?: AbortSignal,
    onSaving?: () => void,
    session?: string | null,
    pdfPassword?: string,
  ) {
    signal?.throwIfAborted();
    if (type === "pdf" && !report.blob)
      throw new Error("Espera a que termine la vista previa PDF.");
    const bytes =
      type === "pdf"
        ? new Uint8Array(await report.blob!.arrayBuffer())
        : await renderReport(
            {
              snapshot: report.snapshot,
              options: report.options,
              format: type,
            },
            signal,
          );
    try {
      signal?.throwIfAborted();
      onSaving?.();
      const filename = `Nexora-${report.options.kind}-${today()}.${type}`;
      if (type === "pdf" && pdfPassword !== undefined)
        return await savePdfWithPassword(filename, bytes, pdfPassword, session ?? null);
      return await (session === undefined ? saveFile(filename, bytes) : saveFile(filename, bytes, session));
    } finally {
      bytes.fill(0);
    }
  }
  async print(
    report: PreparedReport,
    url: string,
    session?: string | null,
    signal?: AbortSignal,
  ) {
    if (!report.blob)
      throw new Error("Espera a que termine la vista previa PDF.");
    if (desktop) {
      const bytes = new Uint8Array(await report.blob.arrayBuffer());
      try {
        signal?.throwIfAborted();
        return await callBinary<boolean>(
          "print_pdf_binary",
          bytes,
          session ? { "x-nexora-session": session } : undefined,
        );
      } finally {
        bytes.fill(0);
      }
    }
    if (!window.open(url, "_blank"))
      throw Error("Permite abrir la vista PDF para imprimir.");
    return false;
  }
}
