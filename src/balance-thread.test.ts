import { expect, it } from "vitest";
import { balanceThread } from "./balance-thread";
import type { EntryView, Kind } from "./types";

const entry = (id: string, kind: Kind, cents: string, balance: string) =>
  ({ id, kind, cents, balance_cents: balance, voided: false }) as EntryView;

it("une cada saldo con el anterior y termina en un punto", () => {
  const thread = balanceThread([
    entry("a", "collection", "500", "1500"),
    entry("b", "expense", "250", "1250"),
  ]);
  const a = thread.get("a")!;
  const b = thread.get("b")!;
  expect(a).toEqual({ path: "M8 0C8 55 92 45 92 100", x: 92, end: false });
  expect(b.path.startsWith("M92 0")).toBe(true);
  expect(b.x).toBe(50);
  expect(b.end).toBe(true);
});

it("dibuja una línea recta cuando el saldo no cambia", () => {
  const voided = { ...entry("a", "expense", "900", "1000"), voided: true };
  expect(balanceThread([voided]).get("a")?.path).toBe(
    "M50 0C50 55 50 45 50 100",
  );
});

it("admite importes que no caben en un número normal", () => {
  const thread = balanceThread([
    entry("a", "collection", "9000000000000", "9007199254740993"),
  ]);
  expect(thread.get("a")?.x).toBe(92);
  expect(balanceThread([]).size).toBe(0);
});
