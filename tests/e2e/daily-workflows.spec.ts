import { expect, test, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange, today } from "../../src/money";
import type { Action, Book, CashCount, EntryView, MovementTemplate, Query } from "../../src/types";

const date = today();
const query = {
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
const movement = (
  id: string,
  concept: string,
  boxes: string[] = [],
): EntryView => ({
  id,
  concept,
  date,
  boxes,
  position: 1,
  kind: boxes.length ? "collection" : "expense",
  cents: "3000",
  balance_cents: "45000",
  query_cents: "3000",
  category: "",
  notes: "Nota de prueba",
  allocations: [],
  allocated: false,
  voided: false,
  version: 1,
  created_at: "",
  updated_at: "",
  pending: !!boxes.length,
});

async function desktop(
  page: Page,
  fixture: Book,
  conflict = false,
  protectedBook = false,
  templates: MovementTemplate[] = [],
) {
  const writes: Action[] = [];
  let latest = fixture;
  let expected = "45000";
  const history: CashCount[] = [];
  await page.exposeFunction(
    "nexoraDailyInvoke",
    (command: string, args: Record<string, unknown> = {}) => {
      switch (command) {
        case "get_book": {
          const query = args.query as Query;
          if (!query.text) return { ...latest, query };
          const entries = latest.entries.filter(({ concept }) =>
            concept.toLowerCase().includes(query.text.toLowerCase()),
          );
          const days = latest.days.flatMap((day) => {
            const count = entries.filter(({ date }) => date === day.date).length;
            return count ? [{ ...day, count }] : [];
          });
          return { ...latest, query, entries, days };
        }
        case "report_preferences":
          return null;
        case "report_snapshot": {
          const ids = args.ids as string[] | null;
          return {
            ...latest,
            query: args.query,
            entries: ids ? latest.entries.filter(({ id }) => ids.includes(id)) : latest.entries,
          };
        }
        case "movement_templates":
          return templates;
        case "cash_count_snapshot":
          return {
            id: expected === "45000" ? "draft-initial" : "draft-fresh",
            date,
            expected_cents: expected,
          };
        case "cash_count_history":
          return { items: history, next_before: null };
        case "mutate": {
          const action = args.action as Action;
          if (action.type !== "save_box") throw Error("Cambio inesperado: " + action.type);
          writes.push(action);
          const id = action.cash_box.id || "added-box";
          const box = { ...action.cash_box, id };
          latest = {
            ...latest,
            boxes: action.cash_box.id
              ? latest.boxes.map((item) => item.id === id ? box : item)
              : [...latest.boxes, box],
          };
          return id;
        }
        case "mutate_and_get_book": {
          const action = args.action as Action;
          writes.push(action);
          if (action.type === "save_movement_template") {
            const id = action.id ?? "template-" + writes.length;
            const template = { ...action.draft, id, version: (action.version ?? 0) + 1 };
            templates = [...templates.filter((item) => item.id !== id), template];
          } else if (action.type === "delete_movement_template") {
            templates = templates.filter((item) => item.id !== action.id);
          } else if (action.type === "complete_allocation") {
            latest = {
              ...latest,
              totals: {
                ...latest.totals,
                pending_count: latest.totals.pending_count - 1,
              },
              entries: latest.entries.map((entry) =>
                entry.id === action.id
                  ? {
                      ...entry,
                      allocations: action.allocations,
                      pending: false,
                      allocated: true,
                      version: entry.version + 1,
                    }
                  : entry,
              ),
            };
          } else if (action.type === "record_cash_count") {
            if (conflict) {
              conflict = false;
              expected = "44000";
              return {
                code: "CONFLICT",
                message: "La fecha o el saldo del fondo han cambiado.",
              };
            }
            history.unshift({
              seq: history.length + 1,
              recorded_at: "2026-12-04T10:00:00Z",
              details: action.draft,
              adjustment_entry_id: action.draft.adjustment_reason
                ? "adjustment"
                : null,
              adjustment_voided: false,
            });
          }
          return { ...latest, query: args.query };
        }
        default:
          throw Error("Comando inesperado: " + command);
      }
    },
  );
  await page.addInitScript((protectedBook) => {
    const call = (
      window as unknown as {
        nexoraDailyInvoke: (
          command: string,
          args: unknown,
        ) => Promise<unknown>;
      }
    ).nexoraDailyInvoke;
    const callbacks = new Map<number, (event: unknown) => void>();
    let securityListener = 0;
    let state: {
      phase: string;
      protected: boolean;
      revision: number;
      session: string | null;
      autoLocked?: boolean;
    } = {
      phase: protectedBook ? "unlocked" : "plain",
      protected: protectedBook,
      revision: 1,
      session: "test",
    };
    Object.assign(window, {
      isTauri: true,
      expireDailySession() {
        state = {
          ...state,
          revision: 2,
          phase: "locked",
          session: null,
          autoLocked: true,
        };
        callbacks.get(securityListener)?.({ payload: state });
      },
      __TAURI_INTERNALS__: {
        transformCallback(callback: (event: unknown) => void) {
          const id = callbacks.size + 1;
          callbacks.set(id, callback);
          return id;
        },
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          if (command === "plugin:event|listen") {
            if (args.event === "nexora:security")
              securityListener = Number(args.handler);
            return args.handler;
          }
          if (command === "plugin:event|unlisten") return;
          if (command === "security_status") return state;
          if (command === "update_configured") return false;
          if (command === "plugin:app|version") return "1.5.13";
          const result = await call(command, args);
          if (result && typeof result === "object" && "code" in result) throw result;
          return result;
        },
      },
    });
  }, protectedBook);
  await page.goto("http://127.0.0.1:1422/");
  return writes;
}

