// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { reportRows, generateCsv } from "./report-data";
import { preview } from "./preview";
import { suggestImportMapping } from "./import-mapping";
import { emptyQuery } from "./book.service";
import type { EntryView, Kind } from "./types";
import type { ReportOptions } from "./report-model";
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
    const kinds: Kind[] = [
      "collection",
      "expense",
      "other_income",
      "other_outgoing",
      "adjustment_positive",
      "adjustment_negative",
    ];
    book.entries = kinds.map((kind, i): EntryView => ({
      id: String(i),
      position: i,
      allocated: false,
      voided: false,
      version: 1,
      created_at: "",
      updated_at: "",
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
    }));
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

import { generateXlsx, spreadsheetAmount, csvCell } from "./report-data";
import ExcelJS from "exceljs";

it("CSV y Excel explican el efectivo incorporado durante el periodo", async () => {
  const book = preview({
    ...emptyQuery(),
    from: "2026-11-01",
    to: "2026-11-30",
  });
  book.settings!.opening_date = "2026-11-04";
  book.settings!.opening_cents = "10000";
  book.totals.closing_cents = "10000";

  const csv = new TextDecoder().decode(generateCsv(book, options));
  expect(csv).toContain('"Efectivo de apertura";"100,00 €"');
  expect(csv).toContain('"Fecha de apertura";"04 nov 2026"');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await generateXlsx(book, options)) as never);
  const report = workbook.getWorksheet("Informe")!;
  expect(report.getCell("B4").value).toBe(0);
  expect(report.getCell("D4").value).toBe(100);
  expect(report.getCell("A5").value).toBe("Efectivo de apertura");
  expect(report.getCell("B5").value).toBe(100);
  expect(report.getCell("C5").value).toBe("Fecha de apertura");
  expect(report.getCell("D5").value).toBe("04 nov 2026");
  expect(report.getRow(6).values).toContain("Fecha");
  expect(report.views[0]).toMatchObject({ state: "frozen", ySplit: 6 });
  const summary = workbook.getWorksheet("Resumen")!;
  const summaryLabels = summary.getColumn(1).values;
  const summaryOpening = summaryLabels.indexOf("Efectivo de apertura");
  expect(summary.getRow(summaryOpening).getCell(2).value).toBe(100);
  expect(
    summary.getRow(summaryLabels.indexOf("Fecha de apertura")).getCell(2).value,
  ).toBe("04 nov 2026");

  const csvFor = (from: string, to: string) =>
    new TextDecoder().decode(
      generateCsv({ ...book, query: { ...book.query, from, to } }, options),
    );
  expect(csvFor("2026-11-01", "2026-11-04")).toContain("Efectivo de apertura");
  expect(csvFor("2026-11-01", "")).toContain("Efectivo de apertura");
  expect(csvFor("2026-11-01", "2026-11-03")).not.toContain(
    "Efectivo de apertura",
  );
  expect(csvFor("2026-11-04", "2026-11-30")).not.toContain(
    "Efectivo de apertura",
  );
  expect(csvFor("2026-11-05", "2026-11-30")).not.toContain(
    "Efectivo de apertura",
  );
  expect(csvFor("", "2026-11-30")).not.toContain("Efectivo de apertura");
  expect(
    new TextDecoder().decode(generateCsv(book, { ...options, partial: true })),
  ).not.toContain("Efectivo de apertura");
  book.settings!.opening_cents = "000";
  expect(csvFor("2026-11-01", "2026-11-30")).not.toContain(
    "Efectivo de apertura",
  );
});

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
  expect(raw.getCell("O2").value).toBe(-125.5);
  expect(raw.getCell("O2").numFmt).toContain("€");
  expect(raw.getCell("I2").value).toBe(book.entries[0].notes);
  expect(workbook.getWorksheet("Resumen")!.getCell("B7").value).toBe(-125.5);
});
it("Excel no redondea saldos que superan la precisión segura ni crea continuidad parcial", async () => {
  expect(spreadsheetAmount("9007199254740993")).toBe("90.071.992.547.409,93 €");
  expect(spreadsheetAmount(null)).toBe("Pendiente");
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
  expect(workbook.getWorksheet("Informe")!.getRow(5).values).toContain(
    "Saldo real (referencia)",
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
it("CSV por bloques conserva el orden y los caracteres de las filas", () => {
  const book = preview(emptyQuery());
  book.entries = Array.from({ length: 1_000 }, (_, index): EntryView => ({
    id: String(index),
    position: index,
    date: "2026-11-07",
    kind: "expense",
    concept: `Factura "${index}"; café 🧾`,
    cents: "100",
    query_cents: "100",
    balance_cents: "300",
    boxes: [],
    category: "",
    notes: "Adjunto\nPágina 2",
    allocations: [],
    allocated: false,
    voided: false,
    pending: false,
    version: 1,
    created_at: "",
    updated_at: "",
  }));
  const report = { ...options, notes: true };
  const table = reportRows(book, report);
  const expected = [table.headers, ...table.rows]
    .map((row) => row.map(csvCell).join(";"))
    .join("\r\n");
  const csv = generateCsv(book, report);
  expect(Array.from(csv.subarray(0, 3))).toEqual([239, 187, 191]);
  expect(csv.length).toBeGreaterThan(64 * 1024);
  expect(new TextDecoder().decode(csv).endsWith("\r\n" + expected)).toBe(true);
});
it("CSV conserva negocio, alcance, fecha y aviso parcial aunque no haya movimientos", () => {
  const book = preview(emptyQuery());
  book.settings!.business = '=Negocio; "Norte"';
  const csv = new TextDecoder().decode(
    generateCsv(book, {
      ...options,
      partial: true,
      scope: "Selección de noviembre",
    }),
  );
  expect(csv).toContain('"Negocio";"\'=Negocio; ""Norte"""');
  expect(csv).toContain('"Alcance";"Selección de noviembre"');
  expect(csv).toContain('"Generado";"' + book.generated_at + '"');
  expect(csv).toContain("INFORME PARCIAL");
  expect(csv).toContain('"Debe";"Haber"');
});
it("desactivar observaciones las excluye de todas las hojas y formatos de datos", async () => {
  const book = preview(emptyQuery());
  book.entries = [
    {
      id: "hidden-notes",
      date: "2026-11-07",
      position: 1,
      kind: "expense",
      concept: "Compra",
      cents: "100",
      query_cents: "100",
      balance_cents: "0",
      boxes: [],
      allocations: [],
      allocated: false,
      pending: false,
      voided: false,
      version: 1,
      category: "",
      notes: "Observación privada que se excluye",
      created_at: "",
      updated_at: "",
    },
  ];
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await generateXlsx(book, options)) as never);
  for (const sheet of workbook.worksheets) {
    sheet.eachRow((row) => {
      expect(JSON.stringify(row.values)).not.toContain(book.entries[0].notes);
    });
  }
  expect(new TextDecoder().decode(generateCsv(book, options))).not.toContain(
    book.entries[0].notes,
  );
  expect(
    new TextDecoder().decode(generateCsv(book, { ...options, notes: true })),
  ).toContain(book.entries[0].notes);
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

it("Excel conserva nombres de cajas con apariencia monetaria como texto", async () => {
  const book = preview(emptyQuery());
  book.box_totals = [
    { id: "1", name: "125,00 €", attributed_cents: "100", pending_count: 0 },
  ] as typeof book.box_totals;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    (await generateXlsx(book, { ...options, kind: "boxes" })) as never,
  );
  const sheet = workbook.getWorksheet("Informe")!;
  expect(sheet.getCell("A6").value).toBe("125,00 €");
  expect(sheet.getCell("A6").type).toBe(ExcelJS.ValueType.String);
  expect(sheet.getCell("B6").value).toBe(1);
});

it("Excel conserva céntimos extremos como texto antes del límite de 15 cifras", async () => {
  const exact = "10.000.000.000.000,01 €";
  expect(spreadsheetAmount("1000000000000001")).toBe(exact);
  expect(spreadsheetAmount("-1000000000000001")).toBe(
    "−10.000.000.000.000,01 €",
  );
  expect(spreadsheetAmount("999999999999999")).toBe(9999999999999.99);
  const book = preview(emptyQuery());
  book.totals.closing_cents = "1000000000000001";
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await generateXlsx(book, options)) as never);
  expect(wb.getWorksheet("Resumen")!.getCell("B10").value).toBe(exact);
});

