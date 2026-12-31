import { describe, expect, it } from "vitest";
import { choosePeriod, describePeriod, stepPeriod } from "./period-steps";

const now = "2026-12-31";
describe("selector de periodo", () => {
  it("nombra cada periodo como el libro", () => {
    const name = (from: string, to: string) => {
      const { choice, label } = describePeriod({ from, to }, false, now);
      return [choice, label];
    };
    expect(name("2026-12-01", "2026-12-31")).toEqual([
      "month",
      "diciembre de 2026",
    ]);
    expect(name("2026-11-01", "2026-11-30")[0]).toBe("previous");
    expect(name("2026-02-01", "2026-02-28")[0]).toBe("specific");
    expect(name("2026-10-01", "2026-12-31")).toEqual([
      "quarter",
      "4.º trimestre 2026",
    ]);
    expect(name("2025-01-01", "2025-12-31")).toEqual([null, "2025"]);
    expect(name("2026-12-31", "2026-12-31")).toEqual(["today", "Hoy"]);
    expect(name("2026-12-03", "2026-12-20")).toEqual([
      "range",
      "Rango de fechas",
    ]);
  });
  it("las flechas pasan al periodo contiguo de la misma clase", () => {
    const step = (from: string, to: string, delta: -1 | 1) =>
      Object.values(stepPeriod({ from, to }, delta));
    expect(step("2026-12-01", "2026-12-31", 1)).toEqual([
      "2027-01-01",
      "2027-01-31",
    ]);
    expect(step("2026-03-01", "2026-03-31", -1)).toEqual([
      "2026-02-01",
      "2026-02-28",
    ]);
    expect(step("2026-01-01", "2026-03-31", -1)).toEqual([
      "2025-10-01",
      "2025-12-31",
    ]);
    expect(step("2026-01-01", "2026-12-31", -1)).toEqual([
      "2025-01-01",
      "2025-12-31",
    ]);
    expect(step("2026-12-28", "2026-12-31", -1)).toEqual([
      "2026-12-21",
      "2026-12-27",
    ]);
    expect(step("2026-12-10", "2026-12-12", 1)).toEqual([
      "2026-12-13",
      "2026-12-15",
    ]);
    expect(step("2026-12-31", "2026-12-31", 1)).toEqual([
      "2027-01-01",
      "2027-01-01",
    ]);
  });
  it("cada opción del desplegable da su periodo", () => {
    expect(choosePeriod("quarter", now)).toEqual({
      from: "2026-10-01",
      to: "2026-12-31",
    });
    expect(choosePeriod("week", now)).toEqual({
      from: "2026-12-28",
      to: now,
    });
  });
});
