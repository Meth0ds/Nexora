import { kindLabels, sign } from "./domain";
import { money } from "./money";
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
} from "./report-table";
import type { Book } from "./types";

// Excel retains 15 significant decimal digits, less than JS's safe-integer range.
// Keep two-decimal monetary amounts exact even after Excel recalculates/saves them.
const EXCEL_MAX_CENTS = 999_999_999_999_999n;
export function spreadsheetAmount(
  value: string | bigint | null,
): number | string {
  if (value === null) return money(null);
  const cents = BigInt(value);
  return cents > EXCEL_MAX_CENTS || cents < -EXCEL_MAX_CENTS
    ? money(cents)
    : Number(cents) / 100;
}
const rawHeaders = [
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
];

// Project the same columns from the headers, every row, and ExcelJS styles.
export function rawColumns(options: ReportOptions) {
  const headers = options.corrected
    ? [...rawHeaders, "Fecha de compensación"]
    : rawHeaders;
  const indices = headers.flatMap((label, index) =>
    (options.hide_balance && label.startsWith("Saldo real")) ||
    (options.hide_provenance && label === "Procedencia")
      ? []
      : [index],
  );
  return {
    headers: indices.map((index) => headers[index]),
    widths: indices.map((index) => (index === 3 ? 45 : index === 8 ? 50 : 25)),
    pick<T>(row: T[]) {
      return indices.map((index) => row[index]);
    },
  };
}

export function rawEntry(
  e: Book["entries"][number],
  options: ReportOptions,
  provenance: ReturnType<typeof reportProvenance>,
) {
  const effect = e.voided ? 0n : BigInt(e.cents) * BigInt(sign(e.kind));
  return [
    e.id,
    e.date,
    kindLabels[e.kind],
    e.concept,
    e.cents,
    Number(e.cents) / 100,
    options.hide_provenance ? "" : provenance(e),
    e.category,
    options.notes ? e.notes : "",
    e.query_cents ?? "Pendiente",
    e.balance_cents,
    effect.toString(),
    spreadsheetAmount(effect),
    e.voided ? "Anulado" : "Activo",
    spreadsheetAmount(e.balance_cents),
    e.correction_date ?? "",
  ];
}

export interface XlsxSheetPlan {
  name: string;
  widths: number[];
  preamble: (string | number)[][];
  filters: boolean;
}

export function pagedWorkbook(
  book: Book,
  options: ReportOptions,
  count: number,
  chunks: number,
  read: (index: number) => Promise<Book["entries"]>,
) {
  const opening = reportOpeningCash(book, options);
  const aggregated = isAggregateReport(options);
  const provenance = reportProvenance(book, options);
  const rawData = rawColumns(options);
  const table = (entries: Book["entries"]) =>
    reportTable(
      { ...book, entries },
      options,
      spreadsheetAmount,
      options.partial && !aggregated,
      provenance,
    );
  const base = table([]);
  const income = book.totals.query_income_cents;
  const outgoing = (-BigInt(book.totals.query_outgoing_cents)).toString();
  const adjustments = book.totals.query_adjustment_cents;
  const scope = options.partial
    ? "INFORME PARCIAL · No representa el saldo disponible" +
      (aggregated || options.hide_balance
        ? ""
        : ". El saldo de cada fila es el real del libro, no un acumulado de la selección.")
    : "Libro del fondo general";
  async function* formattedRows() {
    if (aggregated) {
      yield* base.rows;
    } else {
      for (let index = 0; index < chunks; index++)
        yield* table(await read(index)).rows;
    }
  }
  async function* sourceRows() {
    for (let index = 0; index < chunks; index++)
      for (const entry of await read(index))
        yield rawData.pick(rawEntry(entry, options, provenance));
  }
  const summary: (string | number)[][] = [
    ["Nexora", book.settings?.business ?? ""],
    ["Informe", reportLabels[options.kind]],
    ["Alcance", reportScopeLabel(book, options)],
    ["Movimientos", String(count)],
    [
      "Aviso",
      options.partial
        ? "Informe parcial: no representa el efectivo disponible"
        : "Libro del fondo general",
    ],
    ...(opening
      ? [
          ["Fecha de apertura", opening.date],
          ["Efectivo de apertura", spreadsheetAmount(opening.cents)],
        ]
      : []),
    ["Entradas", spreadsheetAmount(income)],
    ["Salidas", spreadsheetAmount(outgoing)],
    ["Ajustes", spreadsheetAmount(adjustments)],
    ...(!options.partial && !options.hide_balance
      ? [
          [
            "Saldo inicial del periodo",
            spreadsheetAmount(book.totals.opening_cents),
          ],
          [
            "Saldo final del periodo",
            spreadsheetAmount(book.totals.closing_cents),
          ],
        ]
      : []),
  ];
  return [
    {
      plan: {
        name: "Informe",
        widths: base.columns.map((column) =>
          column.money ? 22 : (column.xlsxWidth ?? 24),
        ),
        preamble: [
          [reportLabels[options.kind], book.settings?.business ?? ""],
          [reportScopeLabel(book, options)],
          [scope],
          ...(!options.partial && !options.hide_balance
            ? [["Saldo inicial", spreadsheetAmount(book.totals.opening_cents)]]
            : []),
          ...(opening
            ? [
                ["Efectivo de apertura", spreadsheetAmount(opening.cents)],
                ["Fecha de apertura", opening.date],
              ]
            : []),
          base.headers,
        ],
        filters: true,
      },
      rows: formattedRows(),
    },
    {
      plan: {
        name: "Movimientos",
        widths: rawData.widths,
        preamble: [rawData.headers],
        filters: true,
      },
      rows: sourceRows(),
    },
    {
      plan: {
        name: "Resumen",
        widths: [30, 70],
        preamble: summary,
        filters: false,
      },
      rows: [],
    },
  ] satisfies {
    plan: XlsxSheetPlan;
    rows: AsyncIterable<(string | number)[]> | (string | number)[][];
  }[];
}
