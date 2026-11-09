import {
  Document,
  Page,
  Text,
  View,
  Font,
  StyleSheet,
  pdf,
} from "@react-pdf/renderer";
import { Buffer } from "buffer";
if (!("Buffer" in globalThis)) Object.assign(globalThis, { Buffer });
const regular = "/fonts/inter-latin-400-normal.woff";
const bold = "/fonts/inter-latin-600-normal.woff";
import type { Book, EntryView } from "./types";
import { dateLabel, debitMoney, isNegative, money } from "./money";
import { kindLabels, sign } from "./domain";
Font.register({
  family: "Inter",
  fonts: [
    { src: regular, fontWeight: 400 },
    { src: bold, fontWeight: 600 },
  ],
});
Font.registerHyphenationCallback((word) => [word]);
export type ReportKind =
  "detailed" | "daily" | "monthly" | "boxes" | "outgoing" | "income" | "custom";
export const reportLabels: Record<ReportKind, string> = {
  detailed: "Libro detallado",
  daily: "Resumen diario",
  monthly: "Resumen mensual",
  boxes: "Recaudación por caja",
  outgoing: "Gastos y otras salidas",
  income: "Entradas de efectivo",
  custom: "Selección personalizada",
};
export interface ReportOptions {
  kind: ReportKind;
  paper: "A4" | "A3";
  landscape: boolean;
  corporate: boolean;
  notes: boolean;
  breakdown: boolean;
  partial: boolean;
  scope: string;
}
const styles = StyleSheet.create({
  page: {
    fontFamily: "Inter",
    fontSize: 8,
    color: "#222222",
    paddingTop: 124,
    paddingBottom: 50,
    paddingHorizontal: 30,
  },
  header: {
    position: "absolute",
    top: 23,
    left: 30,
    right: 30,
    height: 76,
  },
  heading: { textAlign: "left" },
  title: { fontSize: 13, fontWeight: 600, marginBottom: 5 },
  business: { fontSize: 10, marginBottom: 5 },
  scope: { fontSize: 7, color: "#555555", lineHeight: 1.3 },
  row: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderBottomColor: "#dddddd",
    paddingVertical: 6,
  },
  cell: { paddingHorizontal: 5, lineHeight: 1.35, fontSize: 8 },
  negative: { color: "#222222" },
  positive: { color: "#222222" },
  tableHead: {
    position: "absolute",
    top: 102,
    left: 30,
    right: 30,
    flexDirection: "row",
    paddingVertical: 6,
    borderBottomWidth: 0.75,
    borderBottomColor: "#555555",
    fontSize: 7,
    fontWeight: 600,
  },
  footer: {
    position: "absolute",
    bottom: 23,
    left: 30,
    right: 30,
    flexDirection: "row",
    justifyContent: "space-between",
    fontSize: 6.5,
    color: "#555555",
    borderTopWidth: 0.5,
    borderTopColor: "#dddddd",
    paddingTop: 8,
  },
  sub: { fontSize: 6.5, color: "#526572", marginTop: 3 },
  totals: {
    paddingVertical: 10,
    paddingHorizontal: 5,
    marginTop: 14,
    borderTopWidth: 0.75,
    borderTopColor: "#555555",
  },
  totalLine: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  notice: {
    fontSize: 7,
    color: "#555555",
    lineHeight: 1.4,
    marginTop: 12,
  },
  opening: {
    paddingVertical: 8,
    paddingHorizontal: 5,
    marginBottom: 4,
    fontWeight: 600,
  },
  day: {
    backgroundColor: "#f4f8fa",
    padding: 8,
    fontWeight: 600,
    marginTop: 12,
  },
});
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
export function ReportDocument({
  book,
  options: o,
}: {
  book: Book;
  options: ReportOptions;
}) {
  const table = reportRows(book, { ...o, notes: false });
  const detailed = !["daily", "monthly", "boxes"].includes(o.kind);
  return (
    <Document
      title={reportLabels[o.kind]}
      author={book.settings?.business ?? ""}
      subject={o.scope}
    >
      <Page
        size={o.paper}
        orientation={o.landscape ? "landscape" : "portrait"}
        style={styles.page}
        wrap
      >
        <View style={styles.header} fixed>
          <View style={styles.heading}>
            <Text style={styles.title}>{reportLabels[o.kind]}</Text>
            <Text style={styles.business}>{book.settings?.business}</Text>
            <Text style={styles.scope}>{o.scope}</Text>
          </View>
        </View>
        <View style={styles.tableHead} fixed>
          {table.headers.map((h, i) => (
            <Text
              key={h}
              style={{
                width: `${table.widths[i]}%`,
                paddingHorizontal: 5,
                textAlign: table.moneyColumns.includes(i) ? "right" : "left",
              }}
            >
              {h}
            </Text>
          ))}
        </View>
        {!o.partial && o.kind === "detailed" && (
          <View style={styles.opening}>
            <Text>
              Saldo al inicio del periodo: {money(book.totals.opening_cents)}
            </Text>
          </View>
        )}
        {table.rows.length ? (
          table.rows.map((row, index) => (
            <View key={index}>
              <View style={styles.row} wrap={false}>
                {row.map((cell, i) => {
                  const entry = detailed ? book.entries[index] : undefined;
                  const debit = !!entry && i === 3 && sign(entry.kind) < 0;
                  const credit = !!entry && i === 4 && sign(entry.kind) > 0;
                  const negativeBalance =
                    !!entry &&
                    !o.partial &&
                    i === 5 &&
                    isNegative(entry.balance_cents);
                  return (
                    <Text
                      key={i}
                      style={[
                        styles.cell,
                        {
                          width: `${table.widths[i]}%`,
                          textAlign: table.moneyColumns.includes(i)
                            ? "right"
                            : "left",
                        },
                        debit || negativeBalance
                          ? styles.negative
                          : credit
                            ? styles.positive
                            : {},
                      ]}
                    >
                      {cell}
                    </Text>
                  );
                })}
              </View>
              {detailed && o.notes && book.entries[index]?.notes && (
                <Text
                  style={{
                    fontSize: 7,
                    lineHeight: 1.4,
                    padding: 8,
                    color: "#555555",
                  }}
                >
                  Observaciones: {book.entries[index].notes}
                </Text>
              )}
            </View>
          ))
        ) : (
          <Text style={{ padding: 20, color: "#555555" }}>
            No hay movimientos en este alcance.
          </Text>
        )}
        <View style={styles.totals} wrap={false}>
          <Text style={{ fontWeight: 600, marginBottom: 10 }}>
            {o.partial
              ? "Totales de la selección o consulta"
              : "Totales del periodo"}
          </Text>
          {[
            ["Entradas", book.totals.query_income_cents],
            ["Salidas", book.totals.query_outgoing_cents],
            ["Ajustes", book.totals.query_adjustment_cents],
            ...(!o.partial
              ? [["Saldo real al final del periodo", book.totals.closing_cents]]
              : []),
          ].map(([label, value]) => (
            <View key={label} style={styles.totalLine}>
              <Text>{label}</Text>
              <Text style={isNegative(value) ? styles.negative : {}}>
                {label === "Salidas" ? debitMoney(value) : money(value)}
              </Text>
            </View>
          ))}
        </View>
        {o.partial && (
          <Text style={styles.notice}>
            INFORME PARCIAL. Los totales corresponden exclusivamente a los
            registros incluidos y no representan el efectivo disponible del
            fondo general. Se omite el saldo acumulado para evitar una
            continuidad ficticia.
          </Text>
        )}
        {book.totals.pending_count > 0 && (
          <Text style={styles.notice}>
            {book.totals.pending_count} agrupaciones sin desglose. El importe
            conjunto se contabiliza una sola vez. Los importes individuales
            pendientes no se reparten entre las cajas.
          </Text>
        )}
        <View style={styles.footer} fixed>
          <Text>
            Generado: {new Date(book.generated_at).toLocaleString("es-ES")}
          </Text>
          <Text
            render={({ pageNumber, totalPages }) =>
              `Página ${pageNumber} de ${totalPages}`
            }
          />
        </View>
      </Page>
    </Document>
  );
}
export async function generatePdf(
  book: Book,
  options: ReportOptions,
): Promise<Blob> {
  return pdf(<ReportDocument book={book} options={options} />).toBlob();
}
export function csvCell(value: string): string {
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function generateCsv(book: Book, options: ReportOptions): Uint8Array {
  const t = reportRows(book, options);
  return new TextEncoder().encode(
    "\uFEFF" +
      [t.headers, ...t.rows]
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
  const ExcelJS = await import("exceljs");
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
      e.notes,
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
