import { test, expect } from "@playwright/test";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { preview } from "../../src/preview";
import { monthRange, shiftBookDay } from "../../src/money";
import type { Query } from "../../src/types";

const cases = [
  [1_000, 1],
  [10_000, 1],
  [50_000, 1],
  [50_000, 1_000],
  [100_000, 1_826],
];
if (process.env["NEXORA_BENCH_LARGE_LEDGER"] === "1")
  cases.push([500_000, 1_826]);
for (const [count, dayCount] of cases) {
  test(`libro de ${count} movimientos en ${dayCount} días`, async ({
    page,
  }, info) => {
    const month = monthRange();
    const dates = [dayCount === 1_826 ? "2022-01-01" : month.from];
    for (let i = 1; i < dayCount; i++)
      dates.push(shiftBookDay(dates[i - 1], 1)!);
    const query: Query = {
      from: dates[0],
      to: dayCount === 1 ? month.to : dates[dayCount - 1],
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
    b.entries = Array.from({ length: count }, (_, i) => ({
      id: `bench-${i}`,
      date: dates[Math.floor((i * dayCount) / count)],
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
    b.days = dates.map((day, index) => {
      const start = Math.ceil((index * count) / dayCount);
      const end = Math.ceil(((index + 1) * count) / dayCount);
      return {
        date: day,
        opening_cents: String(start * 100),
        closing_cents: String(end * 100),
        income_cents: String((end - start) * 100),
        outgoing_cents: "0",
        adjustment_cents: "0",
        count: end - start,
      };
    });
    b.totals.closing_cents = String(count * 100);
    b.totals.income_cents = String(count * 100);
    // DevTools limits the size of one intercepted response. Serve the fixture
    // over loopback so a full history can reach Chromium and WebKit unchanged.
    const body = Buffer.from(JSON.stringify(b));
    const fixture = createServer((request, response) => {
      request.resume();
      if (request.method !== "POST" || request.url !== "/get_book") {
        response
          .writeHead(404, { "Content-Type": "application/json" })
          .end("{}");
        return;
      }
      response
        .writeHead(200, {
          "Content-Type": "application/json",
          "Content-Length": body.length,
        })
        .end(body);
    });
    // The Angular development proxy forwards /bridge to this local port.
    fixture.listen(1431, "127.0.0.1");
    await once(fixture, "listening");
    const samples = [];
    try {
      for (let round = 0; round < 5; round++) {
        const started = performance.now();
        await page.goto("/");
        await expect(page.locator(".movement-row").first()).toBeVisible({
          timeout: 20_000,
        });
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
        try {
          await expect(last.locator(".concept-button")).toBeFocused();
          await expect(last).toBeInViewport({ ratio: 0.98 });
        } catch (error) {
          const viewport = await page.locator(".ledger-scroll").evaluate(
            (element, lastDate) => {
              const lastDay = element.querySelector<HTMLElement>(
                `[data-day="${lastDate}"]`,
              );
              const body = lastDay?.closest("tbody");
              return {
                height: element.clientHeight,
                scroll_height: element.scrollHeight,
                scroll_top: element.scrollTop,
                last_day_top: lastDay?.getBoundingClientRect().top,
                last_day_rows: Array.from(
                  body?.querySelectorAll<HTMLElement>(".movement-row") ?? [],
                  (row) => ({
                    id: row.id,
                    top: row.getBoundingClientRect().top,
                    bottom: row.getBoundingClientRect().bottom,
                  }),
                ),
                last_day_spacers: Array.from(
                  body?.querySelectorAll<HTMLElement>(".virtual-spacer td") ??
                    [],
                  (spacer) => ({
                    top: spacer.getBoundingClientRect().top,
                    height: spacer.getBoundingClientRect().height,
                    specified: spacer.style.height,
                  }),
                ),
                viewport_top: element.getBoundingClientRect().top,
                viewport_bottom: element.getBoundingClientRect().bottom,
                active_element: document.activeElement?.outerHTML.slice(0, 400),
                active_row:
                  document.activeElement?.closest(".movement-row")?.id,
              };
            },
            dates[dayCount - 1],
          );
          await writeFile(
            info.outputPath("ledger-viewport.json"),
            JSON.stringify(viewport, null, 2),
          );
          throw error;
        }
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
    } finally {
      fixture.close();
      fixture.closeAllConnections();
      await once(fixture, "close");
    }
    const median = (key: "ready_ms" | "jump_last_ms") =>
      samples.map((s) => s[key]).sort((a, b) => a - b)[2];
    const result = {
      platform: process.platform,
      arch: process.arch,
      movements: count,
      days: dayCount,
      rounds: 5,
      median_ready_ms: median("ready_ms"),
      median_jump_last_ms: median("jump_last_ms"),
      samples,
      response_bytes: body.length,
      note: "Browser + synthetic response over loopback HTTP. Rust persistence and Tauri IPC are outside this measurement. JS heap excludes browser/native memory.",
    };
    await writeFile(
      info.outputPath("metrics.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result));
  });
}
