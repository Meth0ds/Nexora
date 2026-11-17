import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
for (const count of [1000, 10000, 50000]) {
  for (const format of ["csv", "xlsx", "pdf"] as const) {
    test(`exportación ${format} de ${count} movimientos`, async ({
      page,
    }, info) => {
      test.setTimeout(300000);
      await page.goto("/__tests/reports");
      await page.waitForFunction(() => !!window.__reportTest);
      const metrics = await page.evaluate(
        async ({ count, format }) => {
          const r = window.__reportTest;
          const q = {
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
          const b = r.preview(q);
          b.entries = Array.from({ length: count }, (_, i) => ({
            id: String(i),
            date: q.from,
            position: i + 1,
            kind: "other_income",
            concept: `Movimiento ficticio ${i + 1}`,
            cents: "100",
            category: "",
            notes: "",
            boxes: [],
            allocations: [],
            allocated: false,
            voided: false,
            version: 1,
            created_at: "",
            updated_at: "",
            balance_cents: String((i + 1) * 100),
            query_cents: "100",
            pending: false,
          }));
          b.totals.income_cents =
            b.totals.query_income_cents =
            b.totals.closing_cents =
              String(count * 100);
          const options = {
            kind: "detailed",
            paper: "A4",
            landscape: false,
            corporate: false,
            notes: false,
            breakdown: false,
            partial: false,
            scope: "Datos ficticios para medición",
          };
          const start = performance.now();
          const result =
            format === "csv"
              ? r.generateCsv(b, options)
              : format === "xlsx"
                ? await r.generateXlsx(b, options)
                : await r.generatePdf(b, options);
          return {
            generation_ms: performance.now() - start,
            bytes: result instanceof Blob ? result.size : result.byteLength,
            js_heap_bytes:
              (
                performance as Performance & {
                  memory?: { usedJSHeapSize: number };
                }
              ).memory?.usedJSHeapSize ?? null,
          };
        },
        { count, format },
      );
      expect(metrics.bytes).toBeGreaterThan(0);
      const result = {
        platform: process.platform,
        arch: process.arch,
        movements: count,
        format,
        ...metrics,
        note: "Document kernel through development harness, one cold generation. Production invokes this same kernel in workers. JS heap excludes native/browser memory.",
      };
      await writeFile(
        info.outputPath("metrics.json"),
        JSON.stringify(result, null, 2),
      );
      console.log(JSON.stringify(result));
    });
  }
}