test("duplicar abre un alta y permite elegir cajas activas", async ({
  page,
}) => {
  const book = preview(query);
  book.boxes.find((box) => box.id === "2")!.active = false;
  book.entries = [movement("original", "Caja histórica", ["1", "2"])];
  book.days = [
    {
      date,
      opening_cents: "42000",
      closing_cents: "45000",
      income_cents: "3000",
      outgoing_cents: "0",
      adjustment_cents: "0",
      count: 1,
    },
  ];
  const writes = await desktop(page, book);
  const duplicate = async () => {
    await page
      .getByRole("button", { name: "Acciones Caja histórica", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Duplicar movimiento" }).click();
  };
  await duplicate();
  const dialog = page.getByRole("dialog", { name: "Duplicar movimiento" });
  await expect(
    dialog.getByText("El original usa cajas inactivas.", { exact: false }),
  ).toBeVisible();
  await expect(dialog.getByLabel("Importe", { exact: true })).toHaveValue(
    "30,00",
  );
  await expect(dialog.getByRole("checkbox", { name: "Caja 2" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  expect(writes).toHaveLength(0);
  await duplicate();
  await dialog.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await dialog.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({
    type: "save_entry",
    before_id: null,
    after_id: null,
    entry: {
      id: "",
      version: 0,
      date,
      cents: "3000",
      concept: "Caja histórica",
      boxes: ["1"],
    },
  });
});

test("revisar pendientes conserva el total y pasa al siguiente", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const book = preview(query);
  book.entries = [
    movement("first", "Primera recaudación", ["1", "2"]),
    movement("second", "Segunda recaudación", ["1", "2"]),
  ];
  book.totals.pending_count = 2;
  const writes = await desktop(page, book);
  await page
    .getByRole("button", { name: "Revisar pendientes (2)" })
    .press("Enter");
  await page
    .getByRole("button", { name: "Completar desglose de Primera recaudación" })
    .press("Enter");
  const editor = page.getByRole("dialog", { name: "Completar desglose" });
  await expect(
    editor.getByRole("button", { name: "Guardar y pasar al siguiente" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(editor.getByRole("combobox", { name: "Clase" })).toHaveCount(0);
  await editor.getByLabel("Importe Caja 1").fill("10");
  await editor.getByLabel("Importe Caja 2").fill("10");
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(
    editor.getByText(
      "El reparto debe coincidir con el importe total del movimiento.",
    ),
  ).toBeVisible();
  expect(writes).toHaveLength(0);
  await editor.getByLabel("Importe Caja 2").fill("20");
  await editor
    .getByRole("button", { name: "Guardar y pasar al siguiente" })
    .click();
  await expect(
    editor.getByText("Segunda recaudación", { exact: false }),
  ).toBeVisible();
  await editor.getByLabel("Importe Caja 1").fill("10");
  await editor.getByLabel("Importe Caja 2").fill("20");
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(
    page.getByText("No quedan pendientes en esta consulta."),
  ).toBeVisible();
  expect(writes).toEqual(
    ["first", "second"].map((id) => ({
      id,
      version: 1,
      type: "complete_allocation",
      allocations: [
        { box_id: "1", cents: "1000" },
        { box_id: "2", cents: "2000" },
      ],
    })),
  );
});

test("el bloqueo automático cierra un arqueo sin guardar datos", async ({
  page,
}) => {
  const writes = await desktop(page, preview(query), false, true);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Cuadrar efectivo" }).click();
  const count = page.getByRole("dialog", { name: "Cuadrar efectivo" });
  await count.getByLabel("Efectivo contado", { exact: true }).fill("450");
  await page.evaluate(() =>
    (window as unknown as { expireDailySession(): void }).expireDailySession(),
  );
  await expect(count).toHaveCount(0);
  await expect(
    page.getByText("El libro se ha bloqueado por inactividad."),
  ).toBeVisible();
  expect(writes).toHaveLength(0);
});

test("el arqueo vuelve a confirmar si cambia el saldo y conserva el recuento en el historial", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 660 });
  const writes = await desktop(page, preview(query), true);
  await page
    .getByRole("button", { name: "Más acciones del libro" })
    .press("Enter");
  await page.getByRole("menuitem", { name: "Cuadrar efectivo" }).press("Enter");
  const count = page.getByRole("dialog", { name: "Cuadrar efectivo" });
  await count.getByRole("radio", { name: "Billetes y monedas" }).click();
  await count.getByLabel("Cantidad de 200,00 €", { exact: true }).fill("2");
  await count.getByLabel("Cantidad de 50,00 €", { exact: true }).fill("1");
  await expect(count.getByText("Cuadra", { exact: true })).toBeVisible();
  await count.getByLabel("Cantidad de 50,00 €", { exact: true }).fill("0");
  await expect(count.getByText("Falta 50,00 €", { exact: true })).toBeVisible();
  await count
    .getByRole("button", { name: "Guardar y ajustar el fondo" })
    .click();
  await expect(
    count.getByRole("button", { name: "Confirmar ajuste" }),
  ).toBeDisabled();
  await count.getByLabel("Motivo del ajuste").fill("Diferencia de recuento");
  await count.getByRole("button", { name: "Confirmar ajuste" }).click();
  await expect(count.getByText("Falta 40,00 €", { exact: true })).toBeVisible();
  await expect(count.getByRole("alert")).toContainText("han cambiado");
  await expect(
    count.getByLabel("Cantidad de 200,00 €", { exact: true }),
  ).toHaveValue("2");
  await count
    .getByRole("button", { name: "Guardar y ajustar el fondo" })
    .click();
  await count.getByRole("button", { name: "Confirmar ajuste" }).click();
  const history = page.getByRole("dialog", { name: "Historial de arqueos" });
  await expect(
    history.getByText("Falta 40,00 €", { exact: true }),
  ).toBeVisible();
  await expect(
    history.getByRole("button", { name: "Ver ajuste" }),
  ).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({
    type: "record_cash_count",
    draft: {
      id: "draft-fresh",
      expected_cents: "44000",
      counted_cents: "40000",
      denominations: [{ cents: 20000, quantity: 2 }],
      adjustment_reason: "Diferencia de recuento",
    },
  });
});

test("crea, busca, edita y aplica una plantilla variable sin guardar el borrador", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  const writes = await desktop(page, preview(query));
  const openTemplates = async () => {
    await page.getByRole("button", { name: "Más acciones del libro" }).click();
    await page.getByRole("menuitem", { name: "Plantillas de movimientos" }).click();
  };
  await openTemplates();
  const manager = page.getByRole("dialog", { name: "Plantillas de movimientos" });
  await manager.getByRole("button", { name: "Nueva plantilla" }).click();
  const editor = page.getByRole("dialog", { name: "Nueva plantilla" });
  await expect(editor.getByLabel("Nombre de la plantilla")).toBeFocused();
  await editor.getByLabel("Nombre de la plantilla").fill("Material habitual");
  await editor.getByLabel("Concepto", { exact: true }).fill("Compra de material");
  await editor.getByLabel("Categoría").fill("Oficina");
  await editor.getByRole("button", { name: "Guardar plantilla" }).click();
  await manager.getByLabel("Buscar plantillas").fill("sin coincidencias");
  await expect(manager.getByText("No hay plantillas que coincidan con la búsqueda.")).toBeVisible();
  await manager.getByLabel("Buscar plantillas").fill("material");
  await manager.getByRole("button", { name: "Editar Material habitual" }).click();
  await page.getByRole("dialog", { name: "Editar plantilla" }).getByLabel("Observaciones").fill("Pedir factura");
  await page.getByRole("button", { name: "Guardar plantilla" }).click();
  await manager.getByRole("button", { name: "Usar Material habitual" }).click();
  const entry = page.getByRole("dialog", { name: "Nueva salida" });
  await expect(entry.getByLabel("Concepto")).toHaveValue("Compra de material");
  await expect(entry.getByLabel("Importe", { exact: true })).toHaveValue("");
  await expect(entry.getByLabel("Fecha")).toHaveValue(date);
  await expect(entry.getByLabel("Observaciones")).toHaveValue("Pedir factura");
  expect(writes.map((action) => action.type)).toEqual(["save_movement_template", "save_movement_template"]);
  await entry.getByRole("button", { name: "Cancelar" }).click();
  await openTemplates();
  await manager.getByRole("button", { name: "Eliminar Material habitual" }).click();
  await page.getByRole("button", { name: "Eliminar", exact: true }).click();
  await expect(manager.getByText("Todavía no hay plantillas para esta selección.")).toBeVisible();
  expect(writes[2]).toMatchObject({ type: "delete_movement_template", version: 2 });
});

test("guarda los importes por caja desde el libro y solicita confirmación al sustituir un borrador", async ({ page }) => {
  const book = preview(query);
  book.entries = [{
    ...movement("source", "Cierre habitual", ["1", "2"]),
    notes: "",
    allocated: true,
    pending: false,
    allocations: [{ box_id: "1", cents: "1000" }, { box_id: "2", cents: "2000" }],
  }];
  book.days = [{ date, opening_cents: "42000", closing_cents: "45000", income_cents: "3000",
    outgoing_cents: "0", adjustment_cents: "0", count: 1 }];
  const writes = await desktop(page, book);
  const row = page.getByRole("button", { name: "Acciones Cierre habitual", exact: true });
  await row.click();
  await page.getByRole("menuitem", { name: "Guardar como plantilla" }).click();
  const editor = page.getByRole("dialog", { name: "Nueva plantilla" });
  await editor.getByLabel("Nombre de la plantilla").fill("Cierre diario");
  await expect(editor.getByLabel("Importe Caja 1")).toHaveValue("10,00");
  await expect(editor.getByLabel("Importe Caja 2")).toHaveValue("20,00");
  await editor.getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(editor).toHaveCount(0);
  expect(writes[0]).toMatchObject({
    type: "save_movement_template", draft: { fixed_cents: "3000", boxes: ["1", "2"], split: true },
  });

  await row.click();
  await page.getByRole("menuitem", { name: "Ver detalle" }).click();
  await page.getByRole("dialog", { name: "Detalle del movimiento" })
    .getByRole("button", { name: "Duplicar movimiento" }).click();
  const duplicate = page.getByRole("dialog", { name: "Duplicar movimiento" });
  await expect(duplicate.getByLabel("Importe Caja 1")).toHaveValue("10,00");
  await duplicate.getByRole("button", { name: "Cancelar" }).click();

  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  await entry.getByLabel("Concepto").fill("Borrador");
  const pick = async () => {
    await entry.getByRole("button", { name: "Usar plantilla" }).click();
    await page.getByRole("dialog", { name: "Usar plantilla" }).getByRole("button", { name: "Usar Cierre diario" }).click();
  };
  await pick();
  await page.getByRole("dialog", { name: "¿Sustituir los datos del movimiento?" })
    .getByRole("button", { name: "Cancelar" }).click();
  await expect(entry.getByLabel("Concepto")).toHaveValue("Borrador");
  await pick();
  await page.getByRole("button", { name: "Aplicar plantilla" }).click();
  await expect(entry.getByLabel("Importe Caja 1")).toBeFocused();
  await expect(entry.getByLabel("Concepto")).toHaveValue("Cierre habitual");
  await expect(entry.getByLabel("Importe Caja 2")).toHaveValue("20,00");
  expect(writes).toHaveLength(1);
  await entry.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toMatchObject({
    type: "save_entry",
    before_id: null,
    after_id: null,
    entry: { id: "", version: 0, date, concept: "Cierre habitual", cents: "3000", boxes: ["1", "2"] },
  });
});

test("usar una plantilla con cajas inactivas conserva el importe y exige revisar las cajas", async ({ page }) => {
  const book = preview(query);
  book.boxes.find((box) => box.id === "2")!.active = false;
  const writes = await desktop(page, book, false, false, [{
    id: "inactive",
    version: 1,
    name: "Recaudación anterior",
    kind: "collection",
    concept: "Cierre",
    category: "",
    notes: "",
    boxes: ["1", "2"],
    split: true,
    fixed_cents: "3000",
    allocations: [{ box_id: "1", cents: "1000" }, { box_id: "2", cents: "2000" }],
  }]);
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  await entry.getByRole("button", { name: "Usar plantilla" }).click();
  const picker = page.getByRole("dialog", { name: "Usar plantilla" });
  await expect(picker.getByText("Contiene cajas inactivas.", { exact: false })).toBeVisible();
  await picker.getByRole("button", { name: "Usar Recaudación anterior" }).click();
  await expect(entry.getByText("La plantilla usa cajas inactivas.", { exact: false })).toBeVisible();
  await expect(entry.getByRole("checkbox", { name: "Caja 1", exact: true })).not.toBeChecked();
  await expect(entry.getByRole("checkbox", { name: "Caja 2", exact: true })).toHaveCount(0);
  await expect(entry.getByLabel("Importe", { exact: true })).toHaveValue("30,00");
  await entry.getByLabel("Importe", { exact: true }).fill("40");
  await expect(entry.getByText("Importe de referencia: 30,00 €.", { exact: false })).toBeVisible();
  await entry.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(entry.getByText("Selecciona al menos una caja.")).toBeVisible();
  expect(writes).toHaveLength(0);
});

test("el arqueo mantiene visibles las acciones y ambos modos caben en una ventana baja", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await desktop(page, preview(query));
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Cuadrar efectivo" }).click();
  const dialog = page.getByRole("dialog", { name: "Cuadrar efectivo" });
  await dialog.getByLabel("Efectivo contado", { exact: true }).fill("100");
  const save = dialog.getByRole("button", { name: "Guardar arqueo", exact: true });
  const adjust = dialog.getByRole("button", { name: "Guardar y ajustar el fondo" });
  await expect(save).toBeEnabled();
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(adjust).toBeInViewport({ ratio: 1 });
  const modes = dialog.getByRole("radiogroup", { name: "Forma de contar el efectivo" });
  const overflow = () => modes.evaluate((group) => group.scrollWidth - group.clientWidth);
  expect(await overflow()).toBeLessThanOrEqual(1);
  const coins = modes.getByRole("radio", { name: "Billetes y monedas" });
  const initialPosition = (await coins.boundingBox())!.x;
  await modes.getByRole("radio", { name: "Importe total" }).press("ArrowRight");
  await expect(coins).toBeChecked();
  await expect(coins).toBeFocused();
  expect(await overflow()).toBeLessThanOrEqual(1);
  expect(Math.abs((await coins.boundingBox())!.x - initialPosition)).toBeLessThanOrEqual(1);
  const lastCoin = dialog.getByLabel("Cantidad de 2,00 €", { exact: true });
  await lastCoin.click();
  await lastCoin.fill("1");
  await expect(lastCoin).toHaveValue("1");
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(adjust).toBeInViewport({ ratio: 1 });
});

test("el título de Plantillas deja sitio para cerrar y los nombres largos de cajas se leen completos", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const book = preview(query);
  const boxName = "Caja de recaudación de actividades extraordinarias";
  book.boxes[0].name = boxName;
  await desktop(page, book);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Plantillas de movimientos" }).click();
  const manager = page.getByRole("dialog", { name: "Plantillas de movimientos" });
  const title = manager.getByRole("heading", { name: "Plantillas de movimientos" });
  const close = manager.getByRole("button", { name: "Cerrar ventana" });
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(close).toBeInViewport({ ratio: 1 });
  expect((await title.boundingBox())!.x + (await title.boundingBox())!.width).toBeLessThan((await close.boundingBox())!.x);
  await close.click();
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  await entry.getByRole("checkbox", { name: boxName, exact: true }).check();
  await entry.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
  const label = entry.locator("label").filter({ hasText: "Importe " + boxName });
  await label.scrollIntoViewIfNeeded();
  await expect(label).toBeInViewport({ ratio: 1 });
  const lines = await label.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const bounds = node.getBoundingClientRect();
    const lines = [...range.getClientRects()];
    return lines.length > 1 && lines.every((line) => line.right <= bounds.right + 1);
  });
  expect(lines).toBe(true);
  await label.click();
  await expect(entry.getByLabel("Importe " + boxName, { exact: true })).toBeFocused();
});