it("Excel muestra saldos del libro completo y referencias reales de una selección", async () => {
  const book = preview(emptyQuery());
  const base = {
    date: "2026-11-09",
    boxes: [],
    allocations: [],
    category: "",
    notes: "",
    allocated: false,
    voided: false,
    pending: false,
    version: 1,
    created_at: "",
    updated_at: "",
  };
  book.entries = [
    {
      ...base,
      id: "a",
      position: 1,
      kind: "other_income",
      concept: "Entrada",
      cents: "30000",
      query_cents: "30000",
      balance_cents: "75000",
    },
    {
      ...base,
      id: "b",
      position: 2,
      kind: "expense",
      concept: "Salida",
      cents: "2400",
      query_cents: "2400",
      balance_cents: "72600",
    },
  ];
  book.totals.opening_cents = "45000";
  book.totals.closing_cents = "72600";
  const complete = new ExcelJS.Workbook();
  await complete.xlsx.load((await generateXlsx(book, options)) as never);
  expect(complete.getWorksheet("Informe")!.getCell("B4").value).toBe(450);
  expect(complete.getWorksheet("Informe")!.getCell("D4").value).toBe(726);
  expect(complete.getWorksheet("Informe")!.getCell("F6").value).toBe(750);
  expect(complete.getWorksheet("Informe")!.getCell("F7").value).toBe(726);
  book.entries = [book.entries[1]];
  const partial = new ExcelJS.Workbook();
  await partial.xlsx.load(
    (await generateXlsx(book, { ...options, partial: true })) as never,
  );
  // The actual balance is 726, not a fabricated 450 - 24 selection balance.
  expect(partial.getWorksheet("Informe")!.getCell("F5").value).toBe(
    "Saldo real (referencia)",
  );
  expect(partial.getWorksheet("Informe")!.getCell("F6").value).toBe(726);
  expect(partial.getWorksheet("Movimientos")!.getCell("O2").value).toBe(726);
  expect(partial.getWorksheet("Resumen")!.getColumn(1).values).not.toContain(
    "Saldo final del periodo",
  );
});

