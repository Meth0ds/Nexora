// @vitest-environment jsdom
import "@angular/compiler";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  book: vi.fn(),
  mutateAndRead: vi.fn(),
  openLedger: vi.fn(),
  ledgerEntry: vi.fn(),
  ledgerPage: vi.fn(),
  cancelBookJob: vi.fn(),
  paged: false,
}));
vi.mock("./api", () => ({
  api: mocks,
  get usePagedLedger() {
    return mocks.paged;
  },
}));
import { BookService, SavedRefreshError } from "./book.service";
import { IpcError } from "./ipc-error";
import type { Book, Action, EntryView, LedgerPage } from "./types";
const action: Action = {
  type: "void_entry",
  id: "entry",
  version: 1,
  voided: true,
};
const book = (business: string) =>
  ({ settings: { business }, entries: [], days: [] }) as unknown as Book;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.paged = false;
  localStorage.clear();
});
describe("estado del libro durante consultas y guardados", () => {
  it("finaliza la carga si una lectura de la misma consulta se solapa con un guardado", async () => {
    let finishRead!: (b: Book) => void;
    let finishWrite!: (b: Book) => void;
    mocks.book.mockReturnValue(new Promise<Book>((r) => (finishRead = r)));
    mocks.mutateAndRead.mockReturnValue(
      new Promise<Book>((r) => (finishWrite = r)),
    );
    const store = new BookService();
    store.requestedQuery.set(store.query());
    const write = store.mutate(action);
    const read = store.load();
    finishWrite(book("Guardado"));
    await write;
    finishRead(book("Anterior"));
    await read;
    expect(store.loading()).toBe(false);
    expect(store.book()?.settings?.business).toBe("Guardado");
  });
  it("una consulta fallida conserva datos y filtros aplicados y permite reintentar", async () => {
    mocks.book
      .mockResolvedValueOnce(book("Válido"))
      .mockRejectedValueOnce(Error("Lectura fallida"))
      .mockResolvedValueOnce(book("Reintentado"));
    const store = new BookService();
    await store.load({ text: "actual" });
    await store.load({ text: "pendiente" });
    expect(store.query().text).toBe("actual");
    expect(store.book()?.settings?.business).toBe("Válido");
    expect(store.requestedQuery().text).toBe("pendiente");
    await store.load();
    expect(store.query().text).toBe("pendiente");
    expect(store.error()).toBe("");
  });
  it("una escritura que termina tras navegar no presenta datos de otro periodo", async () => {
    let finish!: (b: Book) => void;
    mocks.book.mockResolvedValue(book("Consulta nueva"));
    mocks.mutateAndRead.mockReturnValue(new Promise<Book>((r) => (finish = r)));
    const store = new BookService();
    await store.load({ text: "original" });
    const write = store.mutate(action);
    await store.load({ text: "nueva" });
    finish(book("Escritura antigua"));
    await write;
    expect(store.query().text).toBe("nueva");
    expect(store.book()?.settings?.business).toBe("Consulta nueva");
  });
  it("un guardado actualiza la vista e invalida una consulta anterior", async () => {
    let finish!: (b: Book) => void;
    mocks.book.mockReturnValue(new Promise<Book>((r) => (finish = r)));
    mocks.mutateAndRead.mockResolvedValue(book("Guardado"));
    const store = new BookService();
    const read = store.load();
    await store.mutate(action);
    finish(book("Anterior"));
    await read;
    expect(store.book()?.settings?.business).toBe("Guardado");
    expect(store.loading()).toBe(false);
  });
  it("un guardado correcto descarta el error de la lectura anterior", async () => {
    mocks.book.mockRejectedValueOnce(Error("Lectura fallida"));
    mocks.mutateAndRead.mockResolvedValue(book("Guardado"));
    const store = new BookService();
    await store.load();
    expect(store.error()).toContain("Lectura fallida");
    await store.mutate(action);
    expect(store.error()).toBe("");
    expect(store.book()?.settings?.business).toBe("Guardado");
  });
  it("conserva el último libro si falla la escritura", async () => {
    mocks.book.mockResolvedValue(book("Conservado"));
    mocks.mutateAndRead.mockRejectedValue(Error("Disco lleno"));
    const store = new BookService();
    await store.load();
    await expect(store.mutate(action)).rejects.toThrow("Disco lleno");
    expect(store.book()?.settings?.business).toBe("Conservado");
    expect(store.saving()).toBe(false);
  });
  it("conserva la consulta más reciente aunque llegue primero su respuesta", async () => {
    let finish!: (b: Book) => void;
    mocks.book
      .mockReturnValueOnce(new Promise<Book>((r) => (finish = r)))
      .mockResolvedValueOnce(book("Última"));
    const store = new BookService();
    const old = store.load({ text: "anterior" });
    const latest = store.load({ text: "nueva" });
    finish(book("Antigua"));
    await Promise.all([old, latest]);
    expect(store.book()?.settings?.business).toBe("Última");
  });
  it("agrupa consultas pendientes y solo calcula la última después de la lectura activa", async () => {
    let finish!: (b: Book) => void;
    mocks.book
      .mockReturnValueOnce(new Promise<Book>((r) => (finish = r)))
      .mockResolvedValue(book("Última"));
    const store = new BookService();
    const first = store.load({ text: "primera" });
    const middle = store.load({ text: "descartada" });
    const last = store.load({ text: "última" });
    expect(await middle).toBe(false);
    expect(mocks.book).toHaveBeenCalledOnce();
    finish(book("Anterior"));
    await Promise.all([first, last]);
    expect(mocks.book).toHaveBeenCalledTimes(2);
    expect(mocks.book.mock.calls[1][0].text).toBe("última");
    expect(store.query().text).toBe("última");
    expect(store.loading()).toBe(false);
  });
  it("rechaza una segunda escritura mientras la primera está pendiente", async () => {
    let finish!: (b: Book) => void;
    mocks.mutateAndRead.mockReturnValue(new Promise<Book>((r) => (finish = r)));
    const store = new BookService();
    const write = store.mutate(action);
    await expect(store.mutate(action)).rejects.toThrow("Espera");
    finish(book("Guardado"));
    await write;
    expect(mocks.mutateAndRead).toHaveBeenCalledOnce();
  });
  it("mantiene la selección entre periodos y persiste solo preferencias visuales", async () => {
    mocks.book.mockResolvedValue(book("Libro"));
    const store = new BookService();
    store.toggle("entry");
    await store.load({ from: "2026-01-01", to: "2026-01-31" });
    expect(store.selected().has("entry")).toBe(true);
    store.setDensity("compact");
    expect(new BookService().density()).toBe("compact");
    expect(localStorage.length).toBe(1);
  });
});

