import type { EntryView } from "../../src/types";

export const emptyQueryFields = {
  text: "",
  boxes: [],
  kind: "" as const,
  category: "",
  min_cents: "",
  max_cents: "",
  include_voided: false,
  show_empty: false,
};

export const movement = (date: string, index: number): EntryView => ({
  id: `row-${index}`,
  date,
  position: index,
  kind: "other_income",
  concept: `Fila ${index}`,
  cents: "100",
  category: "",
  notes: "",
  boxes: [],
  allocations: [],
  allocated: false,
  voided: false,
  version: 1,
  created_at: "",
  updated_at: "",
  balance_cents: String(index * 100),
  query_cents: "100",
  pending: false,
});
