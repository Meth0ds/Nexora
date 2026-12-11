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
export function shiftMonth(month: string, delta: number): string {
  const [year, value] = month.slice(0, 7).split("-").map(Number);
  const date = new Date(Date.UTC(year, value - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}
export function presetRange(
  preset: PeriodPreset,
  now = today(),
): Pick<Query, "from" | "to"> {
  const d = new Date(now + "T00:00:00Z");
  if (preset === "month") return monthRange(now.slice(0, 7));
  if (preset === "previous") return monthRange(shiftMonth(now, -1));
  if (preset === "today") return { from: now, to: now };
  if (preset === "yesterday") {
    d.setUTCDate(d.getUTCDate() - 1);
    const yesterday = d.toISOString().slice(0, 10);
    return { from: yesterday, to: yesterday };
  }
  if (preset === "week") {
    d.setUTCDate(d.getUTCDate() - (d.getUTCDay() || 7) + 1);
    return { from: d.toISOString().slice(0, 10), to: now };
  }
  return { from: "", to: "" };
}
export function inferPeriod(query: Query, now = today()): PeriodPreset {
  for (const p of [
    "month",
    "previous",
    "today",
    "yesterday",
    "week",
    "all",
  ] as PeriodPreset[]) {
    const r = presetRange(p, now);
    if (r.from === query.from && r.to === query.to) return p;
  }
  if (query.from && query.to) {
    const m = monthRange(query.from.slice(0, 7));
    if (m.from === query.from && m.to === query.to) return "specific";
  }
  return "range";
}
