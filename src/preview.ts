import type { Book, Query } from "./types";
import { today } from "./money";
// Read-only fixtures. Production financial calculations are exclusively in Rust.
export function preview(query: Query): Book {
  return {
    settings: {
      business: "Mi negocio",
      opening_date: today(),
      opening_cents: "0",
      backup_dir: "",
      retention: 30,
      check_updates: false,
    },
    boxes: [1, 2, 3, 10, 11].map((n) => ({
      id: String(n),
      name: `Caja ${n}`,
      active: true,
    })),
    entries: [],
    days: [],
    totals: {
      opening_cents: "0",
      closing_cents: "0",
      income_cents: "0",
      outgoing_cents: "0",
      adjustment_cents: "0",
      query_income_cents: "0",
      query_outgoing_cents: "0",
      query_adjustment_cents: "0",
      pending_count: 0,
    },
    last_backup: null,
    backup_error: null,
    categories: [],
    concepts: [],
    query,
    generated_at: new Date().toISOString(),
    box_totals: [],
    months: [],
  };
}
