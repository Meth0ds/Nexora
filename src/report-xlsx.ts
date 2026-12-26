import type { Alignment, Font, Style } from "exceljs";
import {
  reportLabels,
  reportOpeningCash,
  reportScopeLabel,
  type ReportOptions,
} from "./report-model";
import {
  isAggregateReport,
  reportProvenance,
  reportTable,
  type ReportColumn,
} from "./report-table";
import { rawColumns, rawEntry, spreadsheetAmount } from "./report-workbook";
import type { Book } from "./types";

export const EXCEL_CURRENCY = '#,##0.00 "€";[Red]-#,##0.00 "€"';
const wrapText: Partial<Alignment> = { vertical: "top", wrapText: true };
const alignNumber: Partial<Alignment> = { ...wrapText, horizontal: "right" };
const wrappedCell: Partial<Style> = { alignment: wrapText };
const plainCell: Partial<Style> = {};
const rawAmount: Partial<Style> = { numFmt: "#,##0.00" };
const rawCurrency: Partial<Style> = { numFmt: EXCEL_CURRENCY };

// ExcelJS caches style serialization by identity. Reuse styles for movement rows.
function currencyStyles(font?: Partial<Font>) {
  const style = { numFmt: EXCEL_CURRENCY, ...(font && { font }) };
  return {
    text: { ...style, alignment: wrapText },
    number: { ...style, alignment: alignNumber },
  };
}
const neutralCurrency = currencyStyles();
const incomeCurrency = currencyStyles({ color: { argb: "FF20645B" } });
const negativeCurrency = currencyStyles({ color: { argb: "FFAF3232" } });

function reportCellStyle(value: string | number, column: ReportColumn) {
  if (!column.money) return wrappedCell;
  const numeric = typeof value === "number";
  const negative = numeric ? value < 0 : value.startsWith("−");
  const style = negative
    ? negativeCurrency
    : column.inflow
      ? incomeCurrency
      : neutralCurrency;
  return numeric ? style.number : style.text;
}

