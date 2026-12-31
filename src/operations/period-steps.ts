import { dateLabel, monthRange, today } from "../money";
import { presetRange, shiftMonth, type PeriodPreset } from "../query-state";
import { periods, type Period } from "./model";

type Unit = "day" | "week" | "month" | "quarter" | "year" | "range";
export type PeriodChoice = PeriodPreset | "quarter" | "year";
export const periodChoices: [PeriodChoice, string][] = [
  ["today", "Hoy"],
  ["yesterday", "Ayer"],
  ["week", "Esta semana"],
  ["month", "Este mes"],
  ["previous", "Mes anterior"],
  ["quarter", "Este trimestre"],
  ["year", "Este año"],
  ["specific", "Mes concreto"],
  ["range", "Rango de fechas"],
];

const same = (a: Period, b: Period) => a.from === b.from && a.to === b.to;
function shiftDay(date: string, days: number) {
  const day = new Date(date + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}
const length = ({ from, to }: Period) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
const weekday = (date: string) =>
  new Date(date + "T00:00:00Z").getUTCDay() || 7;

function unit(period: Period): Unit {
  const { from, to } = period;
  if (from === to) return "day";
  if (same(period, monthRange(from.slice(0, 7)))) return "month";
  if (same(period, periods(4, from)[1])) return "quarter";
  if (same(period, periods(5, from)[1])) return "year";
  if (weekday(from) === 1 && length(period) <= 7) return "week";
  return "range";
}

/** What the reader would call this period, as the ledger does. */
export function describePeriod(
  period: Period,
  short = false,
  now = today(),
): { choice: PeriodChoice | null; label: string; month: boolean } {
  const { from } = period;
  const kind = unit(period);
  if (kind === "month") {
    const choice = same(period, monthRange(now.slice(0, 7)))
      ? "month"
      : same(period, presetRange("previous", now) as Period)
        ? "previous"
        : "specific";
    return {
      choice,
      month: true,
      label: dateLabel(from, {
        month: short ? "short" : "long",
        year: "numeric",
      }),
    };
  }
  if (kind === "quarter")
    return {
      choice: same(period, periods(4, now)[1]) ? "quarter" : null,
      month: false,
      label: `${Math.ceil(Number(from.slice(5, 7)) / 3)}.º trimestre ${from.slice(0, 4)}`,
    };
  if (kind === "year")
    return {
      choice: same(period, periods(5, now)[1]) ? "year" : null,
      month: false,
      label: from.slice(0, 4),
    };
  for (const preset of ["today", "yesterday", "week"] as const)
    if (same(period, presetRange(preset, now) as Period))
      return {
        choice: preset,
        month: false,
        label: periodChoices.find(([id]) => id === preset)![1],
      };
  return {
    choice: kind === "range" ? "range" : null,
    month: false,
    label:
      kind === "day"
        ? dateLabel(from)
        : kind === "week"
          ? "Semana"
          : "Rango de fechas",
  };
}

export function choosePeriod(choice: PeriodChoice, now = today()): Period {
  if (choice === "quarter") return periods(4, now)[1];
  if (choice === "year") return periods(5, now)[1];
  return presetRange(choice, now);
}

/** The one before or after, of the same kind: a month, a quarter, a year… */
export function stepPeriod(period: Period, delta: -1 | 1): Period {
  const { from, to } = period;
  const kind = unit(period);
  if (kind === "month") return monthRange(shiftMonth(from, delta));
  if (kind === "quarter" || kind === "year") {
    const months = kind === "quarter" ? 3 : 12;
    const start = shiftMonth(from, delta * months);
    return {
      from: monthRange(start).from,
      to: monthRange(shiftMonth(start, months - 1)).to,
    };
  }
  if (kind === "week") {
    const start = shiftDay(from, delta * 7);
    return { from: start, to: shiftDay(start, 6) };
  }
  const days = delta * length(period);
  return { from: shiftDay(from, days), to: shiftDay(to, days) };
}
