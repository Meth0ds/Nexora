import { describe, expect, it } from "vitest";
import {
  recurrenceStatus,
  byDueDate,
  reviewedAmount,
  type Recurrence,
} from "./recurrence-model";

describe("agenda de vencimientos", () => {
  const day = "2026-03-31";
  const make = (due: string | null, paused = false): Recurrence => ({
    id: "id",
    template_id: "base",
    revision: 1,
    due,
    schedule: { start: "2025-01-01", end: null, frequency: "monthly", paused },
  });
  it("distingue el vencimiento de hoy, las pausas y el final de una serie", () => {
    expect(recurrenceStatus(make(day), day)).toBe("pending");
    expect(recurrenceStatus(make(null, true), day)).toBe("paused");
    expect(recurrenceStatus(make(null), day)).toBe("finished");
    expect(recurrenceStatus(make("2026-04-01"), day)).toBe("upcoming");
  });
  it("muestra primero los vencimientos más antiguos aunque la base devuelva otro orden", () => {
    const rows = [
      make(day),
      make(null),
      make("2026-04-12"),
      make(null, true),
      make("2026-01-01"),
    ].map((rule) => ({
      rule,
      status: recurrenceStatus(rule, day),
      name: "Luz",
    }));
    expect(
      rows.sort(byDueDate).map((row) => row.rule.due ?? row.status),
    ).toEqual(["2026-01-01", day, "2026-04-12", "paused", "finished"]);
  });
  it("solo presenta totales completos dentro del máximo permitido", () => {
    expect(
      reviewedAmount(["a", "b"], { a: "0,10", b: "0,20" }, "99").cents,
    ).toBe("30");
    expect(() => reviewedAmount(["a", "b"], { a: "0,10" }, "99")).toThrow();
    expect(() =>
      reviewedAmount(["a", "b"], { a: "90000000000", b: "0,01" }, ""),
    ).toThrow(/suma/);
    expect(reviewedAmount(null, {}, "1,50").cents).toBe("150");
  });
});
