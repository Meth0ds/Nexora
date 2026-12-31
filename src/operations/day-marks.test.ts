import { describe, expect, it } from "vitest";
import type { Closing } from "../control-model";
import {
  dayMark,
  firstDay,
  lookable,
  monthWeeks,
  shiftMonth,
} from "./day-marks";

const closing = (date: string, values: Partial<Closing> = {}): Closing => ({
  date,
  state: "closed",
  expected: "1000",
  counted: "1000",
  closing: "1000",
  adjusted: false,
  reason: "",
  ...values,
});
const metric = { income: "10", outgoing: "0", adjustment: "0", count: 1 };

describe("calendario de jornadas", () => {
  it("empieza las semanas en lunes y cubre los meses difíciles", () => {
    const february = monthWeeks("2028-02");
    expect(february[0]).toEqual([null, "2028-02-01", ...february[0].slice(2)]);
    expect(february.flat().filter(Boolean)).toHaveLength(29);
    expect(monthWeeks("2027-02")).toHaveLength(4);
    expect(monthWeeks("2026-08")).toHaveLength(6);
    expect(
      monthWeeks("1900-02")
        .flat()
        .filter((day) => day),
    ).toHaveLength(28);
  });

  it("cambia de año al pasar de mes", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });

  it("distingue cada estado de una jornada", () => {
    const closures = [
      closing("2026-12-01"),
      closing("2026-12-02", { counted: "900" }),
      closing("2026-12-03", { state: "review" }),
      closing("2026-12-04", { adjusted: true }),
    ];
    const days = { "2026-12-05": metric };
    const states = ["01", "02", "03", "04", "05", "06", "07"].map(
      (day) =>
        dayMark("2026-12-" + day, days, closures, "2026-12-07").state as string,
    );
    expect(states).toEqual([
      "balanced",
      "difference",
      "review",
      "adjusted",
      "open",
      "none",
      "today",
    ]);
  });

  it("no ofrece días anteriores a la apertura ni futuros", () => {
    const month = { from: "2026-12-01", to: "2026-12-31" };
    expect(lookable(month, "2026-12-05", "2026-12-20")).toEqual({
      from: "2026-12-05",
      to: "2026-12-20",
    });
    expect(lookable(month, "2027-01-01", "2027-02-01")).toBeNull();
    expect(lookable(month, "2026-01-01", "2026-11-30")).toBeNull();
  });

  it("elige hoy o el último día con algo que ver", () => {
    const month = { from: "2026-12-01", to: "2026-12-31" };
    expect(firstDay(month, {}, [], "2026-12-15")).toBe("2026-12-15");
    expect(
      firstDay(
        month,
        { "2026-12-04": metric },
        [closing("2026-12-09")],
        "2027-01-08",
      ),
    ).toBe("2026-12-09");
    expect(firstDay(month, {}, [], "2027-01-08")).toBe("2026-12-31");
  });
});