test("el detalle muestra la recaudación completa y devuelve el foco a su fila", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const book = preview(query);
  book.entries = [{
    ...movement("detail", "Recaudación de la jornada", ["1", "2"]),
    category: "Ventas",
    notes: "Cierre revisado.",
    allocated: true,
    pending: false,
    allocations: [{ box_id: "1", cents: "1000" }, { box_id: "2", cents: "2000" }],
    query_cents: "1000",
  }];
  book.days = [{ date, opening_cents: "42000", closing_cents: "45000",
    income_cents: "1000", outgoing_cents: "0", adjustment_cents: "0", count: 1 }];
  const writes = await desktop(page, book);
  const row = page.getByRole("button", { name: "Acciones Recaudación de la jornada" });
  const detail = page.getByRole("dialog", { name: "Detalle del movimiento" });
  const open = async () => {
    await row.press("Enter");
    await page.getByRole("menuitem", { name: "Ver detalle", exact: true }).press("Enter");
    await expect(detail.getByRole("heading", { name: "Detalle del movimiento" })).toBeFocused();
  };

  await open();
  await expect(detail.locator(".detail-total")).toHaveText("30,00 €");
  await expect(detail.locator(".detail-query-amount")).toContainText("10,00 €");
  await expect(detail.getByText("Ventas", { exact: true })).toBeVisible();
  await expect(detail.getByRole("listitem").filter({ hasText: "Caja 1" })).toContainText("10,00 €");
  await expect(detail.getByRole("listitem").filter({ hasText: "Caja 2" })).toContainText("20,00 €");
  await expect(detail.getByText("Cierre revisado.")).toBeVisible();
  await detail.screenshot({path: info.outputPath("detalle-recaudacion-1440.png")});
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();

  await page.setViewportSize({ width: 1024, height: 600 });
  await open();
  const edit = detail.getByRole("button", { name: "Editar movimiento" });
  await expect(edit).toBeInViewport({ ratio: 1 });
  await detail.locator(".detail-notes").scrollIntoViewIfNeeded();
  await expect(edit).toBeInViewport({ ratio: 1 });
  await edit.click();
  const form = page.getByRole("dialog", { name: "Editar movimiento" });
  await expect(form.getByLabel("Concepto", { exact: true })).toHaveValue("Recaudación de la jornada");
  await form.getByRole("button", { name: "Cancelar", exact: true }).click();
  expect(writes).toHaveLength(0);
});