it("una lectura anterior no levanta el bloqueo de una escritura confirmada", async () => {
  let fail!: (e: Error) => void;
  let finish!: (b: Book) => void;
  mocks.mutateAndRead.mockReturnValue(
    new Promise<Book>((_, reject) => (fail = reject)),
  );
  mocks.book.mockReturnValueOnce(
    new Promise<Book>((resolve) => (finish = resolve)),
  );
  const store = new BookService();
  const write = store.mutate(action);
  const read = store.load();
  fail(new Error("NEXORA_WRITE_COMMITTED:Lectura fallida"));
  await expect(write).rejects.toBeInstanceOf(SavedRefreshError);
  finish(book("Respuesta anterior"));
  await read;
  expect(store.refreshRequired()).toBe(true);
  await expect(store.mutate(action)).rejects.toThrow("Actualiza");
  expect(mocks.mutateAndRead).toHaveBeenCalledOnce();
  mocks.book.mockResolvedValue(book("Recuperado"));
  expect(await store.load()).toBe(true);
  expect(store.refreshRequired()).toBe(false);
});

it("mantiene el libro utilizable cuando el WebView rechaza el almacenamiento local", async () => {
  const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("Almacenamiento no disponible", "SecurityError");
  });
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Almacenamiento no disponible", "SecurityError");
  });
  try {
    mocks.book.mockResolvedValue(book("Negocio"));
    const store = new BookService();
    expect(store.density()).toBe("comfortable");
    store.setDensity("compact");
    expect(store.density()).toBe("compact");
    expect(await store.load()).toBe(true);
    expect(store.book()?.settings?.business).toBe("Negocio");
  } finally {
    get.mockRestore();
    set.mockRestore();
  }
});

