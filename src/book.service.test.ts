import "@angular/compiler";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ book: vi.fn(), mutateAndRead: vi.fn() }));
vi.mock("./api", () => ({ api: mocks }));
import { BookService, SavedRefreshError } from "./book.service";
import type { Book, Action } from "./types";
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
  localStorage.clear();
});
describe("estado del libro durante consultas y guardados", () => {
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
    await store.load({ text: "nueva" });
    finish(book("Antigua"));
    await old;
    expect(store.book()?.settings?.business).toBe("Última");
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
  mocks.mutateAndRead.mockReturnValue(new Promise<Book>((_, reject) => fail = reject));
  mocks.book.mockReturnValueOnce(new Promise<Book>(resolve => finish = resolve));
  const store = new BookService();
  const write = store.mutate(action);
  const read = store.load();
  fail(new Error('NEXORA_WRITE_COMMITTED:Lectura fallida'));
  await expect(write).rejects.toBeInstanceOf(SavedRefreshError);
  finish(book('Respuesta anterior'));
  await read;
  expect(store.refreshRequired()).toBe(true);
  await expect(store.mutate(action)).rejects.toThrow('Actualiza');
  expect(mocks.mutateAndRead).toHaveBeenCalledOnce();
  mocks.book.mockResolvedValue(book('Recuperado'));
  expect(await store.load()).toBe(true);
  expect(store.refreshRequired()).toBe(false);
});
