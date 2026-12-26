import type { ComparisonDocument } from "./comparison-model";
import { money } from "./money";
import { encodeCsvRow } from "./report-csv";
import { spreadsheetAmount } from "./report-workbook";
import { EXCEL_CURRENCY } from "./report-xlsx";

export async function generateComparisonData(
  data: ComparisonDocument,
  format: "csv" | "xlsx",
) {
  const info = [
    ["Comparación de periodos", data.business],
    ["Perspectiva y fecha de cálculo", data.perspective],
    ["Periodo A", data.first],
    ["Periodo B", data.second],
  ];
  const headers = [
    "Indicador",
    "Periodo A",
    "Periodo B",
    "Diferencia",
    "Variación",
  ];
  if (format === "csv") {
    const rows = data.rows.map((row) => [
      row.label,
      money(row.first),
      money(row.second),
      money(row.difference),
      row.variation,
    ]);
    return new TextEncoder().encode(
      "\uFEFF" + [...info, headers, ...rows].map(encodeCsvRow).join("\r\n"),
    );
  }
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Comparación");
  sheet.columns = [
    { width: 52 },
    { width: 30 },
    { width: 30 },
    { width: 24 },
    { width: 20 },
  ];
  sheet.addRows(info);
  sheet.addRow(headers).font = { bold: true };
  for (const row of data.rows) {
    const output = sheet.addRow([
      row.label,
      ...[row.first, row.second, row.difference].map(spreadsheetAmount),
      row.variation,
    ]);
    for (const column of [2, 3, 4])
      output.getCell(column).numFmt = EXCEL_CURRENCY;
  }
  sheet.views = [{ state: "frozen", ySplit: info.length + 1 }];
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