it("distingue las lecturas descartadas de los errores observables", async () => {
  let finish!: (value: Book) => void;
  mocks.book
    .mockReturnValueOnce(new Promise<Book>((resolve) => (finish = resolve)))
    .mockRejectedValueOnce(Error("Sin conexión"));
  const store = new BookService();
  const first = store.loadResult({ text: "antigua" });
  const latest = store.loadResult({ text: "nueva" });
  finish(book("Obsoleto"));
  expect(await first).toBe("superseded");
  expect(await latest).toBe("failed");
  expect(store.error()).toBe("Sin conexión");
});

it("reanuda la navegación invalidada por una escritura fallida", async () => {
  let resolvePrevious!: (value: Book) => void;
  mocks.book
    .mockResolvedValueOnce(book("Vista inicial"))
    .mockReturnValueOnce(
      new Promise<Book>((resolve) => (resolvePrevious = resolve)),
    )
    .mockResolvedValueOnce(book("Consulta pendiente"));
  mocks.mutateAndRead.mockRejectedValueOnce(Error("Disco lleno"));
  const store = new BookService();
  await store.load();
  const navigation = store.loadResult({ text: "otra consulta" });
  await expect(store.mutate(action)).rejects.toThrow("Disco lleno");
  expect(store.loading()).toBe(true);
  resolvePrevious(book("Lectura invalidada"));
  expect(await navigation).toBe("superseded");
  await vi.waitFor(() => expect(store.query().text).toBe("otra consulta"));
  expect(store.book()?.settings?.business).toBe("Consulta pendiente");
});

it("una sesión nueva puede leer el libro aunque siga pendiente una petición anterior", async () => {
  let finishOldRead!: (value: Book) => void;
  mocks.book
    .mockReturnValueOnce(
      new Promise<Book>((resolve) => (finishOldRead = resolve)),
    )
    .mockResolvedValueOnce(book("Libro desbloqueado"));
  const store = new BookService();
  const oldRefresh = store.refresh();
  store.clearSession();
  const newRead = store.loadResult();
  try {
    expect(mocks.book).toHaveBeenCalledTimes(2);
    expect(await oldRefresh).toBe("superseded");
    expect(await newRead).toBe("applied");
    expect(store.book()?.settings?.business).toBe("Libro desbloqueado");
  } finally {
    finishOldRead(book("Respuesta de la sesión cerrada"));
    await Promise.all([oldRefresh, newRead]);
  }
  expect(store.book()?.settings?.business).toBe("Libro desbloqueado");
});

it("una escritura del libro anterior no sustituye el resultado de una restauración", async () => {
  let finishWrite!: (value: Book) => void;
  mocks.mutateAndRead.mockReturnValue(
    new Promise<Book>((resolve) => (finishWrite = resolve)),
  );
  mocks.book.mockResolvedValue(book("Copia restaurada"));
  const store = new BookService();
  const write = store.mutate(action);
  store.resetQueryForRestore();
  await store.refresh();
  finishWrite(book("Libro anterior"));
  await expect(write).rejects.toThrow("La sesión del libro ha cambiado");
  expect(store.book()?.settings?.business).toBe("Copia restaurada");
  expect(store.saving()).toBe(false);
});

