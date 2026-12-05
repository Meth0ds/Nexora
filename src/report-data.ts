import type { Book, EntryView } from "./types";
import { dateLabel, debitMoney, money } from "./money";
import { kindLabels, sign } from "./domain";
import { reportLabels, reportOpeningCash, type ReportOptions } from "./report-model";

function provenance(book: Book, entry: EntryView, options: ReportOptions) {
  const selected = options.boxIds;
  const boxIds = selected?.length
    ? entry.boxes.filter((id) => selected.includes(id))
    : entry.boxes;
  if (!boxIds.length) return "Fondo general";
  return (
    boxIds.map((id) => {
      const name = book.boxes.find((box) => box.id === id)?.name ?? id;
      const allocation = entry.allocations.find((value) => value.box_id === id);
      return options.breakdown && allocation
        ? `${name}: ${money(allocation.cents)}`
        : name;
    }).join(" + ") + (entry.pending ? " · Sin desglose" : "")
  );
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

function table(columns: ReportColumn[], widths: number[], rows: string[][]) {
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
  const c = reportColumns;
  if (o.kind === "boxes")
    return table(
      [c.box, c.attributed, c.pending],
      [40, 30, 30],
      book.box_totals.map((b) => [
        b.name,
        money(b.attributed_cents),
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
          money(d.income_cents),
          debitMoney(d.outgoing_cents),
          money(d.adjustment_cents),
          ...(!o.partial ? [money(d.closing_cents)] : []),
        ]),
    );
  if (o.kind === "monthly")
    return table(
      [c.month, c.income, c.outgoing, c.adjustment],
      [31, 23, 23, 23],
      book.months.map((m) => [
        dateLabel(`${m.month}-01`, { month: "long", year: "numeric" }),
        money(m.income_cents),
        debitMoney(m.outgoing_cents),
        money(m.adjustment_cents),
      ]),
    );
  const balance = !o.partial
    ? c.balance
    : referenceBalance
      ? c.reference
      : null;
  return table(
    [
      c.date,
      c.concept,
      c.provenance,
      c.debit,
      c.credit,
      ...(balance ? [balance] : []),
    ],
    balance ? [12, 27, 19, 14, 14, 14] : [12, 32, 24, 16, 16],
    book.entries.map((e) => [
      dateLabel(e.date, { day: "2-digit", month: "2-digit", year: "numeric" }),
      `${e.concept}\n${e.voided ? `Anulado (${money(e.cents)}) · ` : ""}${kindLabels[e.kind]}${e.category ? ` · ${e.category}` : ""}${o.notes && e.notes ? `\n${e.notes}` : ""}`,
      provenance(book, e, o),
      !e.voided && sign(e.kind) < 0 ? debitMoney(e.query_cents) : "—",
      !e.voided && sign(e.kind) > 0 ? money(e.query_cents) : "—",
      ...(balance ? [money(e.balance_cents)] : []),
    ]),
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
export function excelMoney(value: string): number | string {
  if (!/^[−-]?[0-9.]+,[0-9]{2} €$/.test(value)) return value;
  const cents = BigInt(
    value
      .replaceAll(".", "")
      .replace(",", "")
      .replace(" €", "")
      .replace("−", "-"),
  );
  return cents > EXCEL_MAX_CENTS || cents < -EXCEL_MAX_CENTS
    ? value
    : Number(cents) / 100;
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
  const t = reportRows(book, options, referenceBalances);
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
      excelMoney(money(book.totals.opening_cents)),
      "Saldo final",
      excelMoney(money(book.totals.closing_cents)),
    ]);
    balances.font = { bold: true };
    for (const index of [2, 4]) {
      balances.getCell(index).numFmt = '#,##0.00 "€";[Red]-#,##0.00 "€"';
    }
  }
  if (opening) {
    const openingRow = sheet.addRow([
      "Efectivo de apertura",
      excelMoney(opening.amount),
      "Fecha de apertura",
      opening.date,
    ]);
    openingRow.height = 32;
    openingRow.getCell(2).numFmt = '#,##0.00 "€";[Red]-#,##0.00 "€"';
  }
  const headers = sheet.addRow(t.headers);
  t.rows.forEach((row) => {
    const line = sheet.addRow(
      row.map((value, index) =>
        t.moneyColumns.includes(index) ? excelMoney(value) : value,
      ),
    );
    row.forEach((value, index) => {
      if (!t.moneyColumns.includes(index)) return;
      const cell = line.getCell(index + 1);
      cell.numFmt = '#,##0.00 "€";[Red]-#,##0.00 "€"';
      cell.alignment = { horizontal: "right", vertical: "top", wrapText: true };
      if (/^[−-]/.test(value)) cell.font = { color: { argb: "FFAF3232" } };
      else if (t.columns[index].inflow)
        cell.font = { color: { argb: "FF20645B" } };
    });
  });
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
  sheet.eachRow((row) => {
    row.alignment = { vertical: "top", wrapText: true };
    row.eachCell((cell) => {
      if (typeof cell.value === "number")
        cell.alignment = { ...cell.alignment, horizontal: "right" };
    });
  });
  const raw = workbook.addWorksheet("Movimientos");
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
  book.entries.forEach((e) =>
    raw.addRow([
      e.id,
      e.date,
      kindLabels[e.kind],
      e.concept,
      e.cents,
      Number(e.cents) / 100,
      provenance(book, e, options),
      e.category,
      options.notes ? e.notes : "",
      e.query_cents ?? "Pendiente",
      e.balance_cents,
      (e.voided ? 0n : BigInt(e.cents) * BigInt(sign(e.kind))).toString(),
      excelMoney(money(e.voided ? 0n : BigInt(e.cents) * BigInt(sign(e.kind)))),
      e.voided ? "Anulado" : "Activo",
      excelMoney(money(e.balance_cents)),
    ]),
  );
  raw.getColumn(6).numFmt = "#,##0.00";
  raw.getColumn(13).numFmt = '#,##0.00 "€";[Red]-#,##0.00 "€"';
  raw.getColumn(15).numFmt = '#,##0.00 "€";[Red]-#,##0.00 "€"';
  raw.views = [{ state: "frozen", ySplit: 1 }];
  raw.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, raw.rowCount), column: 15 },
  };
  raw.columns.forEach((c) => {
    c.width = 25;
  });
  raw.getColumn(4).width = 45;
  raw.getColumn(9).width = 50;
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
    const row = summary.addRow([label, excelMoney(money(cents))]);
    row.getCell(2).numFmt = '#,##0.00 "€";[Red]-#,##0.00 "€"';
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
