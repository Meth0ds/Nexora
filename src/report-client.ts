import { call } from "./ipc-transport";
import type { ReportKind } from "./report-model";
import type { Book, EntryView, Query } from "./types";

export const reportClient = {
  snapshot: (
    query: Query,
    ids: string[] | null,
    reportKind: ReportKind,
    includeNotes = true,
  ) =>
    call<Book>("report_snapshot", {
      query,
      ids,
      reportKind,
      includeNotes,
    }),
  prepareReportPages: (
    query: Query,
    reportKind: ReportKind,
    includeNotes: boolean,
    request: string,
    selection?: string,
  ) =>
    call<ReportPages>("prepare_report_pages", {
      query,
      reportKind,
      includeNotes,
      request,
      selection,
    }),
  reportPage: (id: string, chunk: number) =>
    call<EntryView[]>("report_page", { id, chunk }),
  releaseReportPages: (id: string) =>
    call<void>("release_report_pages", { id }),
};
export interface ReportPages {
  id: string;
  summary: Book;
  chunks: number;
  count: number;
  first_date: string | null;
  last_date: string | null;
}
