// @vitest-environment jsdom
import "@angular/compiler";
import { describe, expect, it } from "vitest";
import { calendarDate, calendarIso, parseCalendarDate } from "./calendar";

describe("fechas de calendario", () => {
  it.each([
    ["01/01/1900", "1900-01-01"],
    ["9/2/2024", "2024-02-09"],
    [" 29/02/2024 ", "2024-02-29"],
    ["2024-03-10", "2024-03-10"],
    ["2024-03-31", "2024-03-31"],
    ["2024-11-03", "2024-11-03"],
    ["30/12/2011", "2011-12-30"],
    ["31/12/9999", "9999-12-31"],
  ])("conserva el día de %s al convertirlo a ISO", (input, iso) => {
    expect(calendarIso(parseCalendarDate(input)!)).toBe(iso);
    expect(calendarIso(calendarDate(iso)!)).toBe(iso);
  });

  it.each([
    "",
    "29/02/1900",
    "2024-02-30",
    "1/13/2024",
    "29/02/24",
    "2024-02-29T00:00:00Z",
  ])("rechaza la fecha inválida o incompleta %j", (input) =>
    expect(parseCalendarDate(input)).toBeNull(),
  );
});
