import { signal } from "@angular/core";
import { beforeEach, expect, it, vi } from "vitest";
import { BookSelection } from "./book-selection";
import type { LedgerPage, LedgerSelection } from "./types";

const update = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ api: { updateLedgerSelection: update } }));

function page(view: string, index = 0): LedgerPage {
  return {
    cursor: { view, page: index },
    start: index,
    has_previous: index > 0,
    has_next: false,
    entries: [
      {
        id: String(index),
        date: "2026-11-06",
        position: index,
        kind: "expense",
        concept: "Compra",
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
        balance_cents: "0",
        query_cents: "100",
        pending: false,
      },
    ],
  };
}
const result = (version: string, ...marked: string[]): LedgerSelection => ({
  version,
  marked,
  total: marked.length,
  outside: 0,
  totals: null,
  by_day: {},
});
function setup() {
  const active = signal(page("a"));
  const error = vi.fn();
  const selection = new BookSelection(active, signal(new Map()), error);
  let finish!: (value: LedgerSelection) => void;
  update.mockReturnValueOnce(
    new Promise<LedgerSelection>((resolve) => {
      finish = resolve;
    }),
  );
  return { active, selection, finish, error };
}
beforeEach(() => update.mockReset());

it("mantiene la selección pendiente desde el primer clic hasta confirmar el último", async () => {
  const { selection, finish } = setup();
  update.mockResolvedValueOnce(result("v2", "0", "1"));
  const first = selection.toggle("0");
  expect(selection.pending()).toBe(true);
  const second = selection.toggle("1");
  finish(result("v1", "0"));
  await first;
  expect(selection.pending()).toBe(true);
  await second;
  expect(selection.pending()).toBe(false);
  expect(selection.nativeSelection()?.version).toBe("v2");
  expect(selection.selectedCount()).toBe(2);
});

it("agrupa las inspecciones pendientes y marca solo la última página", async () => {
  const { active, selection, finish } = setup();
  update.mockResolvedValue(result("latest", "2"));
  const first = selection.toggle("0");
  await Promise.resolve();
  active.set(page("a", 1));
  selection.inspectPage();
  active.set(page("a", 2));
  selection.inspectPage();
  finish(result("early", "0"));
  await first;
  await vi.waitFor(() => expect(selection.pending()).toBe(false));
  expect(update.mock.calls).toEqual([
    ["a", { type: "toggle", id: "0" }, ["0"]],
    ["a", { type: "inspect" }, ["2"]],
  ]);
  expect(selection.isSelected("2")).toBe(true);
});

it("la selección del día usa el filtro pulsado aunque cambie la consulta en la cola", async () => {
  const { active, selection, finish } = setup();
  update.mockResolvedValue(result("v2", "0"));
  const first = selection.toggle("0");
  await Promise.resolve();
  const day = selection.selectDay([], "2026-11-06");
  active.set(page("b"));
  selection.inspectPage();
  finish(result("v1", "0"));
  await Promise.all([first, day]);
  await vi.waitFor(() => expect(selection.pending()).toBe(false));
  expect(
    update.mock.calls.map(([view, change]) => [view, change.type]),
  ).toEqual([
    ["a", "toggle"],
    ["a", "day"],
    ["b", "inspect"],
  ]);
});

it("descarta la cola y la respuesta antigua al cambiar de sesión", async () => {
  const { selection, finish } = setup();
  const first = selection.toggle("0");
  await Promise.resolve();
  const second = selection.toggle("1");
  selection.reset();
  finish(result("old", "0"));
  await Promise.all([first, second]);
  expect(update).toHaveBeenCalledTimes(1);
  expect(selection.pending()).toBe(false);
  expect(selection.nativeSelection()).toBeNull();
});

it("un error libera la cola y permite volver a seleccionar", async () => {
  const { selection, finish, error } = setup();
  const first = selection.toggle("0");
  finish(result("v1", "0"));
  await first;
  update
    .mockRejectedValueOnce(Error("Fallo de prueba"))
    .mockResolvedValueOnce(result("v2"));
  await selection.toggle("0");
  expect(error).toHaveBeenLastCalledWith("Fallo de prueba");
  expect(selection.pending()).toBe(false);
  expect(selection.isSelected("0")).toBe(true);
  await selection.toggle("0");
  expect(selection.selectedCount()).toBe(0);
});

it("un tramo se marca con una sola petición", async () => {
  const { selection, finish } = setup();
  const run = selection.selectRun(["0", "1", "2"], true);
  finish(result("v1", "0", "1", "2"));
  await run;
  expect(update.mock.calls).toEqual([
    ["a", { type: "run", ids: ["0", "1", "2"], selected: true }, ["0"]],
  ]);
  expect(selection.selectedCount()).toBe(3);
});

it("sin páginas, un tramo marca o desmarca todas sus filas", async () => {
  const selection = new BookSelection(signal(null), signal(new Map()), vi.fn());
  await selection.toggle("1");
  await selection.selectRun(["0", "1", "2"], true);
  expect([...selection.selected()].sort()).toEqual(["0", "1", "2"]);
  await selection.selectRun(["1", "2"], false);
  expect([...selection.selected()]).toEqual(["0"]);
});
