import { describe, expect, it } from "vitest";
import { correctionDraft } from "./correction-model";
import { denominationCount } from "./denomination-count";

const day = "2026-12-01";
const entry = {
  id: "1",
  version: 3,
  date: "2026-11-30",
  allocated: false,
  allocations: [],
  cents: "10000",
};
const input = {
  amount: "80,00",
  reason: " Error de captura ",
  date: day,
  box: "",
};

describe("Correcciones de jornada", () => {
  it("distingue la compensación de la reapertura, sin modificar el original", () => {
    expect(correctionDraft(entry, input, day)).toEqual({
      id: "1",
      version: 3,
      corrected_cents: "8000",
      reason: "Error de captura",
      compensation_date: day,
      box_id: null,
    });
    expect(
      correctionDraft(entry, { ...input, date: null }, day).compensation_date,
    ).toBeNull();
    expect(entry.cents).toBe("10000");
  });
  it("rechaza fechas inválidas, importes iguales y motivos vacíos", () => {
    for (const date of ["", "2026-11-31", entry.date, "2026-12-02"])
      expect(() => correctionDraft(entry, { ...input, date }, day)).toThrow(
        "posterior",
      );
    expect(() =>
      correctionDraft(entry, { ...input, amount: "100" }, day),
    ).toThrow("coincide");
    expect(() =>
      correctionDraft(entry, { ...input, reason: "  " }, day),
    ).toThrow("motivo");
  });
  it("la diferencia nunca deja una caja sin efectivo atribuido", () => {
    const split = {
      ...entry,
      allocated: true,
      allocations: [
        { box_id: "a", cents: "2000" },
        { box_id: "b", cents: "8000" },
      ],
    };
    expect(() => correctionDraft(split, input, day)).toThrow("Elige la caja");
    expect(() => correctionDraft(split, { ...input, box: "a" }, day)).toThrow(
      "positivo",
    );
    expect(correctionDraft(split, { ...input, box: "b" }, day).box_id).toBe(
      "b",
    );
  });
  it("distingue un recuento en blanco de cero y suma billetes y monedas sin redondeo", () => {
    expect(denominationCount({}).cents).toBeNull();
    expect(denominationCount({ 1: "0" }).cents).toBe("0");
    expect(
      denominationCount({ 5000: "3", 2000: "5", 1000: "4", 500: "1", 1: "2" })
        .cents,
    ).toBe("29502");
    expect(denominationCount({ 1: "1,5" }).error).toBeTruthy();
  });
});
