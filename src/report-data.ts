import type { Book, EntryView } from "./types";
import type { ComparisonDocument } from "./comparison-model";
import type { Alignment, Font, Style } from "exceljs";
import { dateLabel, money } from "./money";
import { kindLabels, sign } from "./domain";
import { reportLabels, reportOpeningCash, type ReportOptions } from "./report-model";

function reportProvenance(book: Book, options: ReportOptions) {
  const names = new Map(book.boxes.map(({ id, name }) => [id, name]));
  const selected = options.boxIds?.length ? new Set(options.boxIds) : null;
  return (entry: EntryView) => {
    const boxIds = selected ? entry.boxes.filter((id) => selected.has(id)) : entry.boxes;
    if (!boxIds.length) return "Fondo general";
    return boxIds.map((id) => {
      const name = names.get(id) ?? id;
      const allocation = options.breakdown
        ? entry.allocations.find(({ box_id }) => box_id === id)
        : undefined;
      return allocation ? `${name}: ${money(allocation.cents)}` : name;
    }).join(" + ") + (entry.pending ? " · Sin desglose" : "");
  };
}

const reportColumns = {
  date: { label: "Fecha", xlsxWidth: 14 },
  month: { label: "Mes", xlsxWidth: 24 },
  concept: { label: "Concepto", xlsxWidth: 36 },
  provenance: { label: "Procedencia", xlsxWidth: 26 },
  debit: { label: "Debe", money: true },
  credit: { label: "Haber", money: true, inflow: true },
  balance: { label: "Saldo", money: true },
  reference: { label: "Saldo real (referencia)", money: true },
  dayClosing: { label: "Saldo real al cierre", money: true },
  income: { label: "Entradas", money: true, inflow: true },
  outgoing: { label: "Salidas", money: true },
  adjustment: { label: "Ajustes", money: true },
  box: { label: "Caja de venta", xlsxWidth: 28 },
  attributed: { label: "Recaudación atribuida", money: true, inflow: true },
  pending: { label: "Agrupaciones pendientes" },
} satisfies Record<string, ReportColumn>;

interface ReportColumn {
  label: string;
  money?: true;
  inflow?: true;
  xlsxWidth?: number;
}

function table<T extends string | number>(
  columns: ReportColumn[], widths: number[], rows: Iterable<T[]>,
) {
  return {
    columns,
    headers: columns.map((column) => column.label),
    rows,
    widths,
    moneyColumns: columns.flatMap((column, index) =>
      column.money ? [index] : [],
    ),
  };
}

export function reportRows(
  book: Book,
  o: ReportOptions,
  referenceBalance = false,
) {
  const prepared = reportTable(book, o, money, referenceBalance);
  return { ...prepared, rows: Array.from(prepared.rows) };
}

