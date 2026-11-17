import type { Book, EntryView } from "./types";
import { dateLabel, debitMoney, money } from "./money";
import { kindLabels, sign } from "./domain";
import { reportLabels, type ReportOptions } from "./report-model";

export function provenance(book: Book, e: EntryView, breakdown = false) {
  return e.boxes.length
    ? e.boxes
        .map((id) => {
          const name = book.boxes.find((b) => b.id === id)?.name ?? id;
          const allocation = e.allocations.find((a) => a.box_id === id);
          return breakdown && allocation
            ? `${name}: ${money(allocation.cents)}`
            : name;
        })
        .join(" + ") + (e.pending ? " · Sin desglose" : "")
    : "Fondo general";
}
export function reportRows(
  book: Book,
  o: ReportOptions,
): {
  headers: string[];
  rows: string[][];
  widths: number[];
  moneyColumns: number[];
} {
  if (o.kind === "boxes")
    return {
      headers: [
        "Caja de venta",
        "Recaudación atribuida",
        "Agrupaciones pendientes",
      ],
      widths: [40, 30, 30],
      moneyColumns: [1],
      rows: book.box_totals.map((b) => [
        b.name,
        money(b.attributed_cents),
        String(b.pending_count),
      ]),
    };
  if (o.kind === "daily")
    return {
      headers: o.partial
        ? ["Fecha", "Entradas", "Salidas", "Ajustes"]
        : ["Fecha", "Entradas", "Salidas", "Ajustes", "Saldo real al cierre"],
      widths: o.partial ? [28, 24, 24, 24] : [24, 19, 19, 19, 19],
      moneyColumns: o.partial ? [1, 2, 3] : [1, 2, 3, 4],
      rows: [...book.days]
        .reverse()
        .map((d) => [
          dateLabel(d.date),
          money(d.income_cents),
          debitMoney(d.outgoing_cents),
          money(d.adjustment_cents),
          ...(!o.partial ? [money(d.closing_cents)] : []),
        ]),
    };
  if (o.kind === "monthly")
    return {
      headers: ["Mes", "Entradas", "Salidas", "Ajustes"],
      widths: [31, 23, 23, 23],
      moneyColumns: [1, 2, 3],
      rows: book.months.map((m) => [
        dateLabel(`${m.month}-01`, { month: "long", year: "numeric" }),
        money(m.income_cents),
        debitMoney(m.outgoing_cents),
        money(m.adjustment_cents),
      ]),
    };
  return {
    headers: [
      "Fecha",
      "Concepto",
      "Procedencia",
      "Debe",
      "Haber",
      ...(!o.partial ? ["Saldo"] : []),
    ],
    widths: o.partial ? [12, 32, 24, 16, 16] : [12, 27, 19, 14, 14, 14],
    moneyColumns: o.partial ? [3, 4] : [3, 4, 5],
    rows: book.entries.map((e) => [
      dateLabel(e.date, { day: "2-digit", month: "2-digit", year: "numeric" }),
      `${e.concept}\n${e.voided ? `Anulado (${money(e.cents)}) · ` : ""}${kindLabels[e.kind]}${e.category ? ` · ${e.category}` : ""}${o.notes && e.notes ? `\n${e.notes}` : ""}`,
      provenance(book, e, o.breakdown),
      !e.voided && sign(e.kind) < 0 ? debitMoney(e.query_cents) : "—",
      !e.voided && sign(e.kind) > 0 ? money(e.query_cents) : "—",
      ...(!o.partial ? [money(e.balance_cents)] : []),
    ]),
  };
}
export function csvCell(value: string): string {
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function generateCsv(book: Book, options: ReportOptions): Uint8Array {
  const t = reportRows(book, options);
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
): Promise<Uint8Array> {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Nexora";
  workbook.created = new Date(book.generated_at);
  const sheet = workbook.addWorksheet("Informe");
  const table = reportRows(book, options);
  // A partial selection has no running balance of its own. Expose the actual
  // ledger balance as an explicitly labelled reference, never recompute it.
  const referenceBalances =
    options.partial && !["daily", "monthly", "boxes"].includes(options.kind);
  const t = referenceBalances
    ? {
        ...table,
        headers: [...table.headers, "Saldo real (referencia)"],
        rows: table.rows.map((row, index) => [
          ...row,
          money(book.entries[index].balance_cents),
        ]),
        moneyColumns: [...table.moneyColumns, table.headers.length],
      }
    : table;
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
  sheet.addRow(t.headers);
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
      else if (
        ["Haber", "Entradas", "Recaudación atribuida"].includes(
          t.headers[index],
        )
      )
        cell.font = { color: { argb: "FF20645B" } };
    });
  });
  sheet.columns = t.headers.map((h, i) => ({
    width: t.moneyColumns.includes(i)
      ? 22
      : h === "Concepto"
        ? 36
        : h === "Procedencia"
          ? 26
          : i === 0
            ? options.kind === "boxes"
              ? 28
              : options.kind === "monthly"
                ? 24
                : 14
            : 24,
  }));
  sheet.mergeCells(2, 1, 2, t.headers.length);
  sheet.mergeCells(3, 1, 3, t.headers.length);
  sheet.getRow(3).height = options.partial ? 30 : 18;
  sheet.getRow(5).height = 30;
  sheet.getRow(5).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(5).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF073B58" },
  };
  sheet.views = [{ state: "frozen", ySplit: 5 }];
  sheet.autoFilter = {
    from: { row: 5, column: 1 },
    to: { row: Math.max(5, sheet.rowCount), column: t.headers.length },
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
      provenance(book, e, true),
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
  for (const [label, cents] of [
    ["Entradas", book.totals.query_income_cents],
    ["Salidas", (-BigInt(book.totals.query_outgoing_cents)).toString()],
    ["Ajustes", book.totals.query_adjustment_cents],
    ...(!options.partial
      ? [
          ["Saldo inicial del periodo", book.totals.opening_cents],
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
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
