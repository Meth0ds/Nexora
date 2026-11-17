import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";
import type { Query } from "../../src/types";

for (const count of [1_000, 10_000, 50_000]) {
  test(`libro de ${count} movimientos`, async ({ page }, info) => {
    const query: Query = {
      ...monthRange(),
      text: "",
      boxes: [],
      kind: "",
      category: "",
      min_cents: "",
      max_cents: "",
      include_voided: false,
      show_empty: false,
    };
    const b = preview(query);
    const day = query.from;
    b.entries = Array.from({ length: count }, (_, i) => ({
      id: `bench-${i}`,
      date: day,
      position: i + 1,
      kind: "other_income",
      concept: `Movimiento benchmark ${i}`,
      cents: "100",
      category: "Prueba",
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
    b.days = [
      {
        date: day,
        opening_cents: "0",
        closing_cents: String(count * 100),
        income_cents: String(count * 100),
        outgoing_cents: "0",
        adjustment_cents: "0",
        count,
      },
    ];
    b.totals.closing_cents = String(count * 100);
    b.totals.income_cents = String(count * 100);
    await page.route("**/bridge/get_book", (route) =>
      route.fulfill({ json: b }),
    );
    const samples = [];
    for (let round = 0; round < 5; round++) {
      const started = performance.now();
      await page.goto("/");
      await expect(page.locator(".movement-row").first()).toBeVisible();
      const ready = performance.now() - started;
      await expect
        .poll(() => page.locator(".movement-row").count())
        .toBeLessThanOrEqual(120);
      const mounted = await page.locator(".movement-row").count();
      const jumpStarted = performance.now();
      await page
        .getByRole("button", { name: "Ir al último movimiento" })
        .click();
      const last = page.locator(`#entry-bench-${count - 1}`);
      await expect(last.locator(".concept-button")).toBeFocused();
      await expect(last).toBeInViewport({ ratio: 0.98 });
      samples.push({
        ready_ms: ready,
        jump_last_ms: performance.now() - jumpStarted,
        mounted_rows: mounted,
        js_heap_bytes: await page.evaluate(
          () =>
            (
              performance as Performance & {
                memory?: { usedJSHeapSize: number };
              }
            ).memory?.usedJSHeapSize ?? null,
        ),
      });
    }
    const median = (key: "ready_ms" | "jump_last_ms") =>
      samples.map((s) => s[key]).sort((a, b) => a - b)[2];
    const result = {
      platform: process.platform,
      arch: process.arch,
      movements: count,
      rounds: 5,
      median_ready_ms: median("ready_ms"),
      median_jump_last_ms: median("jump_last_ms"),
      samples,
      note: "Browser + mocked IPC transport. Measures current UI only; Rust persistence is benchmarked separately. JS heap excludes browser/native memory.",
    };
    await writeFile(
      info.outputPath("metrics.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result));
  });
}
