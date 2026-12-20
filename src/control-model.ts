export interface Closing {
  cause?: string;
  date: string;
  state: string;
  expected: string | null;
  counted: string;
  closing: string;
  adjusted: boolean;
  reason: string;
}
export interface Health {
  total: number;
  active: number;
  last: string | null;
  integrity: boolean | null;
  days: Closing[];
}
export function difference(day: Closing) {
  const count = BigInt(day.counted),
    closing = BigInt(day.closing);
  return {
    ...day,
    initial: day.expected === null ? null : count - BigInt(day.expected),
    adjustment: day.expected === null ? null : closing - BigInt(day.expected),
    residual: count - closing,
  };
}
export function controlSummary(days: ReturnType<typeof difference>[]) {
  let shortage = 0n,
    surplus = 0n,
    adjustments = 0n,
    absoluteAdjustments = 0n,
    adjusted = 0,
    pending = 0,
    missing = 0,
    residual = 0n;
  for (const d of days) {
    if (d.state === "review") {
      pending++;
      continue;
    }
    residual += d.residual;
    if (d.adjusted) adjusted++;
    if (d.initial === null) {
      missing++;
      continue;
    }
    if (d.initial < 0n) shortage -= d.initial;
    else surplus += d.initial;
    if (d.adjusted && d.adjustment !== null) {
      adjustments += d.adjustment;
      absoluteAdjustments += d.adjustment < 0n ? -d.adjustment : d.adjustment;
    }
  }
  return {
    shortage,
    surplus,
    absolute: shortage + surplus,
    net: surplus - shortage,
    adjustments,
    absoluteAdjustments,
    adjusted,
    pending,
    missing,
    residual,
  };
}