it("CSV y XLSX conservan orden, notas Unicode, ceros, ajustes y anulados", async () => {
  const book = preview(emptyQuery());
  const note = 'Café; "caja Ñ"\tpendiente\nsegunda línea';
  const common: EntryView = {
    id: "ajuste",
    date: "2026-11-07",
    position: 1,
    kind: "adjustment_negative",
    concept: "Corrección «Ñ»",
    cents: "100",
    query_cents: "100",
    balance_cents: "0",
    boxes: [],
    allocations: [],
    pending: false,
    allocated: false,
    voided: false,
    version: 1,
    category: "",
    notes: note,
    created_at: "",
    updated_at: "",
  };
  book.entries = [
    common,
    {
      ...common,
      id: "anulado",
      position: 2,
      kind: "other_income",
      concept: "Apunte anulado",
      voided: true,
      notes: "",
    },
  ];
  book.totals.query_adjustment_cents = "-100";
  const opts = { ...options, notes: true };
  const csv = new TextDecoder().decode(generateCsv(book, opts));
  expect(csv).toContain('Café; ""caja Ñ""\tpendiente\nsegunda línea');
  expect(csv.indexOf("Corrección «Ñ»")).toBeLessThan(
    csv.indexOf("Apunte anulado"),
  );
  expect(csv).toContain('"−1,00 €";"—";"0,00 €"');
  expect(csv).toContain('"—";"—";"0,00 €"');

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await generateXlsx(book, opts)) as never);
  const raw = workbook.getWorksheet("Movimientos")!;
  expect(raw.getCell("A2").value).toBe("ajuste");
  expect(raw.getCell("I2").value).toBe(note);
  expect(raw.getCell("M2").value).toBe(-1);
  expect(raw.getCell("O2").value).toBe(0);
  expect(raw.getCell("A3").value).toBe("anulado");
  expect(raw.getCell("M3").value).toBe(0);
  expect(raw.getCell("N3").value).toBe("Anulado");
});