export async function generateXlsx(
  book: Book,
  options: ReportOptions,
  sample?: (phase: string) => void,
): Promise<Uint8Array> {
  const { default: ExcelJS } = await import("exceljs");
  sample?.("load");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Nexora";
  workbook.created = new Date(book.generated_at);
  const sheet = workbook.addWorksheet("Informe");
  // Excel adds an explicitly labelled real balance for partial movement reports.
  const referenceBalances =
    options.partial && !options.hide_balance && !isAggregateReport(options);
  const provenance = reportProvenance(book, options);
  const rawData = rawColumns(options);
  const t = reportTable(
    book,
    options,
    spreadsheetAmount,
    referenceBalances,
    provenance,
  );
  const opening = reportOpeningCash(book, options);
  sample?.("rows");
  sheet.addRow([reportLabels[options.kind], book.settings?.business]);
  sheet.addRow([reportScopeLabel(book, options)]);
  sheet.addRow([
    options.partial
      ? "INFORME PARCIAL · No representa el saldo disponible" +
        (referenceBalances
          ? ". El saldo de cada fila es el real del libro, no un acumulado de la selección."
          : "")
      : "Libro del fondo general",
  ]);
  if (options.partial || options.hide_balance) {
    sheet.addRow([]);
  } else {
    const balances = sheet.addRow([
      "Saldo inicial",
      spreadsheetAmount(book.totals.opening_cents),
      "Saldo final",
      spreadsheetAmount(book.totals.closing_cents),
    ]);
    balances.font = { bold: true };
    for (const index of [2, 4]) {
      balances.getCell(index).numFmt = EXCEL_CURRENCY;
    }
  }
  if (opening) {
    const openingRow = sheet.addRow([
      "Efectivo de apertura",
      spreadsheetAmount(opening.cents),
      "Fecha de apertura",
      opening.date,
    ]);
    openingRow.height = 32;
    openingRow.getCell(2).numFmt = EXCEL_CURRENCY;
  }
  const headers = sheet.addRow(t.headers);
  for (const values of t.rows) {
    const row = sheet.addRow(values);
    row.alignment = wrapText;
    values.forEach((value, index) => {
      row.getCell(index + 1).style = reportCellStyle(value, t.columns[index]);
    });
  }
  sheet.columns = t.columns.map((column) => ({
    width: column.money ? 22 : (column.xlsxWidth ?? 24),
  }));
  sheet.mergeCells(2, 1, 2, t.headers.length);
  sheet.mergeCells(3, 1, 3, t.headers.length);
  sheet.getRow(3).height = options.partial ? 30 : 18;
  headers.height = 30;
  headers.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headers.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF073B58" },
  };
  sheet.views = [{ state: "frozen", ySplit: headers.number }];
  sheet.autoFilter = {
    from: { row: headers.number, column: 1 },
    to: { row: sheet.rowCount, column: t.headers.length },
  };
  for (let number = 1; number <= headers.number; number++) {
    const row = sheet.getRow(number);
    if (!row.hasValues) continue;
    row.alignment = wrapText;
    row.eachCell((cell) => {
      if (typeof cell.value === "number") cell.alignment = alignNumber;
    });
  }
  const raw = workbook.addWorksheet("Movimientos");
  const rawStyles = rawData.pick([
    plainCell,
    plainCell,
    plainCell,
    plainCell,
    plainCell,
    rawAmount,
    plainCell,
    plainCell,
    plainCell,
    plainCell,
    plainCell,
    plainCell,
    rawCurrency,
    plainCell,
    rawCurrency,
    plainCell,
  ]);
  raw.columns = rawStyles.map((style, index) => ({
    style,
    width: rawData.widths[index],
  }));
  raw.addRow(rawData.headers);
  for (const e of book.entries) {
    const row = raw.addRow(rawData.pick(rawEntry(e, options, provenance)));
    row.eachCell((cell, column) => {
      cell.style = rawStyles[column - 1];
    });
  }
  raw.views = [{ state: "frozen", ySplit: 1 }];
  raw.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, raw.rowCount), column: rawData.headers.length },
  };
  const summary = workbook.addWorksheet("Resumen");
  summary.addRow(["Nexora", book.settings?.business ?? ""]);
  summary.addRow(["Informe", reportLabels[options.kind]]);
  summary.addRow(["Alcance", reportScopeLabel(book, options)]);
  summary.addRow(["Movimientos", book.entries.length]);
  summary.addRow([
    "Aviso",
    options.partial
      ? "Informe parcial: no representa el efectivo disponible"
      : "Libro del fondo general",
  ]);
  if (opening) summary.addRow(["Fecha de apertura", opening.date]);
  for (const [label, cents] of [
    ...(opening
      ? [
          ["Saldo inicial del periodo", book.totals.opening_cents],
          ["Efectivo de apertura", opening.cents],
        ]
      : []),
    ["Entradas", book.totals.query_income_cents],
    ["Salidas", (-BigInt(book.totals.query_outgoing_cents)).toString()],
    ["Ajustes", book.totals.query_adjustment_cents],
    ...(!options.partial && !options.hide_balance
      ? [
          ...(!opening
            ? [["Saldo inicial del periodo", book.totals.opening_cents]]
            : []),
          ["Saldo final del periodo", book.totals.closing_cents],
        ]
      : []),
  ]) {
    const row = summary.addRow([label, spreadsheetAmount(cents)]);
    row.getCell(2).numFmt = EXCEL_CURRENCY;
  }
  summary.columns = [{ width: 30 }, { width: 70 }];
  summary.eachRow(
    (row) => (row.alignment = { vertical: "top", wrapText: true }),
  );
  sample?.("sheets");
  const bytes = await workbook.xlsx.writeBuffer();
  sample?.("serialization");
  return new Uint8Array(bytes);
}
