import { call } from "./ipc-transport";
import type {
  Action,
  Book,
  Entry,
  LedgerOpen,
  LedgerPage,
  LedgerSelection,
  LedgerSelectionChange,
  LedgerSelectionPage,
  LedgerTarget,
  PendingAllocationsPage,
  Query,
} from "./types";

export const ledgerClient = {
  book: (query: Query) => call<Book>("get_book", { query }),
  openLedger: (query: Query, request?: string, newest = true) =>
    call<LedgerOpen>("open_ledger", { query, request, newest }),
  cancelBookJob: (request: string) =>
    call<void>("cancel_book_job", { request }),
  ledgerPage: (view: string, target: LedgerTarget) =>
    call<LedgerPage>("ledger_page", { view, target }),
  pendingAllocations: (view: string, after: string | null) =>
    call<PendingAllocationsPage>("pending_allocations", { view, after }),
  ledgerEntry: (id: string) => call<Entry>("ledger_entry", { id }),
  updateLedgerSelection: (
    view: string,
    change: LedgerSelectionChange,
    pageIds: string[],
  ) =>
    call<LedgerSelection>("update_ledger_selection", { view, change, pageIds }),
  reviewLedgerSelection: (view: string, version: string, start: number) =>
    call<LedgerSelectionPage>("review_ledger_selection", {
      view,
      version,
      start,
    }),
  mutateAndOpenLedger: (action: Action, query: Query, newest = true) =>
    call<LedgerOpen>("mutate_and_open_ledger", { action, query, newest }),
  mutate: (action: Action) => call<string>("mutate", { action }),
  mutateAndRead: (action: Action, query: Query) =>
    call<Book>("mutate_and_get_book", { action, query }),
};
