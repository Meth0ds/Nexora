import type { Query } from "./types";

export type QueryPeriod =
  "fixed" | "today" | "current_month" | "previous_month";
export interface SavedQuery {
  id: string;
  name: string;
  pinned: boolean;
  period: QueryPeriod;
  query: Query;
  revision: number;
}
export interface SavedQueryResult {
  item: SavedQuery;
  resolved: Query;
  missing_boxes: string[];
}
export const dayDialogSize = {
  width: "736px",
  height: "744px",
  maxWidth: "calc(100vw - 24px)",
  maxHeight: "calc(100dvh - 24px)",
};

export interface DayReview {
  date: string;
  state: "open" | "closed" | "review";
  revision: number;
  opening_cents: string;
  expected_cents: string;
  income_cents: string;
  outgoing_cents: string;
  adjustment_cents: string;
  pending_count: number;
  saved_cents: string | null;
  original_expected?: string | null;
  saved_counted_cents: string | null;
  closed_at: string | null;
  reason: string | null;
  book_revision: string | null;
  protected?: boolean;
  box_count?: { box_id: string; cents: string; name: string }[] | null;
  access_log?: {
    occurred_at: string;
    outcome: "rejected" | "delayed";
    wait_seconds: number;
  }[];
}
export interface BookCatalog {
  active: string;
  books: CatalogBook[];
  candidates?: CatalogCandidate[];
  scan_issue?: string | null;
  deleted?: number;
}

/** What identifies a book on disk, without opening it. */
export interface BookSummary {
  id: string;
  alias: string;
  deleted_at: string | null;
  modified_at: string | null;
  bytes: number | null;
  protected: boolean;
}

export interface CatalogCandidate {
  id: string;
  issue: string | null;
}

export interface CatalogBook extends CatalogCandidate {
  alias: string;
}

export interface CatalogRecovery extends BookCatalog {
  token: string;
  reason: "active_unavailable" | "damaged" | "missing";
  using_snapshot: boolean;
}
