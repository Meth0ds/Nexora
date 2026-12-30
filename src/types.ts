export type Kind =
  | "collection"
  | "other_income"
  | "expense"
  | "other_outgoing"
  | "adjustment_positive"
  | "adjustment_negative";
export interface Settings {
  business: string;
  opening_date: string;
  opening_cents: string;
  backup_dir: string;
  retention: number;
  check_updates: boolean;
}
export interface CashBox {
  id: string;
  name: string;
  active: boolean;
}
export interface Entry {
  id: string;
  date: string;
  position: number;
  kind: Kind;
  concept: string;
  cents: string;
  category: string;
  notes: string;
  boxes: string[];
  allocations: { box_id: string; cents: string }[];
  allocated: boolean;
  voided: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}
export interface EntryView extends Entry {
  correction_date?: string;
  balance_cents: string;
  query_cents: string | null;
  pending: boolean;
}
export type TemplateKind = Exclude<
  Kind,
  "adjustment_positive" | "adjustment_negative"
>;
export interface MovementTemplateDraft {
  name: string;
  kind: TemplateKind;
  concept: string;
  category: string;
  notes: string;
  boxes: string[];
  split: boolean;
  fixed_cents: string | null;
  allocations: Entry["allocations"];
}
export interface MovementTemplate extends MovementTemplateDraft {
  id: string;
  version: number;
}
/** Editable fields; position, state and timestamps are assigned by Rust. */
export type EntryDraft = Pick<
  Entry,
  | "id"
  | "date"
  | "kind"
  | "concept"
  | "cents"
  | "category"
  | "notes"
  | "boxes"
  | "allocations"
  | "allocated"
  | "version"
>;
export interface Day {
  date: string;
  opening_cents: string;
  closing_cents: string;
  income_cents: string;
  outgoing_cents: string;
  adjustment_cents: string;
  count: number;
}
export interface Query {
  corrected?: boolean;
  from: string;
  to: string;
  text: string;
  boxes: string[];
  attributed_box?: string;
  kind: string;
  category: string;
  without_category?: boolean;
  category_group?: boolean;
  min_cents: string;
  max_cents: string;
  include_voided: boolean;
  show_empty: boolean;
}
export interface BookAlerts {
  revision: number;
  minimum: string;
  closing_time: string;
}
export interface Book {
  alerts?: BookAlerts;
  below_minimum?: boolean;
  last_closed_day?: string | null;
  book_id?: string | null;
  closed_days?: Record<string, "closed" | "review">;
  settings: Settings | null;
  boxes: CashBox[];
  entries: EntryView[];
  days: Day[];
  totals: {
    opening_cents: string;
    closing_cents: string;
    income_cents: string;
    outgoing_cents: string;
    adjustment_cents: string;
    query_income_cents: string;
    query_outgoing_cents: string;
    query_adjustment_cents: string;
    pending_count: number;
  };
  last_backup: string | null;
  backup_error: string | null;
  backup_status_warning?: string;
  backup_health?: BackupHealth;
  categories: string[];
  category_settings?: import("./category-model").CategorySettings;
  category_counts?: Record<string, number>;
  concepts: string[];
  query: Query;
  generated_at: string;
  saved_id?: string;
  saved_balance_cents?: string;
  box_totals: {
    id: string;
    name: string;
    attributed_cents: string;
    pending_count: number;
  }[];
  months: {
    month: string;
    income_cents: string;
    outgoing_cents: string;
    adjustment_cents: string;
  }[];
}
export interface LedgerCursor {
  view: string;
  page: number;
}
export type LedgerTarget =
  | { type: "first" | "last" }
  | { type: "previous" | "next"; cursor: LedgerCursor }
  | { type: "date"; date: string }
  | { type: "movement"; id: string };
export interface LedgerPage {
  contains_latest?: boolean;
  contains_earliest?: boolean;
  cursor: LedgerCursor;
  start: number;
  entries: EntryView[];
  has_previous: boolean;
  has_next: boolean;
  from?: string;
  to?: string;
  focus_id?: string;
}
export interface PendingAllocationsPage {
  entries: Entry[];
  next: string | null;
}

export interface LedgerOpen {
  view: string;
  summary: Book;
  page: LedgerPage;
  movement_count: number;
}
export type LedgerSelectionChange =
  | { type: "inspect" | "clear" }
  | { type: "toggle"; id: string }
  | { type: "day"; date: string }
  | { type: "run"; ids: string[]; selected: boolean };