it("el guardado espera la última consulta si otra sustituye a su recarga", async () => {
  let finishReading!: (value: Book) => void;
  let finishLatest!: (value: Book) => void;
  let finishWriting!: (value: Book) => void;
  mocks.book
    .mockResolvedValueOnce(book("Inicial"))
    .mockImplementationOnce(
      () => new Promise<Book>((resolve) => (finishReading = resolve)),
    )
    .mockImplementationOnce(
      () => new Promise<Book>((resolve) => (finishLatest = resolve)),
    );
  mocks.mutateAndRead.mockImplementationOnce(
    () => new Promise<Book>((resolve) => (finishWriting = resolve)),
  );
  const store = new BookService();
  await store.load();
  const write = store.mutate(action);
  const first = store.loadResult({ text: "primera consulta" });
  finishWriting(book("Guardado"));
  await vi.waitFor(() =>
    expect(store.book()?.settings?.business).toBe("Guardado"),
  );
  const last = store.loadResult({ text: "última consulta" });
  try {
    finishReading(book("Anterior a la escritura"));
    expect(await first).toBe("superseded");
    await vi.waitFor(() => expect(mocks.book).toHaveBeenCalledTimes(3));
    expect(store.saving()).toBe(true);
  } finally {
    finishReading(book("Anterior a la escritura"));
    await vi.waitFor(() => expect(mocks.book).toHaveBeenCalledTimes(3));
    finishLatest(book("Último resultado"));
    await Promise.all([write, last]);
  }
  expect(store.book()?.settings?.business).toBe("Último resultado");
});

it("lee un movimiento de otra página por ID sin sustituir el resumen ni la página visible", async () => {
  const summary = book("Paginado");
  const visible = { id: "primera", date: "2026-11-01" } as EntryView;
  const offscreen = {
    id: "siguiente",
    date: "2026-11-01",
    version: 7,
  } as EntryView;
  const first: LedgerPage = {
    cursor: { view: "registro", page: 0 },
    entries: [visible],
    start: 0,
    has_previous: false,
    has_next: true,
  };
  const last: LedgerPage = {
    cursor: { view: "registro", page: 1 },
    entries: [offscreen],
    start: 1,
    has_previous: true,
    has_next: false,
  };
  mocks.paged = true;
  mocks.openLedger.mockResolvedValue({
    summary,
    page: first,
    movement_count: 2,
  });
  mocks.ledgerEntry.mockResolvedValue(offscreen);
  mocks.ledgerPage.mockResolvedValueOnce(last).mockRejectedValueOnce(
    new IpcError({
      code: "LEDGER_OUTSIDE_QUERY",
      message: "Fuera del filtro",
    }),
  );
  const store = new BookService();
  expect(await store.load()).toBe(true);
  expect(await store.movementById(offscreen.id)).toBe(offscreen);
  expect(await store.movementLocation(offscreen.id)).toBe("in-query");
  expect(await store.movementLocation("fuera")).toBe("outside");
  expect(store.book()).toBe(summary);
  expect(store.book()?.entries).toEqual([]);
  expect(store.visibleEntries()).toEqual([visible]);
  expect(store.ledgerPage()).toBe(first);
});

it("descarta una lectura por ID que termina después de cambiar de libro", async () => {
  mocks.paged = true;
  mocks.openLedger.mockResolvedValue({
    summary: book("Primero"),
    page: {
      cursor: { view: "inicial", page: 0 },
      entries: [],
      start: 0,
      has_previous: false,
      has_next: false,
    },
    movement_count: 0,
  });
  let finish!: (entry: EntryView) => void;
  mocks.ledgerEntry.mockReturnValue(
    new Promise<EntryView>((resolve) => {
      finish = resolve;
    }),
  );
  const store = new BookService();
  await store.load();
  const read = store.movementById("anterior");
  store.clearSession();
  finish({ id: "anterior" } as EntryView);
  expect(await read).toBeUndefined();
  expect(store.book()).toBeNull();
});

it("resuelve las cajas inactivas y descarta los nombres al cambiar de libro", () => {
  const store = new BookService();
  const withBox = (name: string) => ({
    ...book(name),
    boxes: [{ id: "1", name, active: false }],
  });
  store.book.set(withBox("Principal"));
  expect(store.boxName("1")).toBe("Principal");
  expect(store.boxName("ausente")).toBe("ausente");
  store.book.set(withBox("Renombrada"));
  expect(store.boxName("1")).toBe("Renombrada");
  store.clearSession();
  expect(store.boxName("1")).toBe("1");
  store.book.set(withBox("Segunda"));
  expect(store.boxName("1")).toBe("Segunda");
});
