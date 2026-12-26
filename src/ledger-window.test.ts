import { expect, it } from "vitest";
import { LedgerWindow } from "./ledger-window";
it("limita las filas montadas y localiza filas con alturas variables", () => {
  const window = new LedgerWindow(50_000, 50);
  expect(window.range(1_000_000, 1_000_600)).toEqual({
    start: 19992,
    end: 20021,
  });
  expect(window.range(-1000, -1)).toEqual({ start: 0, end: 0 });
  window.measure([
    { index: 0, height: 100 },
    { index: 1, height: 80 },
  ]);
  expect(window.offset(2)).toBe(180);
  expect(window.offset(50_000)).toBe(2_500_080);
  const range = window.range(1_000_000, 1_000_600);
  expect(range.end - range.start).toBeLessThanOrEqual(120);
  expect(window.offset(range.start)).toBeLessThan(1_000_000);
  expect(window.offset(range.end)).toBeGreaterThan(1_000_600);
  expect(
    window.measure([
      { index: 0, height: 40 },
      { index: 49_999, height: 90 },
    ]),
  ).toBe(true);
  expect(window.measure([{ index: 0, height: 40.25 }])).toBe(false);
  expect(window.offset(2)).toBe(120);
  expect(window.offset(50_000)).toBe(2_500_060);
  expect(window.range(2_500_061, 2_500_100)).toEqual({ start: 0, end: 0 });
  expect(window.range(2_499_970, 2_500_060)).toEqual({
    start: 49_991,
    end: 50_000,
  });
});
