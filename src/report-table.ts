import type { Book, EntryView } from "./types";
import { dateLabel, money } from "./money";
import { kindLabels, sign } from "./domain";
import type { ReportOptions } from "./report-model";

export function reportProvenance(book: Book, options: ReportOptions) {
  const names = new Map(book.boxes.map(({ id, name }) => [id, name]));
  const selected = options.boxIds?.length ? new Set(options.boxIds) : null;
  return (entry: EntryView) => {
    const boxIds = selected
      ? entry.boxes.filter((id) => selected.has(id))
      : entry.boxes;
    if (!boxIds.length) return "Fondo general";
    return (
      boxIds
        .map((id) => {
          const name = names.get(id) ?? id;
          const allocation = options.breakdown
            ? entry.allocations.find(({ box_id }) => box_id === id)
            : undefined;
          return allocation ? `${name}: ${money(allocation.cents)}` : name;
        })
        .join(" + ") + (entry.pending ? " · Sin desglose" : "")
    );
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

export interface ReportColumn {
  label: string;
  money?: true;
  inflow?: true;
  xlsxWidth?: number;
}

function table<T extends string | number>(
  columns: ReportColumn[],
  widths: number[],
  rows: Iterable<T[]>,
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

export function reportTable<T extends string | number>(
  book: Book,
  o: ReportOptions,
  formatAmount: (cents: string | bigint | null) => T,
  referenceBalance: boolean,
  provenance = reportProvenance(book, o),
) {
  const c = reportColumns;
  const showBalance = !o.partial && !o.hide_balance;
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
        ...(showBalance ? [c.dayClosing] : []),
      ],
      showBalance ? [24, 19, 19, 19, 19] : [28, 24, 24, 24],
      [...book.days]
        .reverse()
        .map((d) => [
          dateLabel(d.date),
          formatAmount(d.income_cents),
          formatDebit(d.outgoing_cents),
          formatAmount(d.adjustment_cents),
          ...(showBalance ? [formatAmount(d.closing_cents)] : []),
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
  const balance = o.hide_balance
    ? null
    : !o.partial
      ? o.corrected
        ? c.reference
        : c.balance
      : referenceBalance
        ? c.reference
        : null;
  function* detailedRows() {
    const dates = new Map<string, string>();
    const dateOptions = {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    } as const;
    for (const e of book.entries) {
      let date = dates.get(e.date);
      if (date === undefined) {
        date = dateLabel(e.date, dateOptions);
        dates.set(e.date, date);
      }
      const direction = sign(e.kind);
      yield [
        date,
        `${e.concept}\n${e.voided ? `Anulado (${money(e.cents)}) · ` : ""}${kindLabels[e.kind]}${e.category ? ` · ${e.category}` : ""}${o.corrected && e.correction_date ? " · Compensado el " + dateLabel(e.correction_date) : ""}${o.notes && e.notes ? `\n${e.notes}` : ""}`,
        ...(o.hide_provenance ? [] : [provenance(e)]),
        !e.voided && direction < 0 ? formatDebit(e.query_cents) : "—",
        !e.voided && direction > 0 ? formatAmount(e.query_cents) : "—",
        ...(balance ? [formatAmount(e.balance_cents)] : []),
      ];
    }
  }
  return table(
    [
      c.date,
      c.concept,
      ...(o.hide_provenance ? [] : [c.provenance]),
      c.debit,
      c.credit,
      ...(balance ? [balance] : []),
    ],
    o.hide_provenance
      ? balance
        ? [15, 40, 15, 15, 15]
        : [16, 48, 18, 18]
      : balance
        ? [12, 27, 19, 14, 14, 14]
        : [12, 32, 24, 16, 16],
    detailedRows(),
  );
}

export function isAggregateReport(options: ReportOptions): boolean {
  return (
    options.kind === "daily" ||
    options.kind === "monthly" ||
    options.kind === "boxes"
  );
}
