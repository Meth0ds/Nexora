import { describe, it, expect } from "vitest";
import { reportRows, generateCsv } from "./reportDocument";
import { preview } from "./preview";
import { emptyQuery } from "./book.service";
import type { EntryView } from "./types";
import type { ReportOptions } from "./reportDocument";
const options: ReportOptions = {
  kind: "detailed",
  paper: "A4",
  landscape: false,
  corporate: true,
  notes: false,
  breakdown: false,
  partial: false,
  scope: "Prueba",
};
describe("Debe y Haber en los documentos", () => {
  it("sitúa salidas en Debe y entradas en Haber, incluidos los ajustes", () => {
    const book = preview(emptyQuery());
    book.entries = [
      "collection",
      "expense",
      "other_income",
      "other_outgoing",
      "adjustment_positive",
      "adjustment_negative",
    ].map(
      (kind, i) =>
        ({
          id: String(i),
          date: "2026-11-07",
          kind,
          concept: "Prueba",
          cents: "100",
          query_cents: "100",
          balance_cents: "100",
          boxes: [],
          category: "",
          notes: "",
          allocations: [],
          pending: false,
        }) as EntryView,
    );
    const table = reportRows(book, options);
    expect(table.headers.slice(3, 5)).toEqual(["Debe", "Haber"]);
    expect(table.rows.map((r) => r.slice(3, 5))).toEqual([
      ["—", "1,00 €"],
      ["−1,00 €", "—"],
      ["—", "1,00 €"],
      ["−1,00 €", "—"],
      ["—", "1,00 €"],
      ["−1,00 €", "—"],
    ]);
    const csv = new TextDecoder().decode(generateCsv(book, options));
    expect(csv).toContain('"Debe";"Haber"');
    expect(csv).toContain('"−1,00 €"');
  });
});
