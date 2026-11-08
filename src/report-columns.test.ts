import { describe, it, expect } from "vitest";
import { reportRows, generateCsv } from "./reportDocument";
import { preview } from "./preview";
import { emptyQuery } from "./book.service";
import type { EntryView } from "./types";
import type { ReportOptions } from "./reportDocument";
const options: ReportOptions = {
  kind: "detailed",
  paper: "A4",
  landscape: false,
  corporate: true,
  notes: false,
  breakdown: false,
  partial: false,
  scope: "Prueba",
};
describe("Debe y Haber en los documentos", () => {
  it("sitúa salidas en Debe y entradas en Haber, incluidos los ajustes", () => {
    const book = preview(emptyQuery());
    book.entries = [
      "collection",
      "expense",
      "other_income",
      "other_outgoing",
      "adjustment_positive",
      "adjustment_negative",
    ].map(
      (kind, i) =>
        ({
          id: String(i),
          date: "2026-11-07",
          kind,
          concept: "Prueba",
          cents: "100",
          query_cents: "100",
          balance_cents: "100",
          boxes: [],
          category: "",
          notes: "",
          allocations: [],
          pending: false,
        }) as EntryView,
    );
    const table = reportRows(book, options);
    expect(table.headers.slice(3, 5)).toEqual(["Debe", "Haber"]);
    expect(table.rows.map((r) => r.slice(3, 5))).toEqual([
      ["—", "1,00 €"],
      ["−1,00 €", "—"],
      ["—", "1,00 €"],
      ["−1,00 €", "—"],
      ["—", "1,00 €"],
      ["−1,00 €", "—"],
    ]);
    const csv = new TextDecoder().decode(generateCsv(book, options));
    expect(csv).toContain('"Debe";"Haber"');
    expect(csv).toContain('"−1,00 €"');
  });
});

import { generateXlsx, excelMoney, csvCell } from "./reportDocument";
import ExcelJS from "exceljs";

it("Excel contiene importes numéricos, texto seguro, efecto firmado y resumen del alcance", async () => {
  const book = preview(emptyQuery());
  book.entries = [
    {
      id: "e",
      date: "2026-11-07",
      position: 1,
      kind: "expense",
      concept: '=HYPERLINK("https://example.test")',
      cents: "12550",
      query_cents: "12550",
      balance_cents: "-12550",
      boxes: [],
      allocations: [],
      allocated: false,
      pending: false,
      voided: false,
      version: 1,
      category: "",
      notes: 'Texto; con "comillas"\ny salto',
      created_at: "",
      updated_at: "",
    },
  ];
  book.totals.query_outgoing_cents = "12550";
  const bytes = await generateXlsx(book, { ...options, notes: true });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as never);
  const sheet = workbook.getWorksheet("Informe")!;
  expect(sheet.getCell("D6").value).toBe(-125.5);
  expect(sheet.getCell("F6").value).toBe(-125.5);
  expect(sheet.getCell("B6").type).toBe(ExcelJS.ValueType.String);
  expect(sheet.getCell("B6").formula).toBeUndefined();
  expect(sheet.getCell("D6").numFmt).toContain("€");
  const raw = workbook.getWorksheet("Movimientos")!;
  expect(raw.getCell("E2").value).toBe("12550");
  expect(raw.getCell("L2").value).toBe("-12550");
  expect(raw.getCell("M2").value).toBe(-125.5);
  expect(raw.getCell("I2").value).toBe(book.entries[0].notes);
  expect(workbook.getWorksheet("Resumen")!.getCell("B7").value).toBe(-125.5);
});
it("Excel no redondea saldos que superan la precisión segura ni crea continuidad parcial", async () => {
  expect(excelMoney("90.071.992.547.409,93 €")).toBe("90.071.992.547.409,93 €");
  expect(excelMoney("Pendiente")).toBe("Pendiente");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    (await generateXlsx(preview(emptyQuery()), {
      ...options,
      partial: true,
    })) as never,
  );
  expect(workbook.getWorksheet("Informe")!.getRow(5).values).not.toContain(
    "Saldo",
  );
  expect(workbook.getWorksheet("Resumen")!.getColumn(1).values).not.toContain(
    "Saldo final del periodo",
  );
});
it("CSV protege fórmulas y conserva comillas, separadores y saltos de línea", () => {
  expect(csvCell("=1+1")).toBe('"\'=1+1"');
  expect(csvCell("  @SUM(A1)")).toBe('"\'  @SUM(A1)"');
  expect(csvCell('a;"b"\nc')).toBe('"a;""b""\nc"');
});
it("los resúmenes diarios y mensuales mantienen el signo de las salidas", () => {
  const book = preview(emptyQuery());
  book.days = [
    {
      date: "2026-11-07",
      opening_cents: "0",
      closing_cents: "-100",
      income_cents: "0",
      outgoing_cents: "100",
      adjustment_cents: "0",
      count: 1,
    },
  ];
  book.months = [
    {
      month: "2026-11",
      income_cents: "0",
      outgoing_cents: "100",
      adjustment_cents: "0",
    },
  ];
  expect(reportRows(book, { ...options, kind: "daily" }).rows[0][2]).toBe(
    "−1,00 €",
  );
  expect(reportRows(book, { ...options, kind: "monthly" }).rows[0][2]).toBe(
    "−1,00 €",
  );
});