test("el detalle identifica las recaudaciones pendientes y los movimientos anulados", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const book = preview({ ...query, include_voided: true });
  book.entries = [
    { ...movement("pending", "Cierre pendiente", ["1", "2"]), query_cents: null },
    { ...movement("voided", "Pago anulado"), position: 2, voided: true },
  ];
  book.days = [{ date, opening_cents: "42000", closing_cents: "45000",
    income_cents: "0", outgoing_cents: "0", adjustment_cents: "0", count: 2 }];
  await desktop(page, book);
  const detail = page.getByRole("dialog", { name: "Detalle del movimiento" });
  const open = async (label: string) => {
    await page.getByRole("button", { name: "Acciones " + label }).click();
    await page.getByRole("menuitem", { name: "Ver detalle", exact: true }).click();
  };
  await open("Cierre pendiente");
  await expect(detail.getByText("Recaudación sin desglose")).toBeVisible();
  await expect(detail.locator(".detail-query-amount")).toContainText("Pendiente");
  await expect(detail.getByRole("listitem").first()).toHaveText("Caja 1");
  await detail.getByRole("button", { name: "Volver al libro" }).click();
  await open("Pago anulado");
  await expect(detail.getByText("Movimiento anulado", { exact: true })).toBeVisible();
  await expect(detail.locator(".detail-total")).toHaveText("−30,00 €");
  await expect(detail.getByRole("button", { name: "Editar movimiento", exact: true })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Duplicar movimiento", exact: true })).toHaveCount(0);
});

