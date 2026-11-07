import { monthRange, today } from "./money";
import type { Query } from "./types";
export type PeriodPreset =
  | "today"
  | "yesterday"
  | "week"
  | "month"
  | "previous"
  | "specific"
  | "range"
  | "all";
export interface FilterDraft {
  text: string;
  kind: string;
  category: string;
  min: string;
  max: string;
}
export interface EditingContext {
  entryId?: string;
  date: string;
  scrollTop: number;
}
export function shiftMonth(month: string, delta: number): string {
  const [year, value] = month.slice(0, 7).split("-").map(Number);
  const d = new Date(year, value - 1 + delta, 1, 12);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function iso(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function presetRange(
  preset: PeriodPreset,
  now = today(),
): Pick<Query, "from" | "to"> {
  const d = new Date(now + "T12:00:00");
  if (preset === "month") return monthRange(now.slice(0, 7));
  if (preset === "previous") return monthRange(shiftMonth(now, -1));
  if (preset === "today") return { from: now, to: now };
  if (preset === "yesterday") {
    d.setDate(d.getDate() - 1);
    return { from: iso(d), to: iso(d) };
  }
  if (preset === "week") {
    d.setDate(d.getDate() - (d.getDay() || 7) + 1);
    return { from: iso(d), to: now };
  }
  return { from: "", to: "" };
}
export function inferPeriod(query: Query): PeriodPreset {
  for (const p of [
    "month",
    "previous",
    "today",
    "yesterday",
    "week",
    "all",
  ] as PeriodPreset[]) {
    const r = presetRange(p);
    if (r.from === query.from && r.to === query.to) return p;
  }
  if (query.from && query.to) {
    const m = monthRange(query.from.slice(0, 7));
    if (m.from === query.from && m.to === query.to) return "specific";
  }
  return "range";
}
