import { parseAllocations } from "./entry-draft";
import { MAX_AMOUNT_CENTS, parseMoney } from "./money";

export type Frequency = "weekly" | "monthly" | "yearly";
export type Occurrence = "record" | "skip" | "postpone";
export interface Schedule {
  start: string;
  end: string | null;
  frequency: Frequency;
  paused: boolean;
}
export interface Recurrence {
  id: string;
  template_id: string;
  schedule: Schedule;
  revision: number;
  due: string | null;
}

export const statuses = ["pending", "upcoming", "paused", "finished"] as const;
export type Status = (typeof statuses)[number];

export function recurrenceStatus(rule: Recurrence, day: string): Status {
  if (rule.schedule.paused) return "paused";
  if (!rule.due) return "finished";
  return rule.due <= day ? "pending" : "upcoming";
}

export function byDueDate(
  a: { status: Status; rule: Recurrence; name: string },
  b: { status: Status; rule: Recurrence; name: string },
) {
  return (
    statuses.indexOf(a.status) - statuses.indexOf(b.status) ||
    (a.rule.due ?? "").localeCompare(b.rule.due ?? "") ||
    a.name.localeCompare(b.name, "es")
  );
}

// The preview and the write must always use the same validated amounts.
export function reviewedAmount(
  boxes: string[] | null,
  amounts: Record<string, string>,
  amount: string,
) {
  if (!boxes) return { cents: parseMoney(amount), allocations: undefined };
  const { allocations, errors, cents } = parseAllocations(boxes, amounts);
  const error = Object.values(errors)[0];
  if (error) throw new Error(error);
  if (BigInt(cents) > MAX_AMOUNT_CENTS)
    throw new Error("La suma del reparto supera 90.000.000.000 €.");
  return { cents, allocations };
}