test("la selección y el informe identifican los movimientos fuera de la consulta", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const book = preview(query);
  book.entries = [
    movement("out-of-query", "Factura de suministros"),
    { ...movement("in-query", "Compra del mes"), position: 2 },
  ];
  book.days = [{ date, opening_cents: "51000", closing_cents: "45000",
    income_cents: "0", outgoing_cents: "6000", adjustment_cents: "0", count: 2 }];
  const writes = await desktop(page, book);
  await page.getByRole("checkbox", { name: "Seleccionar Factura de suministros", exact: true }).check();
  await page.getByRole("checkbox", { name: "Seleccionar Compra del mes", exact: true }).check();
  await page.getByRole("textbox", { name: "Buscar movimientos" }).fill("Compra");
  await expect(page.locator(".selection-scope")).toHaveText("1 fuera de esta consulta");
  await expect(page.getByRole("button", { name: "Filtros", exact: true })).toHaveAccessibleDescription("1 filtro aplicado");
  await page.getByRole("button", { name: "Revisar selección", exact: true }).press("Enter");
  const selection = page.getByRole("dialog", { name: "Revisar selección" });
  await expect(selection.getByRole("heading", { name: "Revisar selección", exact: true })).toBeFocused();
  await expect(selection.getByRole("status")).toContainText("1 fuera de la consulta actual");
  await expect(selection.locator(".selection-row").filter({ hasText: "Factura de suministros" }))
    .toContainText("Fuera de la consulta actual");
  await expect(selection.locator(".selection-row").filter({ hasText: "Compra del mes" }))
    .not.toContainText("Fuera de la consulta actual");
  await selection.screenshot({path: info.outputPath("seleccion-1440.png")});
  await selection.getByRole("button", { name: "Preparar informe", exact: true }).click();
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  await expect(report.locator(".report-dates")).toContainText("1 fuera de la consulta actual");
  await expect(report.locator(".report-filters")).toHaveCount(0);
  await report.getByRole("combobox", { name: "Contenido" }).click();
  await page.getByRole("option", { name: "Consulta completa" }).click();
  await expect(report.getByText("1 filtro activo", { exact: true })).toBeVisible();
  await expect(report.locator(".report-dates")).toHaveCount(0);
  await report.getByRole("button", { name: "Cerrar ventana" }).click();
  await page.getByRole("button", { name: "Revisar selección", exact: true }).click();
  await selection.getByRole("checkbox", { name: "Quitar de la selección Factura de suministros" }).press("Space");
  await expect(selection.getByRole("checkbox", { name: "Quitar de la selección Compra del mes" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(selection.getByText("Selecciona movimientos en el libro para preparar un informe.")).toBeVisible();
  await expect(selection.getByRole("button", { name: "Volver al libro" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#ledger-toolbar")).toBeFocused();
  expect(writes).toHaveLength(0);
});

test("desde una consulta vacía se puede abrir el selector de periodo y limpiar filtros con teclado", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await desktop(page, preview(query));
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await search.fill("Sin resultados");
  await expect(page.getByRole("heading", { name: "No hay coincidencias" })).toBeVisible();
  await page.getByRole("button", { name: "Cambiar periodo" }).press("Enter");
  const period = page.getByRole("combobox", { name: "Periodo", exact: true });
  await expect(period).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("option", { name: "Mes anterior", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Limpiar filtros", exact: true }).press("Enter");
  await expect(page.getByRole("button", { name: "Filtros", exact: true })).toBeFocused();
  await expect(search).toHaveValue("");
});

test("añadir y editar cajas funciona con teclado sin cerrar Ajustes ni sobrescribir otros borradores", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const writes = await desktop(page, preview(query));
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await settings.getByRole("button", { name: "Cajas", exact: true }).click();
  const create = settings.getByRole("form", { name: "Añadir una caja", exact: true });
  const newName = create.getByRole("textbox", { name: "Nueva caja", exact: true });
  await expect(newName).toBeInViewport({ ratio: 1 });
  const old = settings.getByRole("form", { name: "Editar Caja 1", exact: true });
  const other = settings.getByRole("form", { name: "Editar Caja 2", exact: true });
  await expect(old.getByRole("button", { name: "Guardar", exact: true })).toBeDisabled();
  await newName.fill("Caja externa");
  await newName.press("Enter");
  await expect(settings.getByRole("form", { name: "Editar Caja externa", exact: true })).toBeVisible();
  await expect(newName).toHaveValue("");
  await other.getByRole("textbox").fill("Borrador de Caja 2");
  await old.getByRole("textbox").fill("Caja principal");
  await old.getByRole("textbox").press("Enter");
  const renamed = settings.getByRole("form", { name: "Editar Caja principal", exact: true });
  await expect(renamed.getByRole("button", { name: "Guardar", exact: true })).toBeDisabled();
  await expect(other.getByRole("textbox")).toHaveValue("Borrador de Caja 2");
  await expect(settings.getByText("Cambios sin guardar", { exact: true })).toBeVisible();
  expect(writes).toEqual([
    { type: "save_box", cash_box: { id: "", name: "Caja externa", active: true } },
    { type: "save_box", cash_box: { id: "1", name: "Caja principal", active: true } },
  ]);
});
