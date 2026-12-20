import { expect, it } from "vitest";
import { difference, controlSummary } from "./control-model";
import {
  ambiguousHeaders,
  columnCode,
  suggestImportMapping,
} from "./import-mapping";

it("descuadres opuestos no borran la desviación acumulada", () => {
  const day = {
    date: "2026-11-06",
    reason: "",
    expected: "79500",
    counted: "79400",
    closing: "79400",
    state: "closed",
    adjusted: true,
  };
  const rows = [
    day,
    { ...day, counted: "79600", closing: "79600" },
    { ...day, state: "review" },
    { ...day, expected: null, adjusted: false },
  ].map(difference);
  expect(rows[0]).toMatchObject({
    initial: -100n,
    adjustment: -100n,
    residual: 0n,
  });
  expect(controlSummary(rows)).toMatchObject({
    absolute: 200n,
    net: 0n,
    adjusted: 2,
    absoluteAdjustments: 200n,
    adjustments: 0n,
    pending: 1,
    missing: 1,
  });
});
it("solo asigna campos inequívocos y respeta el efectivo atribuido", () => {
  const fields = ["Fecha", "Concepto", "Importe", " IMPORTE "];
  expect(ambiguousHeaders(fields)).toEqual(["C", "D"]);
  expect(suggestImportMapping(fields).amount).toBeUndefined();
  expect(columnCode(26)).toBe("AA");
  expect(
    suggestImportMapping([
      "ID",
      "Procedencia",
      "Estado",
      "Importe céntimos",
      "Efecto fondo céntimos",
      "Importe atribuible céntimos",
    ]).amount,
  ).toBe(5);
});
