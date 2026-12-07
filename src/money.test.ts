import { describe, it, expect } from "vitest";
import {
  debitMoney,
  inputMoney,
  isNegative,
  isBookDate,
  money,
  parseMoney,
  monthRange,
  shiftBookDay,
  localBookDate,
} from "./money";
describe("importes españoles exactos", () => {
  it("interpreta miles y céntimos sin coma flotante", () => {
    expect(parseMoney("1.250,50 €")).toBe("125050");
    expect(parseMoney("0,01")).toBe("1");
    expect(parseMoney("90.000.000.000,00")).toBe("9000000000000");
    expect(parseMoney("125,5")).toBe("12550");
  });
  it.each([
    "1,005",
    "-1",
    "0",
    "12.34",
    "1e3",
    "Infinity",
    "1,2,3",
    "1 2",
    "1€2",
    "1, 2",
    "90.000.000.000,01",
  ])("rechaza %s", (value) => {
    expect(() => parseMoney(value)).toThrow();
  });
  it("formatea cantidades grandes y negativas", () => {
    expect(money("125050")).toBe("1.250,50 €");
    expect(money("-1")).toBe("−0,01 €");
    expect(inputMoney("12345")).toBe("123,45");
    expect(money(null)).toBe("Pendiente");
  });
  it("presenta las salidas con signo sin alterar el dato", () => {
    expect(debitMoney("125050")).toBe("−1.250,50 €");
    expect(debitMoney("-100")).toBe("−1,00 €");
    expect(debitMoney("0")).toBe("0,00 €");
    expect(isNegative("-1")).toBe(true);
    expect(isNegative("1")).toBe(false);
    expect(isNegative(null)).toBe(false);
  });
  it("permite cero solo de forma explícita", () => {
    expect(parseMoney("0,00", true)).toBe("0");
  });
  it("incluye correctamente los años bisiestos", () => {
    expect(monthRange("2028-02")).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
  });
});

it.each([
  ["2024-02-28", 1, "2024-02-29"],
  ["2024-02-29", 1, "2024-03-01"],
  ["2025-03-01", -1, "2025-02-28"],
  ["2026-12-31", 1, "2027-01-01"],
  ["2026-03-29", 1, "2026-03-30"],
  ["2026-10-25", -1, "2026-10-24"],
  ["1900-01-01", -1, null],
  ["9999-12-31", 1, null],
  ["2026-02-30", 1, null],
] as const)("desplaza un día civil desde %s (%s)", (date, step, expected) => {
  expect(shiftBookDay(date, step)).toBe(expected);
});

it("lee el día que selecciona el calendario en hora local", () => {
  expect(localBookDate(new Date(2024, 1, 29, 0))).toBe("2024-02-29");
});

it("solo acepta fechas reales dentro del intervalo contable", () => {
  for (const date of ["1900-01-01", "2000-02-29", "9999-12-31"]) {
    expect(isBookDate(date)).toBe(true);
  }
  for (const date of [
    "",
    "1899-12-31",
    "1900-02-29",
    "2028-02-30",
    "2026-1-01",
    "10000-01-01",
  ]) {
    expect(isBookDate(date)).toBe(false);
  }
});

it("formatea céntimos negativos para edición sin signo dentro de los decimales", () => {
  expect(inputMoney("-1")).toBe("-0,01");
  expect(inputMoney("-12550")).toBe("-125,50");
});
