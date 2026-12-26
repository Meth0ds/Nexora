import { Injectable } from "@angular/core";
import {
  api,
  callBinary,
  currentBookSession,
  desktop,
  saveFile,
  savePdfWithPassword,
} from "./api";
import type { ReportPages } from "./api";
import { today } from "./money";
import type { Book, Query } from "./types";
import type { ReportOptions } from "./report-model";
import { renderReport } from "./report-engine";
export { reportLabels } from "./report-model";

export interface PreparedReport {
  readonly snapshot: Book;
  readonly options: ReportOptions;
  blob?: Blob;
  readonly pages?: Omit<ReportPages, "summary">;
}
@Injectable({ providedIn: "root" })
export class ReportsService {
  /** Capture the immutable financial snapshot independently of document rendering. */
  async prepare(
    query: Query,
    ids: string[] | null,
    options: ReportOptions,
    paged = false,
    signal?: AbortSignal,
    selection?: string,
  ): Promise<PreparedReport> {
    signal?.throwIfAborted();
    const capturedOptions = {
      ...options,
      ...(options.boxIds ? { boxIds: [...options.boxIds] } : {}),
    };
    if (selection || (paged && !ids)) {
      const session = currentBookSession();
      const request = crypto.randomUUID();
      const abort = () => {
        if (session === currentBookSession())
          void api.cancelBookJob(request).catch(() => undefined);
      };
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const { summary, ...pages } = await api.prepareReportPages(
          query,
          capturedOptions.kind,
          capturedOptions.notes,
          request,
          selection,
        );
        if (signal?.aborted) {
          if (session === currentBookSession())
            await api.releaseReportPages(pages.id).catch(() => undefined);
          signal.throwIfAborted();
        }
        return { snapshot: summary, options: capturedOptions, pages };
      } finally {
        signal?.removeEventListener("abort", abort);
      }
    }
    const snapshot = await api.snapshot(
      query,
      ids,
      capturedOptions.kind,
      capturedOptions.notes,
    );
    signal?.throwIfAborted();
    return { snapshot, options: capturedOptions };
  }
  async pdf(report: PreparedReport, signal?: AbortSignal): Promise<Blob> {
    const bytes = await renderReport(
      { snapshot: report.snapshot, options: report.options, format: "pdf" },
      signal,
      this.pagesFor(report),
    );
    try {
      return new Blob([bytes], { type: "application/pdf" });
    } finally {
      bytes.fill(0);
    }
  }
  private pagesFor(report: PreparedReport) {
    const pages = report.pages;
    return pages
      ? {
          chunks: pages.chunks,
          read: (index: number) => api.reportPage(pages.id, index),
        }
      : undefined;
  }
  async release(report: PreparedReport | null) {
    if (report?.pages) await api.releaseReportPages(report.pages.id);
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
    if (desktop && report.pages && type !== "pdf") {
      const { savePagedReport } = await import("./paged-export");
      return savePagedReport(
        report,
        `Nexora-${report.options.kind}-${today()}.${type}`,
        type,
        session === undefined ? currentBookSession() : session,
        signal,
        onSaving,
      );
    }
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
            this.pagesFor(report),
          );
    try {
      signal?.throwIfAborted();
      onSaving?.();
      const filename = `Nexora-${report.options.kind}-${today()}.${type}`;
      if (type === "pdf" && pdfPassword !== undefined)
        return await savePdfWithPassword(
          filename,
          bytes,
          pdfPassword,
          session ?? null,
        );
      return await (session === undefined
        ? saveFile(filename, bytes)
        : saveFile(filename, bytes, session));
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
