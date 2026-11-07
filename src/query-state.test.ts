import { describe, it, expect } from "vitest";
import { presetRange, shiftMonth } from "./query-state";
describe("navegación mensual", () => {
  it("resta meses desde días 29, 30 y 31 sin desbordar al mes siguiente", () => {
    for (const day of ["29", "30", "31"])
      expect(shiftMonth("2026-03-" + day, -1)).toBe("2026-02");
    expect(presetRange("previous", "2026-03-31")).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });
  it("atraviesa diciembre y febrero bisiesto", () => {
    expect(shiftMonth("2026-01-31", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12-31", 1)).toBe("2027-01");
    expect(presetRange("previous", "2024-03-31").to).toBe("2024-02-29");
  });
});