function reportTable<T extends string | number>(
  book: Book,
  o: ReportOptions,
  formatAmount: (cents: string | bigint | null) => T,
  referenceBalance: boolean,
  provenance = reportProvenance(book, o),
) {
  const c = reportColumns;
  const formatDebit = (cents: string | null) => {
    if (cents === null) return formatAmount(null);
    const amount = BigInt(cents);
    return formatAmount(amount < 0n ? amount : -amount);
  };
  if (o.kind === "boxes")
    return table(
      [c.box, c.attributed, c.pending],
      [40, 30, 30],
      book.box_totals.map((b) => [
        b.name,
        formatAmount(b.attributed_cents),
        String(b.pending_count),
      ]),
    );
  if (o.kind === "daily")
    return table(
      [
        c.date,
        c.income,
        c.outgoing,
        c.adjustment,
        ...(!o.partial ? [c.dayClosing] : []),
      ],
      o.partial ? [28, 24, 24, 24] : [24, 19, 19, 19, 19],
      [...book.days]
        .reverse()
        .map((d) => [
          dateLabel(d.date),
          formatAmount(d.income_cents),
          formatDebit(d.outgoing_cents),
          formatAmount(d.adjustment_cents),
          ...(!o.partial ? [formatAmount(d.closing_cents)] : []),
        ]),
    );
  if (o.kind === "monthly")
    return table(
      [c.month, c.income, c.outgoing, c.adjustment],
      [31, 23, 23, 23],
      book.months.map((m) => [
        dateLabel(`${m.month}-01`, { month: "long", year: "numeric" }),
        formatAmount(m.income_cents),
        formatDebit(m.outgoing_cents),
        formatAmount(m.adjustment_cents),
      ]),
    );
  const balance = !o.partial
    ? c.balance
    : referenceBalance
      ? c.reference
      : null;
  function* detailedRows() {
    const dates = new Map<string, string>();
    const dateOptions = { day: "2-digit", month: "2-digit", year: "numeric" } as const;
    for (const e of book.entries) {
      let date = dates.get(e.date);
      if (date === undefined) {
        date = dateLabel(e.date, dateOptions);
        dates.set(e.date, date);
      }
      const direction = sign(e.kind);
      yield [
        date,
        `${e.concept}\n${e.voided ? `Anulado (${money(e.cents)}) · ` : ""}${kindLabels[e.kind]}${e.category ? ` · ${e.category}` : ""}${o.notes && e.notes ? `\n${e.notes}` : ""}`,
        provenance(e),
        !e.voided && direction < 0 ? formatDebit(e.query_cents) : "—",
        !e.voided && direction > 0 ? formatAmount(e.query_cents) : "—",
        ...(balance ? [formatAmount(e.balance_cents)] : []),
      ];
    }
  }
  return table(
    [c.date, c.concept, c.provenance, c.debit, c.credit, ...(balance ? [balance] : [])],
    balance ? [12, 27, 19, 14, 14, 14] : [12, 32, 24, 16, 16],
    detailedRows(),
  );
}
export function csvCell(value: string): string {
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function generateCsv(book: Book, options: ReportOptions): Uint8Array {
  const t = reportRows(book, options);
  const opening = reportOpeningCash(book, options);
  return new TextEncoder().encode(
    "\uFEFF" +
      [
        ["Negocio", book.settings?.business ?? ""],
        ["Informe", reportLabels[options.kind]],
        ["Alcance", options.scope],
        ["Generado", book.generated_at],
        [
          "Aviso",
          options.partial
            ? "INFORME PARCIAL: los totales no representan el efectivo disponible del fondo general."
            : "Libro completo del fondo general",
        ],
        ...(opening ? [
          ["Efectivo de apertura", opening.amount],
          ["Fecha de apertura", opening.date],
        ] : []),
        [],
        t.headers,
        ...t.rows,
      ]
        .map((row) => row.map(csvCell).join(";"))
        .join("\r\n"),
  );
}
// Excel retains 15 significant decimal digits, less than JS's safe-integer range.
// Keep two-decimal monetary amounts exact even after Excel recalculates/saves them.
const EXCEL_MAX_CENTS = 999_999_999_999_999n;
const EXCEL_CURRENCY = '#,##0.00 "€";[Red]-#,##0.00 "€"';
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
  const style = negative ? negativeCurrency : column.inflow ? incomeCurrency : neutralCurrency;
  return numeric ? style.number : style.text;
}

