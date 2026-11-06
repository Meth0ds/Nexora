import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
test("pagina informes extensos y observaciones largas en A4 y A3", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/fixtures/reports.html");
  await page.waitForFunction(() => !!window.__reportTest);
  for (const landscape of [false, true]) {
    const bytes = await page.evaluate(async (landscape) => {
      const { preview, generatePdf } = window.__reportTest;
      const query = {
        from: "2026-11-01",
        to: "2026-11-30",
        text: "",
        boxes: [],
        kind: "",
        category: "",
        min_cents: "",
        max_cents: "",
        include_voided: false,
        show_empty: false,
      };
      const book = preview(query);
      book.settings!.business = "Documento ficticio · prueba de paginación";
      book.entries = Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        date: "2026-11-06",
        position: i + 1,
        kind: "expense",
        concept:
          i === 0
            ? "Concepto largo de prueba. ".repeat(18)
            : `Movimiento ficticio ${i + 1}`,
        cents: "1",
        category: "Prueba",
        notes:
          i === 1
            ? "Observación extensa para comprobar los saltos de página. ".repeat(
                85,
              )
            : "",
        boxes: [],
        allocations: [],
        allocated: false,
        voided: false,
        version: 1,
        created_at: "",
        updated_at: "",
        balance_cents: "0",
        query_cents: "1",
        pending: false,
      }));
      const pdf = await generatePdf(book, {
        kind: "custom",
        paper: landscape ? "A3" : "A4",
        landscape,
        corporate: !landscape,
        notes: true,
        breakdown: false,
        partial: true,
        scope:
          "Datos ficticios para comprobar la presentación. Sin valor contable.",
      });
      return Array.from(new Uint8Array(await pdf.arrayBuffer()));
    }, landscape);
    expect(bytes.length).toBeGreaterThan(10000);
    await writeFile(
      testInfo.outputPath(landscape ? "extenso-a3.pdf" : "extenso-a4.pdf"),
      Buffer.from(bytes),
    );
  }
});