it.each([false, true])(
  "Excel respeta desglose=%s en las dos hojas de movimientos",
  async (breakdown) => {
    const book = preview(emptyQuery());
    book.entries = [
      {
        id: "venta",
        date: "2026-11-01",
        kind: "collection",
        concept: "Venta",
        position: 1,
        cents: "10000",
        balance_cents: "10000",
        query_cents: "10000",
        boxes: ["1", "2"],
        allocations: [
          { box_id: "1", cents: "3000" },
          { box_id: "2", cents: "7000" },
        ],
        allocated: true,
        voided: false,
        pending: false,
        version: 1,
        created_at: "",
        updated_at: "",
        category: "",
        notes: "",
      },
    ];
    for (const boxed of [false, true]) {
      const current = {
        ...options,
        breakdown,
        ...(boxed ? { partial: true, boxIds: ["1"] } : {}),
      };
      book.entries[0].query_cents = boxed ? "3000" : "10000";
      const names = [breakdown ? "Caja 1: 30,00 €" : "Caja 1"];
      if (!boxed) names.push(breakdown ? "Caja 2: 70,00 €" : "Caja 2");
      const expected = names.join(" + ");
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load((await generateXlsx(book, current)) as never);
      const raw = workbook.getWorksheet("Movimientos")!;
      expect(raw.getCell("G2").value).toBe(expected);
      const columns = Array.from(
        { length: raw.columnCount },
        (_, i) => raw.getRow(1).getCell(i + 1).text,
      );
      const mapping = suggestImportMapping(columns);
      expect(mapping.cents).toBe(true);
      expect(raw.getRow(2).getCell(mapping.amount! + 1).text).toBe(
        boxed ? "3000" : "10000",
      );
      expect(raw.getCell("E2").text).toBe("10000");
      expect(workbook.getWorksheet("Informe")!.getCell("C6").value).toBe(
        expected,
      );
      expect(reportRows(book, current).rows[0][2]).toBe(expected);
      const csv = new TextDecoder().decode(generateCsv(book, current));
      expect(csv).toContain(expected);
      if (boxed) expect(csv).not.toContain("Caja 2");
    }
  },
);

it("la importación mantiene los céntimos originales en archivos ajenos a Nexora", () => {
  const headers = [
    "Fecha",
    "Concepto",
    "Importe céntimos",
    "Importe atribuible céntimos",
  ];
  expect(suggestImportMapping(headers)).toMatchObject({
    date: 0,
    concept: 1,
    amount: 2,
    cents: true,
  });
});

it("respeta columnas y compensaciones en la tabla PDF, CSV y ambas rutas de Excel", async () => {
  const { pagedWorkbook, pagedCsv } = await import("./report-data");
  const { default: ExcelJS } = await import("exceljs");
  const book = preview(emptyQuery());
  book.entries = [
    {
      id: "1",
      position: 1,
      allocated: true,
      voided: false,
      version: 1,
      created_at: "",
      updated_at: "",
      date: "2026-11-07",
      kind: "collection",
      concept: "Venta",
      correction_date: "2026-12-02",
      query_cents: "3000",
      cents: "10000",
      balance_cents: "15000",
      boxes: ["1", "2"],
      category: "Ventas",
      notes: "",
      pending: false,
      allocations: [
        { box_id: "1", cents: "3000" },
        { box_id: "2", cents: "7000" },
      ],
    },
  ];
  const profile = {
    ...options,
    hide_balance: true,
    hide_provenance: true,
    corrected: true,
  };
  const expected = ["Fecha", "Concepto", "Debe", "Haber"];
  const table = reportRows(book, profile);
  expect(table.headers).toEqual(expected);
  expect(table.widths.reduce((a, b) => a + b, 0)).toEqual(100);
  expect(table.rows[0][1]).toContain("Compensado el");
  expect(reportRows(book, { ...profile, kind: "daily" }).headers).not.toContain(
    "Saldo real al cierre",
  );
  const csv = new TextDecoder().decode(generateCsv(book, profile));
  expect(csv).toContain("Vista corregida");
  expect(csv).toContain("Compensado el");
  expect(csv).not.toMatch(/Procedencia|Saldo real|Efectivo de apertura/);
  const read = async () => book.entries;
  const chunks = [];
  for await (const chunk of pagedCsv(book, profile, 1, read))
    chunks.push(chunk);
  expect(new TextDecoder().decode(chunks[0])).toEqual(csv);
  const sheets = pagedWorkbook(book, profile, 1, 1, read);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await generateXlsx(book, profile)) as never);
  const raw = workbook.getWorksheet("Movimientos")!;
  const headers = Array.from(
    { length: raw.columnCount },
    (_, i) => raw.getRow(1).getCell(i + 1).text,
  );
  expect(sheets[0].plan.preamble.at(-1)).toEqual(expected);
  expect(headers).toEqual(sheets[1].plan.preamble[0]);
  expect(headers.join(" ")).not.toMatch(/Saldo|Procedencia/);
  expect(
    raw.getCell(2, headers.indexOf("Fecha de compensación") + 1).text,
  ).toBe("2026-12-02");
  const mapping = suggestImportMapping(headers);
  expect(raw.getCell(2, mapping.amount! + 1).text).toBe("3000");
  for await (const rawRow of sheets[1].rows) {
    expect(rawRow.length).toBe(headers.length);
    expect(rawRow.at(-1)).toBe("2026-12-02");
  }
  expect(
    workbook.getWorksheet("Resumen")!.getColumn(1).values.join(" "),
  ).not.toMatch(/Saldo/);
});