export function spreadsheetAmount(value: string | bigint | null): number | string {
  if (value === null) return money(null);
  const cents = BigInt(value);
  return cents > EXCEL_MAX_CENTS || cents < -EXCEL_MAX_CENTS
    ? money(cents) : Number(cents) / 100;
}
export async function generateComparisonData(data: ComparisonDocument, format: "csv" | "xlsx") {
  const info = [["Comparación de periodos", data.business], ["Periodo A", data.first], ["Periodo B", data.second]];
  const headers = ["Indicador", "Periodo A", "Periodo B", "Diferencia", "Variación"];
  if (format === "csv") {
    const rows = data.rows.map((row) => [row.label, money(row.first), money(row.second), money(row.difference), row.variation]);
    return new TextEncoder().encode("\uFEFF" + [...info, headers, ...rows].map((r) => r.map(csvCell).join(";")).join("\r\n"));
  }
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Comparación");
  sheet.columns = [{ width: 52 }, { width: 30 }, { width: 30 }, { width: 24 }, { width: 20 }];
  sheet.addRows(info);
  sheet.addRow(headers).font = { bold: true };
  for (const row of data.rows) {
    const output = sheet.addRow([row.label, ...[row.first, row.second, row.difference].map(spreadsheetAmount), row.variation]);
    for (const column of [2, 3, 4]) output.getCell(column).numFmt = EXCEL_CURRENCY;
  }
  sheet.views = [{ state: "frozen", ySplit: 4 }];
  return new Uint8Array(await workbook.xlsx.writeBuffer());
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
    options.partial && !["daily", "monthly", "boxes"].includes(options.kind);
  const provenance = reportProvenance(book, options);
  const t = reportTable(book, options, spreadsheetAmount, referenceBalances, provenance);
  const opening = reportOpeningCash(book, options);
  sample?.("rows");
  sheet.addRow([reportLabels[options.kind], book.settings?.business]);
  sheet.addRow([options.scope]);
  sheet.addRow([
    options.partial
      ? "INFORME PARCIAL · No representa el saldo disponible" +
        (referenceBalances
          ? ". El saldo de cada fila es el real del libro, no un acumulado de la selección."
          : "")
      : "Libro del fondo general",
  ]);
  if (options.partial) {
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
  const rawStyles = [
    plainCell, plainCell, plainCell, plainCell, plainCell, rawAmount,
    plainCell, plainCell, plainCell, plainCell, plainCell, plainCell,
    rawCurrency, plainCell, rawCurrency,
  ];
  raw.columns = rawStyles.map((style, index) => ({
    style,
    width: index === 3 ? 45 : index === 8 ? 50 : 25,
  }));
  raw.addRow([
    "ID",
    "Fecha",
    "Clase",
    "Concepto",
    "Importe céntimos",
    "Importe euros",
    "Procedencia",
    "Categoría",
    "Observaciones",
    "Importe atribuible céntimos",
    "Saldo real céntimos",
    "Efecto fondo céntimos",
    "Efecto fondo euros",
    "Estado",
    "Saldo real euros",
  ]);
  for (const e of book.entries) {
    const effect = e.voided ? 0n : BigInt(e.cents) * BigInt(sign(e.kind));
    const row = raw.addRow([
      e.id,
      e.date,
      kindLabels[e.kind],
      e.concept,
      e.cents,
      Number(e.cents) / 100,
      provenance(e),
      e.category,
      options.notes ? e.notes : "",
      e.query_cents ?? "Pendiente",
      e.balance_cents,
      effect.toString(),
      spreadsheetAmount(effect),
      e.voided ? "Anulado" : "Activo",
      spreadsheetAmount(e.balance_cents),
    ]);
    row.eachCell((cell, column) => { cell.style = rawStyles[column - 1]; });
  }
  raw.views = [{ state: "frozen", ySplit: 1 }];
  raw.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, raw.rowCount), column: 15 },
  };
  const summary = workbook.addWorksheet("Resumen");
  summary.addRow(["Nexora", book.settings?.business ?? ""]);
  summary.addRow(["Informe", reportLabels[options.kind]]);
  summary.addRow(["Alcance", options.scope]);
  summary.addRow(["Movimientos", book.entries.length]);
  summary.addRow([
    "Aviso",
    options.partial
      ? "Informe parcial: no representa el efectivo disponible"
      : "Libro del fondo general",
  ]);
  if (opening) summary.addRow(["Fecha de apertura", opening.date]);
  for (const [label, cents] of [
    ...(opening ? [
      ["Saldo inicial del periodo", book.totals.opening_cents],
      ["Efectivo de apertura", opening.cents],
    ] : []),
    ["Entradas", book.totals.query_income_cents],
    ["Salidas", (-BigInt(book.totals.query_outgoing_cents)).toString()],
    ["Ajustes", book.totals.query_adjustment_cents],
    ...(!options.partial
      ? [
          ...(!opening ? [["Saldo inicial del periodo", book.totals.opening_cents]] : []),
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
