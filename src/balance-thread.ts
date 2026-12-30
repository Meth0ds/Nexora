import { sign } from "./domain";
import type { EntryView } from "./types";

export interface ThreadSegment {
  /** Curve inside a 100 × 100 box: the previous balance above, this one below. */
  path: string;
  /** Horizontal position of the balance, as a percentage. */
  x: number;
  /** Last movement of the run: the thread ends in a dot. */
  end: boolean;
}

const EDGE = 8;

/**
 * Draws the running balance of one day as a line that crosses its rows. Each
 * day uses its whole width, so the line shows the shape of that day.
 */
export function balanceThread(entries: readonly EntryView[]) {
  const segments = new Map<string, ThreadSegment>();
  const first = entries[0];
  if (!first) return segments;
  const balances = entries.map((entry) => BigInt(entry.balance_cents));
  const change = first.voided
    ? 0n
    : BigInt(first.cents) * BigInt(sign(first.kind));
  const points = [balances[0] - change, ...balances];
  let low = points[0];
  let high = points[0];
  for (const point of points) {
    if (point < low) low = point;
    if (point > high) high = point;
  }
  const span = high - low;
  const place = (value: bigint) =>
    span
      ? EDGE +
        Number(((value - low) * 1000n) / span) * ((100 - EDGE * 2) / 1000)
      : 50;
  entries.forEach((entry, index) => {
    const from = place(points[index]);
    const x = place(points[index + 1]);
    segments.set(entry.id, {
      path: `M${from} 0C${from} 55 ${x} 45 ${x} 100`,
      x,
      end: index === entries.length - 1,
    });
  });
  return segments;
}