export interface LedgerSelection {
  version: string;
  total: number;
  outside: number;
  marked: string[];
  by_day: Record<string, number>;
  totals: { income: string; outgoing: string; net: string } | null;
}
export interface LedgerSelectionPage {
  entries: EntryView[];
  outside: string[];
  has_next: boolean;
}
export interface Audit {
  id: number;
  entry_id: string | null;
  occurred_at: string;
  action: string;
  before_json: string | null;
  after_json: string | null;
  operation_id?: string | null;
  context?: {
    boxes?: Record<string, string>;
    restored_from?: number;
    restored_side?: HistorySide;
  } | null;
}
export interface BackupHealth {
  revision: string | null;
  local_at: string | null;
  external_at: string | null;
  local_current: boolean;
  external_current: boolean;
  blocked: boolean;
  local_error: string | null;
  external_error: string | null;
  local_bytes?: number;
  low_space?: boolean;
}
export interface RecentBackup {
  path: string;
  created_at: string;
  encrypted: boolean;
  before_migration?: boolean;
}
export type SecurityMethod = "password" | "rescue_key";
export type SecurityOutcome = "rejected" | "delayed" | "open_failed";
export interface SecurityHistoryQuery {
  method: SecurityMethod | null;
  outcome: SecurityOutcome | null;
  from: string | null;
  until: string | null;
  before: number | null;
}
export interface SecurityHistoryPage {
  items: {
    id: number;
    occurred_at: string;
    method: SecurityMethod;
    outcome: SecurityOutcome;
    operation: string;
    code: string;
  }[];
  next_before: number | null;
  missed: boolean;
}
export interface HistoryItem extends Audit {
  affected_count: number;
}
export interface HistoryPage {
  items: HistoryItem[];
  next_before: number | null;
  current: Entry | null;
}
export interface HistoryQuery {
  entry_id: string | null;
  before: number | null;
  text: string;
  from: string | null;
  until: string | null;
  accounting_date?: string;
  day_events_only?: boolean;
  box_id?: string;
  actions: string[];
}
export type HistorySide = "before" | "after";
export type HistoryField =
  "date" | "concept" | "amount" | "cash" | "category" | "notes";
export interface HistoryRecoverySelection {
  entry_id: string;
  event_id: number;
  side: HistorySide;
  fields: HistoryField[];
}
export interface HistoryRecoveryPreview {
  preview: string;
  current: Entry;
  proposed: Entry;
  delta_cents: string;
}
export interface BackupInfo {
  book_id?: string | null;
  path: string;
  created_at: string;
  business: string;
  entries: number;
  opening_date: string;
}
export interface RestorePreview extends BackupInfo {
  rehearsal?: {
    active: number;
    closed: number;
    review: number;
    attachments: number;
    balance: string;
  };
  token: string;
  encrypted?: boolean;
}
export type Action =
  | { type: "add_attachment"; entry: string; operation: string; path: string }
  | {
      type: "record_document";
      operation: string;
      id: string;
      revision: string;
      note: import("./operations/model").DocumentNote;
    }
  | {
      type: "resolve_pair";
      operation: string;
      left: string;
      right: string;
      versions: [number, number];
      reason: string;
    }
  | {
      type: "correct_movement";
      operation: string;
      draft: import("./correction-model").CorrectionDraft;
      preview: import("./correction-model").CorrectionPreview;
      credentials?: { current: string };
    }
  | {
      type: "save_category_settings";
      operation: string;
      settings: import("./category-model").CategorySettings;
    }
  | {
      type: "save_monthly_budget";
      operation: string;
      month: string;
      revision: number;
      items: { category: string; cents: string }[];
    }
  | {
      type: "save_named_reports";
      operation: string;
      revision: number;
      items: import("./report-model").ReportPreset[];
    }
  | {
      type: "initialize";
      settings: Settings;
      boxes: CashBox[];
      confirm_zero: boolean;
    }
  | { type: "recover_item"; operation: string; token: string }
  | { type: "recycle_days"; days: number }
  | { type: "reset_preferences"; operation: string; revision: number }
  | {
      type: "undo_preferences";
      operation: string;
      reset: string;
      revision: number;
    }
  | { type: "save_alerts"; alerts: BookAlerts; reset: boolean }
  | { type: "save_settings"; settings: Settings }
  | { type: "save_box"; cash_box: CashBox }
  | {
      type: "save_entry";
      entry: EntryDraft;
      before_id: string | null;
      after_id: string | null;
    }
  | { type: "void_entry"; id: string; version: number; voided: boolean }
  | {
      type: "save_entry_with_attachments";
      operation: string;
      entry: EntryDraft;
      before_id: string | null;
      after_id: string | null;
      attachments: string[];
    }
  | {
      type: "complete_allocation";
      id: string;
      version: number;
      allocations: Entry["allocations"];
    }
  | { type: "record_cash_count"; draft: CashCountDraft }
  | {
      type: "save_movement_template";
      id: string | null;
      version: number | null;
      draft: MovementTemplateDraft;
    }
  | { type: "delete_movement_template"; id: string; version: number }
  | {
      type: "recover_history";
      request: { selection: HistoryRecoverySelection; preview: string };
    }
  | {
      type: "move_entry";
      id: string;
      version: number;
      before_id: string | null;
      after_id: string | null;
    }
  | {
      type: "save_report_preferences";
      preferences: {
        kind?: string;
        paper?: string;
        landscape?: boolean;
        corporate?: boolean;
        notes?: boolean;
        breakdown?: boolean;
      };
    };

export interface CashCountSnapshot {
  id: string;
  date: string;
  expected_cents: string;
}

export interface CashDenomination {
  cents: number;
  quantity: number;
}

export interface CashCountDraft extends CashCountSnapshot {
  counted_cents: string;
  denominations: CashDenomination[] | null;
  adjustment_reason: string | null;
}

export interface CashCount {
  seq: number;
  recorded_at: string;
  details: CashCountDraft;
  adjustment_entry_id: string | null;
  adjustment_voided: boolean;
}

export interface CashCountPage {
  items: CashCount[];
  next_before: number | null;
}
