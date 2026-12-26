// @vitest-environment jsdom
import "@angular/compiler";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  render: vi.fn(),
  saveFile: vi.fn(),
  currentBookSession: vi.fn(),
  prepareReportPages: vi.fn(),
  releaseReportPages: vi.fn(),
  cancelBookJob: vi.fn(),
}));
vi.mock("./api", () => ({
  api: {
    snapshot: mocks.snapshot,
    prepareReportPages: mocks.prepareReportPages,
    releaseReportPages: mocks.releaseReportPages,
    cancelBookJob: mocks.cancelBookJob,
  },
  currentBookSession: mocks.currentBookSession,
  desktop: false,
  saveFile: mocks.saveFile,
  callBinary: vi.fn(),
}));
vi.mock("./report-engine", () => ({ renderReport: mocks.render }));
import { ReportsService } from "./reports.service";
import { preview } from "./preview";
import { emptyQuery } from "./book.service";
import type { ReportOptions } from "./report-model";
const options: ReportOptions = {
  kind: "detailed",
  paper: "A4",
  landscape: false,
  corporate: false,
  notes: false,
  breakdown: false,
  partial: false,
  scope: "Consulta completa",
};
beforeEach(() => vi.resetAllMocks());
it("cancela el trabajo y libera las páginas que Rust entrega tras la cancelación", async () => {
  const query = emptyQuery();
  const controller = new AbortController();
  mocks.currentBookSession.mockReturnValue("original");
  mocks.cancelBookJob.mockResolvedValue(undefined);
  mocks.releaseReportPages.mockResolvedValue(undefined);
  mocks.prepareReportPages.mockResolvedValue({
    id: "p1",
    summary: preview(query),
  });
  const pending = new ReportsService().prepare(
    query,
    [],
    options,
    false,
    controller.signal,
    "v1",
  );
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(mocks.cancelBookJob).toHaveBeenCalledExactlyOnceWith(
    mocks.prepareReportPages.mock.calls[0][3],
  );
  expect(mocks.releaseReportPages).toHaveBeenCalledExactlyOnceWith("p1");
});

it("congela la instantánea sin cargar ni esperar al motor PDF", async () => {
  const query = emptyQuery();
  const book = preview(query);
  mocks.snapshot.mockResolvedValue(book);
  const service = new ReportsService();
  const report = await service.prepare(query, null, options);
  expect(mocks.snapshot).toHaveBeenCalledWith(query, null, "detailed", false);
  expect(report.snapshot).toBe(book);
  expect(report.options).toEqual(options);
  expect(report.options).not.toBe(options);
  expect(report.blob).toBeUndefined();
  expect(mocks.render).not.toHaveBeenCalled();
});
it("captura el alcance y las cajas antes de esperar la instantánea", async () => {
  const activeOptions = { ...options, kind: "boxes" as const, boxIds: ["1"] };
  const query = emptyQuery();
  const book = preview(query);
  let finish!: (value: typeof book) => void;
  mocks.snapshot.mockReturnValue(
    new Promise<typeof book>((resolve) => {
      finish = resolve;
    }),
  );
  const preparing = new ReportsService().prepare(query, null, activeOptions);
  activeOptions.scope = "Nueva consulta";
  activeOptions.boxIds.push("2");
  finish(book);

  const report = await preparing;
  expect(report.options.scope).toBe(options.scope);
  expect(report.options.boxIds).toEqual(["1"]);
});
it("exporta datos sin una vista PDF y conserva la instantánea elegida", async () => {
  const book = preview(emptyQuery());
  const report = { snapshot: book, options };
  const bytes = new Uint8Array([1, 2, 3]);
  mocks.render.mockResolvedValue(bytes);
  mocks.saveFile.mockImplementation(async (_name, content) => {
    expect(Array.from(content)).toEqual([1, 2, 3]);
    return true;
  });
  expect(await new ReportsService().export(report, "csv")).toBe(true);
  expect(mocks.render).toHaveBeenCalledWith(
    {
      snapshot: book,
      options,
      format: "csv",
    },
    undefined,
    undefined,
  );
  expect(mocks.saveFile).toHaveBeenCalledWith(
    expect.stringMatching(/\.csv$/),
    bytes,
  );
  expect(Array.from(bytes)).toEqual([0, 0, 0]);
});
it("impide guardar o imprimir PDF antes de preparar ese documento", async () => {
  const report = { snapshot: preview(emptyQuery()), options };
  await expect(new ReportsService().export(report, "pdf")).rejects.toThrow(
    "vista previa PDF",
  );
  await expect(new ReportsService().print(report, "")).rejects.toThrow(
    "vista previa PDF",
  );
  expect(mocks.saveFile).not.toHaveBeenCalled();
});

it("cancelar durante la generación evita abrir el diálogo de guardado", async () => {
  const controller = new AbortController();
  const report = { snapshot: preview(emptyQuery()), options };
  let finish!: (bytes: Uint8Array) => void;
  mocks.render.mockReturnValue(
    new Promise<Uint8Array>((resolve) => (finish = resolve)),
  );
  const enteringSave = vi.fn();
  const pending = new ReportsService().export(
    report,
    "xlsx",
    controller.signal,
    enteringSave,
  );
  controller.abort();
  const bytes = new Uint8Array([1]);
  finish(bytes);
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(enteringSave).not.toHaveBeenCalled();
  expect(mocks.saveFile).not.toHaveBeenCalled();
  expect(Array.from(bytes)).toEqual([0]);
});
