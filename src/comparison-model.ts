import type { Book, Query } from "./types";
import { dateLabel, MIN_BOOK_DATE, monthRange, today } from "./money";
import { shiftMonth } from "./query-state";

type Range = [from: string, to: string];

export function comparisonRanges(
  query: Query,
  opening: string | undefined,
  month = monthRange(),
): [Range, Range] {
  const { from, to } = query;
  const start = from || (to && opening ? opening : month.from);
  const end = to || month.to;
  const second: Range = [
    !from && start > end ? end : start,
    !to && end < start ? start : end,
  ];
  return [priorRange(second), second];
}

function priorRange([from, to]: Range): Range {
  const month = monthRange(from.slice(0, 7));
  if (month.from === from && month.to === to) {
    const previous = monthRange(shiftMonth(from, -1));
    if (previous.from >= MIN_BOOK_DATE) return [previous.from, previous.to];
  }
  const day = 86_400_000;
  const start = Date.parse(from + "T00:00:00Z");
  const end = Date.parse(to + "T00:00:00Z");
  const minimum = Date.parse(MIN_BOOK_DATE + "T00:00:00Z");
  const toDate = (time: number) =>
    new Date(Math.max(minimum, time)).toISOString().slice(0, 10);
  return [toDate(start - (end - start + day)), toDate(start - day)];
}

export interface ComparisonPeriod {
  movements?: number;
  absolute_gap?: string;
  query: Query;
  totals: Book["totals"];
  categories: Record<string, string>;
  boxes: Book["box_totals"];
}
export interface ComparisonRow {
  label: string;
  first: string;
  second: string;
  difference: string;
  variation: string;
  filter?: Partial<Query>;
  showBalanceHistory?: boolean;
}
export interface ComparisonDocument {
  business: string;
  perspective: string;
  first: string;
  second: string;
  rows: ComparisonRow[];
}

function row(
  label: string,
  a: string,
  b: string,
  filter?: ComparisonRow["filter"],
): ComparisonRow {
  const first = BigInt(a),
    difference = BigInt(b) - first;
  const denominator = first < 0n ? -first : first;
  let variation = "—";
  if (denominator !== 0n) {
    const unsigned = difference < 0n ? -difference : difference;
    const tenths = (unsigned * 1000n + denominator / 2n) / denominator;
    variation =
      (difference < 0n && tenths ? "−" : "") +
      tenths / 10n +
      "," +
      (tenths % 10n) +
      " %";
  }
  return {
    label,
    first: a,
    second: b,
    difference: difference.toString(),
    variation,
    filter,
  };
}
export function comparisonDocument(
  [a, b]: [ComparisonPeriod, ComparisonPeriod],
  business: string,
): ComparisonDocument {
  const title = ({ from, to }: Query) =>
    dateLabel(from) + " — " + dateLabel(to);
  const sum = (p: ComparisonPeriod) =>
    (
      BigInt(p.totals.query_income_cents) -
      BigInt(p.totals.query_outgoing_cents) +
      BigInt(p.totals.query_adjustment_cents)
    ).toString();
  const kind = a.query.kind;
  const byBox = !!a.query.boxes.length;
  const group = (groupKind: string, kinds: string[]) =>
    !kind || (kind === "ordinary" && groupKind !== "adjustments")
      ? { kind: groupKind }
      : kinds.includes(kind) || kind === groupKind
        ? { kind }
        : undefined;
  const closing = row(
    "Saldo real al cierre",
    a.totals.closing_cents,
    b.totals.closing_cents,
    {},
  );
  closing.showBalanceHistory = true;
  const rows = [
    row(
      "Entradas de la consulta",
      a.totals.query_income_cents,
      b.totals.query_income_cents,
      group("income", ["collection", "other_income"]),
    ),
    row(
      "Salidas de la consulta",
      a.totals.query_outgoing_cents,
      b.totals.query_outgoing_cents,
      group("outgoing", ["expense", "other_outgoing"]),
    ),
    row(
      "Ajustes de la consulta",
      a.totals.query_adjustment_cents,
      b.totals.query_adjustment_cents,
      group("adjustments", ["adjustment_positive", "adjustment_negative"]),
    ),
    // Income less outgoings of a box would read as its balance, and boxes
    // have none.
    ...(byBox
      ? []
      : [row("Resultado neto de la consulta", sum(a), sum(b), {})]),
    closing,
  ];
  if (a.absolute_gap !== undefined && b.absolute_gap !== undefined)
    rows.push(
      row(
        "Descuadre absoluto · cierres vigentes del periodo con recuento original",
        a.absolute_gap,
        b.absolute_gap,
      ),
    );
  const categories = [
    ...new Set([...Object.keys(a.categories), ...Object.keys(b.categories)]),
  ].sort((left, right) => left.localeCompare(right, "es"));
  for (const category of byBox ? [] : categories) {
    rows.push(
      row(
        category ? "Neto por categoría · " + category : "Neto sin categoría",
        Object.hasOwn(a.categories, category) ? a.categories[category] : "0",
        Object.hasOwn(b.categories, category) ? b.categories[category] : "0",
        { kind: kind || "ordinary", category, without_category: !category },
      ),
    );
  }
  const firstBoxes = new Map(
    a.boxes.map((box) => [box.id, box.attributed_cents]),
  );
  const secondBoxes = new Map(
    b.boxes.map((box) => [box.id, box.attributed_cents]),
  );
  const boxes = new Map(
    [...a.boxes, ...b.boxes].map(({ id, name }) => [id, name]),
  );
  for (const [id, name] of boxes) {
    rows.push(
      row(
        "Recaudación atribuida · " + name,
        firstBoxes.get(id) ?? "0",
        secondBoxes.get(id) ?? "0",
        { attributed_box: id },
      ),
    );
  }
  // The ledger always shows posted amounts. Corrected aggregates cannot link to
  // a filtered ledger that may have different rows, especially at amount limits.
  if (a.query.corrected) {
    for (const item of rows) if (!item.showBalanceHistory) delete item.filter;
  }
  const perspective =
    (a.query.corrected ? "Vista corregida" : "Vista original") +
    " · " +
    dateLabel(today());
  return {
    business,
    perspective,
    first: title(a.query),
    second: title(b.query),
    rows,
  };
}
