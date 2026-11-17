import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import ExcelJS from "exceljs";
const profileOptions =
  process.env.NEXORA_PROFILE_REPORTS === "1"
    ? [
        { notes: false, paper: "A4", partSize: 500 },
        { notes: true, paper: "A3", partSize: 500 },
        { notes: true, paper: "A3", partSize: 1000 },
      ]
    : [{ notes: false, paper: "A4", partSize: 500 }];
for (const profile of profileOptions)
  for (const count of [1000, 10000, 50000]) {
    for (const format of ["csv", "xlsx", "pdf"] as const) {
      if (profile.partSize !== 500 && format !== "pdf") continue;
      test(`exportación ${format} de ${count} movimientos (${profile.paper} / fragmento ${profile.partSize})`, async ({
        page,
      }, info) => {
        test.setTimeout(
          process.env.NEXORA_PROFILE_REPORTS === "1" ? 900000 : 300000,
        );
        await page.goto("/__tests/reports");
        await page.waitForFunction(() => !!window.__reportTest);
        const metrics = await page.evaluate(
          async ({ count, format, profile, inspectXlsx }) => {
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
              notes:
                i % 20 === 0
                  ? "Observación larga de prueba con reparto y conciliación. ".repeat(
                      12,
                    )
                  : "",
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
              paper: profile.paper,
              landscape: profile.paper === "A3",
              corporate: false,
              notes: profile.notes,
              breakdown: false,
              partial: false,
              scope: "Datos ficticios para medición",
            };
            const cloneSamples = [];
            const probeUrl = URL.createObjectURL(
              new Blob(
                [
                  `
              postMessage({ ready: true });
              onmessage = ({ data }) => {
                const received = performance.timeOrigin + performance.now();
                const count = data.snapshot.entries.length;
                postMessage({ count, worker_delivery_ms: received - data.sent });
              };
            `,
                ],
                { type: "text/javascript" },
              ),
            );
            const probe = new Worker(probeUrl);
            try {
              const nextMessage = <T>() =>
                new Promise<T>((resolve, reject) => {
                  probe.onmessage = ({ data }) => resolve(data);
                  probe.onerror = ({ message }) => reject(new Error(message));
                });
              await nextMessage<{ ready: true }>();
              for (let round = 0; round < 5; round++) {
                const received = nextMessage<{
                  count: number;
                  worker_delivery_ms: number;
                }>();
                const before = performance.now();
                probe.postMessage({
                  snapshot: b,
                  options,
                  format,
                  sent: performance.timeOrigin + before,
                });
                const posted = performance.now();
                const delivery = await received;
                if (delivery.count !== count)
                  throw new Error("Copia incompleta en el worker");
                cloneSamples.push({
                  posting_ms: posted - before,
                  worker_delivery_ms: delivery.worker_delivery_ms,
                  round_trip_ms: performance.now() - before,
                });
              }
            } finally {
              probe.terminate();
              URL.revokeObjectURL(probeUrl);
            }
            const heap = () =>
              (
                performance as Performance & {
                  memory?: { usedJSHeapSize: number };
                }
              ).memory?.usedJSHeapSize ?? 0;
            const start = performance.now();
            let last = start;
            let sampledPeak = heap();
            const phases: Record<string, number> = {};
            const sampleHeap = () => {
              sampledPeak = Math.max(sampledPeak, heap());
            };
            const sample = (phase: string) => {
              const now = performance.now();
              phases[phase] = (phases[phase] ?? 0) + now - last;
              last = now;
              sampleHeap();
            };
            const timer = setInterval(sampleHeap, 25);
            try {
              const result =
                format === "csv"
                  ? r.generateCsv(b, options)
                  : format === "xlsx"
                    ? await r.generateXlsx(b, options, sample)
                    : await r.generatePdf(b, options, {
                        sample,
                        partSize: profile.partSize,
                      });
              sampleHeap();
              const generationMs = performance.now() - start;
              const finalHeap = heap();
              clearInterval(timer);
              const workbookBytes = inspectXlsx
                ? await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () =>
                      resolve(String(reader.result).split(",")[1]);
                    reader.onerror = () => reject(reader.error);
                    reader.readAsDataURL(
                      new Blob([(result as Uint8Array).slice().buffer]),
                    );
                  })
                : null;
              return {
                clone_samples: cloneSamples,
                phase_ms: phases,
                sampled_peak_heap_bytes: sampledPeak || null,
                generation_ms: generationMs,
                bytes: result instanceof Blob ? result.size : result.byteLength,
                js_heap_bytes: finalHeap || null,
                workbookBytes,
              };
            } finally {
              clearInterval(timer);
            }
          },
          {
            count,
            format,
            profile,
            inspectXlsx:
              format === "xlsx" && process.env.NEXORA_PROFILE_REPORTS === "1",
          },
        );
        expect(metrics.bytes).toBeGreaterThan(0);
        const { workbookBytes, ...timings } = metrics;
        const xlsxCells: Record<string, number> = {};
        if (workbookBytes) {
          const workbook = new ExcelJS.Workbook();
          await workbook.xlsx.load(Buffer.from(workbookBytes, "base64"));
          workbook.eachSheet((sheet) => {
            let cells = 0;
            sheet.eachRow((row) => {
              cells += row.actualCellCount;
            });
            xlsxCells[sheet.name] = cells;
          });
          expect(
            Object.values(xlsxCells).reduce((total, cells) => total + cells, 0),
          ).toBeGreaterThanOrEqual(count);
        }
        const result = {
          platform: process.platform,
          arch: process.arch,
          movements: count,
          format,
          ...profile,
          ...timings,
          ...(workbookBytes ? { xlsx_cells_by_sheet: xlsxCells } : {}),
          note: "Dedicated worker measures structured clone with the report payload; generation runs separately in an isolated page; heap samples exclude native memory and can miss short peaks.",
        };
        await writeFile(
          info.outputPath("metrics.json"),
          JSON.stringify(result, null, 2),
        );
        console.log(JSON.stringify(result));
      });
    }
  }
