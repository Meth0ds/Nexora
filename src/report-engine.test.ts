import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderReport } from "./report-engine";
import { preview } from "./preview";
import type { ReportJob } from "./report.worker";

class TestWorker {
  static all: TestWorker[] = [];
  onmessage?: (message: MessageEvent) => void;
  onerror?: (event: ErrorEvent) => void;
  onmessageerror?: () => void;
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() {
    TestWorker.all.push(this);
  }
}
const job: ReportJob = {
  snapshot: preview({
    from: "",
    to: "",
    text: "",
    boxes: [],
    kind: "",
    category: "",
    min_cents: "",
    max_cents: "",
    include_voided: false,
    show_empty: false,
  }),
  options: {
    kind: "detailed",
    paper: "A4",
    landscape: false,
    corporate: false,
    notes: false,
    breakdown: false,
    partial: false,
    scope: "Prueba",
  },
  format: "pdf",
};
beforeEach(() => {
  TestWorker.all = [];
  vi.stubGlobal("Worker", TestWorker);
});
afterEach(() => vi.unstubAllGlobals());

it("recibe bytes binarios y libera el worker al terminar", async () => {
  const result = renderReport(job);
  const worker = TestWorker.all[0];
  const bytes = new Uint8Array([0, 127, 255]);
  worker.onmessage?.({ data: { bytes: bytes.buffer } } as MessageEvent);
  expect(await result).toEqual(bytes);
  expect(worker.postMessage).toHaveBeenCalledWith(job);
  expect(worker.terminate).toHaveBeenCalledOnce();
});
it("una cancelación termina el worker y rechaza la generación", async () => {
  const controller = new AbortController();
  const result = renderReport(job, controller.signal);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(TestWorker.all[0].terminate).toHaveBeenCalledOnce();
});
it("un trabajo ya cancelado no crea otro worker", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(renderReport(job, controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(TestWorker.all).toHaveLength(0);
});
it("propaga errores del motor y libera sus recursos", async () => {
  const result = renderReport(job);
  const worker = TestWorker.all[0];
  worker.onmessage?.({
    data: { error: "No se ha podido cargar la fuente" },
  } as MessageEvent);
  await expect(result).rejects.toThrow("cargar la fuente");
  expect(worker.terminate).toHaveBeenCalledOnce();
});
