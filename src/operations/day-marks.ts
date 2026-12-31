import { difference, type Closing } from "../control-model";
import type { Metric, Period } from "./model";

export type DayState =
  "balanced" | "adjusted" | "difference" | "review" | "open" | "today" | "none";

export type ClosedDay = ReturnType<typeof difference>;

/** The word for each state, the same in the calendar and in the list. */
export const dayStates: Record<DayState, string> = {
  balanced: "Cuadrada",
  adjusted: "Con ajuste",
  difference: "Con diferencia",
  review: "Pendiente de revisión",
  open: "Sin cerrar",
  today: "Hoy, sin cerrar",
  none: "Sin movimientos",
};

export function closureState(day: ClosedDay): DayState {
  if (day.state === "review") return "review";
  if (day.residual !== 0n) return "difference";
  return day.adjusted ? "adjusted" : "balanced";
}

export interface DayMark {
  date: string;
  state: DayState;
  closure: ClosedDay | null;
  metric: Metric | null;
}

export function dayMark(
  date: string,
  days: Record<string, Metric>,
  closures: readonly Closing[],
  today: string,
): DayMark {
  const found = closures.find((closure) => closure.date === date);
  const closure = found ? difference(found) : null;
  const metric = days[date] ?? null;
  const state = closure
    ? closureState(closure)
    : date === today
      ? "today"
      : metric?.count
        ? "open"
        : "none";
  return { date, state, closure, metric };
}

/** Weeks from Monday to Sunday; the gaps before and after are null. */
export function monthWeeks(month: string): (string | null)[][] {
  const [year, number] = month.split("-").map(Number);
  const first = new Date(Date.UTC(2000, number - 1, 1));
  first.setUTCFullYear(year);
  const lead = (first.getUTCDay() + 6) % 7;
  const last = new Date(first);
  last.setUTCMonth(number, 0);
  const cells: (string | null)[] = Array<null>(lead).fill(null);
  for (let day = 1; day <= last.getUTCDate(); day++)
    cells.push(`${month}-${String(day).padStart(2, "0")}`);
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) =>
    cells.slice(week * 7, week * 7 + 7),
  );
}

export function shiftMonth(month: string, delta: number) {
  const [year, number] = month.split("-").map(Number);
  const index = year * 12 + number - 1 + delta;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** The part of a period whose days can already be looked at. */
export function lookable(period: Period, opening: string, today: string) {
  const from = opening > period.from ? opening : period.from;
  const to = today < period.to ? today : period.to;
  return from <= to ? { from, to } : null;
}

/** Today, or the latest day with something in it. */
export function firstDay(
  range: Period,
  days: Record<string, Metric>,
  closures: readonly Closing[],
  today: string,
) {
  if (today >= range.from && today <= range.to) return today;
  const used = [
    ...Object.keys(days).filter((date) => days[date].count),
    ...closures.map((closure) => closure.date),
  ].filter((date) => date >= range.from && date <= range.to);
  return used.sort().at(-1) ?? range.to;
}
