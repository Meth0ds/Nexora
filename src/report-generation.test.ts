import { ReportProfiles } from "./report-profiles";
import "@angular/compiler";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyQuery } from "./book.service";
import { preview } from "./preview";
import { ReportGeneration } from "./report-generation";
import { ReportPreferences } from "./report-preferences";
import { ReportSession } from "./report-session";
import type { PreparedReport, ReportsService } from "./reports.service";

const api = vi.hoisted(() => ({
  currentBookSession: vi.fn(),
  call: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock("./api", () => ({ ...api, api, previewOnly: false }));

function createDialog() {
  const query = emptyQuery();
  const report: PreparedReport = {
    snapshot: preview(query),
    pages: {
      id: "p1",
      count: 2,
      chunks: 1,
      first_date: query.from,
      last_date: query.to,
    },
    options: {
      kind: "custom",
      paper: "A4",
      landscape: false,
      corporate: true,
      notes: false,
      breakdown: false,
      partial: true,
      scope: "Movimientos seleccionados",
    },
  };
  const service = {
    prepare: vi.fn<ReportsService["prepare"]>().mockResolvedValue(report),
    pdf: vi.fn<ReportsService["pdf"]>().mockResolvedValue(new Blob()),
    release: vi.fn<ReportsService["release"]>().mockResolvedValue(undefined),
  };
  const session = new ReportSession(service, {
    bypassSecurityTrustResourceUrl: vi.fn(() => ({})),
  });
  const preferences = new ReportPreferences("selection", session);
  const generation = new ReportGeneration(session, service, preferences, {
    query,
    selected: [],
    selectionVersion: "v1",
    paged: false,
    scopeText: () => report.options.scope,
  });
  const close = () => {
    generation.dispose();
    session.dispose();
  };
  return { report, service, session, generation, preferences, close };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.currentBookSession.mockReturnValue("original");
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:pdf"),
    revokeObjectURL: vi.fn(),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("mantiene el PDF ya generado si las preferencias tardías no cambian las opciones", async () => {
  const { generation, service, session, close } = createDialog();
  let release!: () => void;
  api.call.mockReturnValue(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const initial = generation.initialize();
  await generation.generate();
  const preview = session.report();
  release();
  await initial;
  expect(service.prepare).toHaveBeenCalledTimes(1);
  expect(service.pdf).toHaveBeenCalledTimes(1);
  expect(service.release).not.toHaveBeenCalled();
  expect(session.report()).toBe(preview);
  close();
});

it("actualiza una sola vez la vista previa si llegan preferencias distintas", async () => {
  vi.useFakeTimers();
  const { service, generation, close } = createDialog();
  try {
    let release!: () => void;
    api.call.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({ paper: "A3" });
      }),
    );
    const initial = generation.initialize();
    await generation.generate();
    release();
    await initial;
    await vi.runAllTimersAsync();
    expect(service.prepare).toHaveBeenCalledTimes(2);
    expect(service.prepare.mock.calls[1][2].paper).toBe("A3");
    expect(service.release).toHaveBeenCalledTimes(1);
  } finally {
    close();
    vi.useRealTimers();
  }
});

it("libera el informe y su URL una sola vez al cerrar y destruir el diálogo", async () => {
  const { service, generation, session, close } = createDialog();
  await generation.generate();
  expect(service.prepare.mock.calls[0][5]).toBe("v1");
  expect(session.report()?.blob).toBeInstanceOf(Blob);
  close();
  close();
  expect(service.release).toHaveBeenCalledTimes(1);
  expect(service.release.mock.calls[0][0]?.pages?.id).toBe("p1");
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:pdf");
  expect(session.report()).toBeNull();
  expect(session.safeUrl()).toBeNull();
});

it("libera una instantánea que llega después de cerrar sin iniciar el PDF", async () => {
  const { service, generation, session, close } = createDialog();
  const pending = generation.generate();
  close();
  await pending;
  expect(service.prepare.mock.calls[0][4]?.aborted).toBe(true);
  expect(service.release).toHaveBeenCalledTimes(1);
  expect(service.pdf).not.toHaveBeenCalled();
  expect(session.report()).toBeNull();
});

it("al cambiar de libro cancela el PDF sin liberar páginas en la sesión nueva", async () => {
  const { service, generation, session, close } = createDialog();
  const pending = generation.generate();
  await Promise.resolve();
  expect(service.pdf).toHaveBeenCalledTimes(1);
  api.currentBookSession.mockReturnValue("otro");
  close();
  await pending;
  expect(service.pdf.mock.calls[0][1]?.aborted).toBe(true);
  expect(service.release).not.toHaveBeenCalled();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(session.report()).toBeNull();
});

it("las opciones nuevas esperan a la exportación y solo se prepara la última versión", async () => {
  const { service, generation, session, preferences, close } = createDialog();
  await generation.generate();
  session.exporting.set(true);
  preferences.form.controls.notes.setValue(true);
  await generation.generate();
  preferences.form.controls.paper.setValue("A3");
  await generation.generate();
  expect(service.prepare).toHaveBeenCalledTimes(1);
  expect(service.release).not.toHaveBeenCalled();
  session.exporting.set(false);
  generation.resume();
  expect(service.release).toHaveBeenCalledTimes(1);
  expect(service.prepare).toHaveBeenCalledTimes(2);
  expect(service.prepare.mock.calls[1][2]).toMatchObject({
    notes: true,
    paper: "A3",
  });
  close();
});

it("no restaura preferencias tardías sobre la selección ni sobre campos editados", async () => {
  const { preferences, close } = createDialog();
  api.call.mockResolvedValue({ kind: "daily", paper: "A3", notes: true });
  const pending = preferences.load();
  preferences.form.controls.paper.markAsDirty();
  preferences.form.controls.paper.setValue("A4");
  await pending;
  expect(preferences.form.getRawValue()).toMatchObject({
    kind: "custom",
    paper: "A4",
    notes: true,
  });
  await preferences.save(false);
  expect(api.mutate).toHaveBeenCalledExactlyOnceWith({
    type: "save_report_preferences",
    preferences: { paper: "A4" },
  });
  close();
});

it("aplica el perfil sin modificar la selección y mantiene la vista corregida en la consulta", async () => {
  const { preferences, session, generation, service, close } = createDialog();
  try {
    const profiles = new ReportProfiles(preferences, session, () => false);
    api.call.mockResolvedValueOnce({ revision: 3, items: [] });
    await profiles.load();
    preferences.form.patchValue({
      corrected: true,
      notes: true,
      hide_balance: true,
      hide_provenance: true,
    });
    profiles.name.set("Gestoría");
    api.mutate.mockResolvedValueOnce("4");
    await profiles.save();
    const saved = profiles.collection()!;
    expect(saved.revision).toBe(4);
    expect(saved.items[0].options).not.toHaveProperty("scope");
    expect(api.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "save_named_reports",
        revision: 3,
        items: saved.items,
      }),
    );
    preferences.form.patchValue({
      scope: "query",
      corrected: false,
      notes: false,
      hide_balance: false,
    });
    api.call.mockResolvedValueOnce({ paper: "A3", notes: false });
    const pending = preferences.load();
    profiles.apply(saved.items[0]);
    await pending;
    await generation.generate();
    const [query, ids, options] = service.prepare.mock.calls[0];
    expect(query.corrected).toBe(true);
    expect(ids).toBeNull();
    expect(options).toMatchObject({
      corrected: true,
      notes: true,
      paper: "A4",
      hide_balance: true,
      hide_provenance: true,
    });
    api.mutate.mockRejectedValueOnce(new Error("Revisión caducada"));
    await profiles.save(true);
    expect(profiles.error()).toContain("Revisión caducada");
    expect(profiles.collection()).toEqual(saved);
    api.mutate.mockResolvedValueOnce("5");
    await profiles.save(true);
    expect(profiles.collection()).toEqual({ revision: 5, items: [] });
  } finally {
    close();
  }
});
