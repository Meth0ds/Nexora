import { money } from "./money";
import {
  reportLabels,
  reportOpeningCash,
  reportScopeLabel,
  type ReportOptions,
} from "./report-model";
import { isAggregateReport, reportTable } from "./report-table";
import type { Book } from "./types";

const CSV_BLOCK_CHARS = 64 * 1024;

export function csvCell(value: string): string {
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export const encodeCsvRow = (row: string[]) => row.map(csvCell).join(";");
function csvPreamble(book: Book, options: ReportOptions, headers: string[]) {
  const opening = reportOpeningCash(book, options);
  return (
    "\uFEFF" +
    [
      ["Negocio", book.settings?.business ?? ""],
      ["Informe", reportLabels[options.kind]],
      ["Alcance", reportScopeLabel(book, options)],
      ["Generado", book.generated_at],
      [
        "Aviso",
        options.partial
          ? "INFORME PARCIAL: los totales no representan el efectivo disponible del fondo general."
          : "Libro completo del fondo general",
      ],
      ...(opening
        ? [
            ["Efectivo de apertura", opening.amount],
            ["Fecha de apertura", opening.date],
          ]
        : []),
      [],
      headers,
    ]
      .map(encodeCsvRow)
      .join("\r\n")
  );
}

export function generateCsv(book: Book, options: ReportOptions): Uint8Array {
  const t = reportTable(book, options, money, false);
  const encoder = new TextEncoder();
  let pending = csvPreamble(book, options, t.headers);
  const blocks: Uint8Array[] = [];
  let length = 0;
  for (const row of t.rows) {
    pending += "\r\n" + encodeCsvRow(row);
    if (pending.length >= CSV_BLOCK_CHARS) {
      const block = encoder.encode(pending);
      blocks.push(block);
      length += block.length;
      pending = "";
    }
  }
  const tail = encoder.encode(pending);
  if (!blocks.length) return tail;
  const result = new Uint8Array(length + tail.length);
  let offset = 0;
  for (const block of blocks) {
    result.set(block, offset);
    offset += block.length;
  }
  result.set(tail, offset);
  return result;
}
export async function* pagedCsv(
  summary: Book,
  options: ReportOptions,
  chunks: number,
  read: (index: number) => Promise<Book["entries"]>,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const header = reportTable(summary, options, money, false);
  const encoder = new TextEncoder();
  let pending = csvPreamble(summary, options, header.headers);
  const aggregated = isAggregateReport(options);
  const count = aggregated ? 1 : chunks;
  for (let index = 0; index < count; index++) {
    const table = aggregated
      ? header
      : reportTable(
          { ...summary, entries: await read(index) },
          options,
          money,
          false,
        );
    for (const row of table.rows) {
      pending += "\r\n" + encodeCsvRow(row);
      if (pending.length >= CSV_BLOCK_CHARS) {
        yield encoder.encode(pending);
        pending = "";
      }
    }
  }
  if (pending) yield encoder.encode(pending);
}
