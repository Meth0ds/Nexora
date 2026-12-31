import { currentReport } from "./report-navigation";
import { expect, test, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange, shiftBookDay, today } from "../../src/money";
import type {
  Action,
  Book,
  CashCount,
  CashCountPage,
  EntryView,
  MovementTemplate,
  Query,
} from "../../src/types";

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
  io: {
    recurrences?: () => unknown[];
    recurrenceWrite?: (action: unknown) => unknown;
    paged?: boolean;
    beforeEntryRead?: (id: string) => Promise<void>;
    beforePendingRead?: () => Promise<void>;
    beforeBookRead?: (query: Query) => Promise<void>;
    beforeReportSnapshot?: () => Promise<void>;
    beforeBookWrite?: (action: Action) => Promise<void>;
    reportPreferences?: () => Promise<
      Extract<Action, { type: "save_report_preferences" }>["preferences"]
    >;
    readCashHistory?: (
      before: number | null,
    ) => Promise<CashCountPage | { code: string; message: string }>;
    beforeTemplateSave?: () => Promise<void>;
    templateListError?: () => string | undefined;
    failCashCountRead?: boolean;
    failSnapshotAfterConflict?: boolean;
  } = {},
) {
  const writes: Action[] = [];
  let latest = fixture;
  let expected = "45000";
  let failSnapshot = false;
  let failBookRead = false;
  const history: CashCount[] = [];
  let ledgerRevision = 0;
  let ledgerView = "";
  const paged = (book: Book, query: Query) => {
    ledgerView = `ledger-view-${++ledgerRevision}`;
    return {
      view: ledgerView,
      summary: { ...book, query, entries: [] },
      page: {
        cursor: { view: ledgerView, page: 0 },
        start: 0,
        entries: book.entries,
        has_previous: false,
        has_next: false,
      },
      movement_count: book.entries.length,
    };
  };
  await page.exposeFunction(
    "nexoraDailyInvoke",
    async (command: string, args: Record<string, unknown> = {}) => {
      switch (command) {
        case "open_ledger":
          if (!io.paged) throw Error("Comando inesperado: " + command);
          return paged(latest, args.query as Query);
        case "ledger_entry":
          await io.beforeEntryRead?.(args.id as string);
          return latest.entries.find(({ id }) => id === args.id);
        case "pending_allocations": {
          if (args.view !== ledgerView) throw Error("Consulta caducada.");
          await io.beforePendingRead?.();
          const pending = latest.entries.filter(
            ({ pending, voided }) => pending && !voided,
          );
          const start = args.after
            ? pending.findIndex(({ id }) => id === args.after) + 1
            : 0;
          const entries = pending.slice(start, start + 50);
          return {
            entries,
            next:
              start + entries.length < pending.length
                ? entries.at(-1)?.id
                : null,
          };
        }
        case "get_book": {
          if (failBookRead) {
            failBookRead = false;
            return {
              code: "READ_FAILED",
              message: "Lectura temporalmente no disponible",
            };
          }
          const query = args.query as Query;
          await io.beforeBookRead?.(query);
          if (!query.text) return { ...latest, query };
          const entries = latest.entries.filter(({ concept }) =>
            concept.toLowerCase().includes(query.text.toLowerCase()),
          );
          const days = latest.days.flatMap((day) => {
            const count = entries.filter(
              ({ date }) => date === day.date,
            ).length;
            return count ? [{ ...day, count }] : [];
          });
          return { ...latest, query, entries, days };
        }
        case "report_preferences":
          return (await io.reportPreferences?.()) ?? null;
        case "report_snapshot": {
          await io.beforeReportSnapshot?.();
          const ids = args.ids as string[] | null;
          return {
            ...latest,
            query: args.query,
            entries: ids
              ? latest.entries.filter(({ id }) => ids.includes(id))
              : latest.entries,
          };
        }
        case "recurrences":
          return io.recurrences?.() ?? [];
        case "possible_duplicate":
          return false;
        case "movement_templates": {
          const message = io.templateListError?.();
          return message ? { code: "READ_FAILED", message } : templates;
        }
        case "cash_count_snapshot":
          if (failSnapshot) {
            failSnapshot = false;
            return {
              code: "READ_FAILED",
              message: "No se pudo consultar el saldo.",
            };
          }
          return {
            id: expected === "45000" ? "draft-initial" : "draft-fresh",
            date,
            expected_cents: expected,
          };
        case "cash_count_history":
          return (
            (await io.readCashHistory?.(args.before as number | null)) ?? {
              items: history,
              next_before: null,
            }
          );
        case "mutate": {
          if (io.recurrenceWrite)
            return io.recurrenceWrite(args.action) ?? "ok";
          const action = args.action as Action;
          if (action.type === "save_settings") {
            writes.push(action);
            await io.beforeBookWrite?.(action);
            latest = { ...latest, settings: action.settings };
            return "settings";
          }
          if (action.type === "save_report_preferences") {
            writes.push(action);
            await io.beforeBookWrite?.(action);
            return "report_preferences";
          }
          if (action.type !== "save_box")
            throw Error("Cambio inesperado: " + action.type);
          writes.push(action);
          const id = action.cash_box.id || "added-box";
          const box = { ...action.cash_box, id };
          latest = {
            ...latest,
            boxes: action.cash_box.id
              ? latest.boxes.map((item) => (item.id === id ? box : item))
              : [...latest.boxes, box],
          };
          return id;
        }
        case "mutate_and_get_book":
        case "mutate_and_open_ledger": {
          const action = args.action as Action;
          writes.push(action);
          await io.beforeBookWrite?.(action);
          if (action.type === "save_movement_template") {
            await io.beforeTemplateSave?.();
            const id = action.id ?? "template-" + writes.length;
            const template = {
              ...action.draft,
              id,
              version: (action.version ?? 0) + 1,
            };
            templates = [
              ...templates.filter((item) => item.id !== id),
              template,
            ];
          } else if (action.type === "delete_movement_template") {
            templates = templates.filter((item) => item.id !== action.id);
          } else if (action.type === "complete_allocation") {
            latest = {
              ...latest,
              generated_at: `allocation-${writes.length}`,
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
              failSnapshot = io.failSnapshotAfterConflict ?? false;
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
            if (io.failCashCountRead) {
              failBookRead = true;
              return {
                code: "WRITE_COMMITTED",
                message: "El arqueo se guardó, pero falló la lectura.",
              };
            }
          }
          return command === "mutate_and_open_ledger"
            ? paged(latest, args.query as Query)
            : { ...latest, query: args.query };
        }
        default:
          throw Error("Comando inesperado: " + command);
      }
    },
  );
  await page.addInitScript((protectedBook) => {
    const call = (
      window as unknown as {
        nexoraDailyInvoke: (command: string, args: unknown) => Promise<unknown>;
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
      renewDailySession() {
        state = {
          ...state,
          revision: 3,
          phase: "unlocked",
          session: "next-book-session",
          autoLocked: false,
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
          if (command === "license_status")
            return { required: false, state: "disabled", canWrite: true };
          if (command === "security_status") return state;
          if (command === "update_configured") return false;
          if (command === "plugin:app|version") return "1.5.13";
          const result = await call(command, args);
          if (result && typeof result === "object" && "code" in result)
            throw result;
          return result;
        },
      },
    });
  }, protectedBook);
  await page.goto("http://127.0.0.1:1422/");
  return writes;
}

test("el rango Material se aplica una vez y conserva filtros y vista al reintentar", async ({
  page,
}) => {
  const reads: Query[] = [];
  let fail = true;
  await desktop(page, preview(query), false, false, [], {
    beforeBookRead: async (requested) => {
      reads.push(requested);
      if (requested.from === "2024-02-29" && fail) {
        fail = false;
        throw new Error("Lectura temporalmente no disponible");
      }
    },
  });
  const summary = page.locator("#applied-period");
  await expect(summary).toBeVisible();
  const previous = await summary.textContent();
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await search.fill("venta");
  await expect(
    page.getByRole("button", { name: "Quitar filtro Búsqueda: venta" }),
  ).toBeVisible();
  const filters = page.getByRole("button", { name: "Filtros", exact: true });
  const range = page.getByRole("button", {
    name: "Rango de fechas",
    exact: true,
  });
  await expect(range).toHaveCount(0);
  await filters.click();
  const panel = page.locator("#book-filters");
  await panel
    .getByRole("button", { name: "Rango de fechas", exact: true })
    .click();
  const start = page.getByRole("textbox", { name: "Desde", exact: true });
  const end = page.getByRole("textbox", { name: "Hasta", exact: true });
  await expect(start).toBeFocused();
  await end.clear();
  await start.fill("31/02/2024");
  await expect(start).toHaveAccessibleDescription(
    "Introduce una fecha válida (DD/MM/AAAA).",
  );
  await start.fill("29/02/2024");
  await end.fill("2024-02-28");
  await expect(end).toHaveAccessibleDescription(
    "La fecha inicial debe ser anterior o igual a la final.",
  );
  await expect(summary).toHaveText(previous!);
  await end.fill("2024-03-02");
  const retry = page.getByRole("button", { name: "Reintentar consulta" });
  await expect(retry).toBeVisible();
  await expect(summary).toHaveText(previous!);
  expect(reads.filter(({ from }) => from === "2024-02-29")).toHaveLength(1);
  await retry.click();
  await expect(summary).toContainText("2024");
  expect(reads.filter(({ from }) => from === "2024-02-29")).toEqual([
    expect.objectContaining({ to: "2024-03-02", text: "venta" }),
    expect.objectContaining({ to: "2024-03-02", text: "venta" }),
  ]);
  await page.getByRole("radio", { name: "Vista por día" }).press("Space");
  await expect(range).toHaveCount(0);
  await page.getByRole("radio", { name: "Resumen diario" }).press("Space");
  await expect(summary).toContainText("2024");
  await expect(search).toHaveValue("venta");
});

test("Hoy vuelve desde otro mes y un rango manual sin cambiar los filtros", async ({
  page,
}) => {
  const reads: Query[] = [];
  const currentDate = "2024-06-15";
  await page.clock.install({ time: new Date(2024, 5, 15, 12) });
  const fixture = preview(query);
  fixture.settings!.opening_date = "2024-01-01";
  await desktop(page, fixture, false, false, [], {
    beforeBookRead: async (requested) => {
      reads.push(requested);
    },
  });

  const panel = page.locator("#book-filters");
  const period = page.getByRole("combobox", { name: "Periodo", exact: true });
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await period.click();
  await page.getByRole("option", { name: "Mes anterior", exact: true }).click();
  await expect(page.locator("#applied-period")).toContainText("may 2024");
  await search.fill("venta");
  await expect(
    page.getByRole("button", { name: "Quitar filtro Búsqueda: venta" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  const firstBox = panel.getByRole("checkbox", { name: "Caja 1", exact: true });
  await firstBox.check();
  await expect.poll(() => reads.at(-1)?.boxes.length).toBe(1);
  const boxes = reads.at(-1)!.boxes;

  const goToday = panel.getByRole("button", { name: "Hoy", exact: true });
  await goToday.press("Enter");
  await expect(period).toHaveText("Hoy");
  await expect(goToday).toBeFocused();
  await expect(goToday).toBeDisabled();
  await expect(firstBox).toBeChecked();
  await expect(
    page.getByRole("heading", { name: "No hay coincidencias" }),
  ).toBeVisible();
  expect(reads.at(-1)).toMatchObject({
    from: currentDate,
    to: currentDate,
    text: "venta",
    boxes,
  });

  await page.setViewportSize({ width: 320, height: 480 });
  const range = panel.getByRole("button", {
    name: "Rango de fechas",
    exact: true,
  });
  await range.click();
  const start = panel.getByRole("textbox", { name: "Desde", exact: true });
  await start.fill("2024-06-01");
  await expect.poll(() => reads.at(-1)?.from).toBe("2024-06-01");
  await expect(goToday).toBeEnabled();
  await expect(goToday).toBeInViewport();

  // Fill and activate in the same event loop turn to exercise the pending debounce.
  await panel.evaluate((element) => {
    const end = element.querySelector<HTMLInputElement>(
      "input[aria-label='Hasta']",
    )!;
    end.value = "20/06/2024";
    end.dispatchEvent(new Event("input", { bubbles: true }));
    const today = Array.from(element.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Hoy",
    )!;
    today.click();
  });
  await expect(start).toHaveCount(0);
  await expect(goToday).toBeDisabled();
  await expect(goToday).toBeFocused();
  await expect(search).toHaveValue("venta");
  await expect(firstBox).toBeChecked();
  await expect
    .poll(() => reads.at(-1))
    .toMatchObject({
      from: currentDate,
      to: currentDate,
      text: "venta",
      boxes,
    });
  await page.clock.runFor(350);
  expect(reads.some(({ to }) => to === "2024-06-20")).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
});

test("Hoy vuelve a habilitarse al cambiar de día y permite reintentar la consulta", async ({
  page,
}) => {
  const previousDate = "2024-06-15";
  const nextDate = "2024-06-16";
  const reads: Query[] = [];
  let fail = true;
  await page.clock.install({ time: new Date(2024, 5, 15, 23, 59) });
  await desktop(page, preview(query), false, false, [], {
    beforeBookRead: async (requested) => {
      reads.push(requested);
      if (requested.from === nextDate && fail) {
        fail = false;
        throw new Error("Lectura temporalmente no disponible");
      }
    },
  });
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  const goToday = page
    .locator("#book-filters")
    .getByRole("button", { name: "Hoy", exact: true });
  const summary = page.locator("#applied-period");
  await goToday.press("Enter");
  await expect(goToday).toBeDisabled();
  await expect.poll(() => reads.at(-1)?.from).toBe(previousDate);
  await expect(summary).toContainText("15 jun 2024");

  await page.clock.fastForward(120_000);
  await expect(goToday).toBeEnabled();
  await goToday.press("Enter");
  const retry = page.getByRole("button", { name: "Reintentar consulta" });
  await expect(retry).toBeVisible();
  await expect(summary).toContainText("15 jun 2024");
  await retry.click();
  await expect(summary).toContainText("16 jun 2024");
  await expect(goToday).toBeDisabled();
  expect(
    reads.filter(({ from }) => from === nextDate).map(({ to }) => to),
  ).toEqual([nextDate, nextDate]);
});

test("los calendarios Material seleccionan un día inclusivo y un mes completo", async ({
  page,
}) => {
  const reads: Query[] = [];
  await desktop(page, preview(query), false, false, [], {
    beforeBookRead: async (requested) => {
      reads.push(requested);
    },
  });
  const period = page.getByRole("combobox", { name: "Periodo", exact: true });
  await period.click();
  await page.getByRole("option", { name: "Mes concreto" }).click();
  const monthCalendar = page.getByRole("dialog", { name: "Mes", exact: true });
  await expect(monthCalendar).toBeVisible();
  await monthCalendar
    .getByRole("button", { name: "2024", exact: true })
    .click();
  await monthCalendar
    .getByRole("button", { name: "febrero de 2024", exact: true })
    .click();
  await expect(monthCalendar).toHaveCount(0);
  await expect
    .poll(() => reads.at(-1))
    .toMatchObject({ from: "2024-02-01", to: "2024-02-29" });

  await page.setViewportSize({ width: 320, height: 480 });
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  const chooseRange = page.getByRole("button", {
    name: "Rango de fechas",
    exact: true,
  });
  await chooseRange.click();
  const toggle = page.getByRole("button", {
    name: "Abrir calendario: Rango de fechas",
    exact: true,
  });
  const calendar = page.getByRole("dialog", {
    name: "Rango de fechas",
    exact: true,
  });
  await toggle.press("Enter");
  await expect(calendar).toBeInViewport({ ratio: 0.98 });
  await expect(calendar.getByRole("columnheader").first()).toHaveAccessibleName(
    "lunes",
  );
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await toggle.press("Enter");
  const day = calendar.getByRole("button", { name: /29 de febrero de 2024/ });
  await day.click();
  await expect(calendar).toBeVisible();
  await day.click();
  await expect(calendar).toHaveCount(0);
  await expect
    .poll(() => reads.filter(({ from }) => from === "2024-02-29"))
    .toMatchObject([{ from: "2024-02-29", to: "2024-02-29" }]);
  await expect(
    page.getByRole("textbox", { name: "Desde", exact: true }),
  ).toHaveValue("29/02/2024");
  await expect(
    page.getByRole("textbox", { name: "Hasta", exact: true }),
  ).toHaveValue("29/02/2024");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
});

test.describe("fechas civiles en una zona con un día omitido", () => {
  test.use({ timezoneId: "Pacific/Apia" });

  test("el rango conserva y permite elegir el 30 de diciembre de 2011", async ({
    page,
  }) => {
    const reads: Query[] = [];
    await desktop(page, preview(query), false, false, [], {
      beforeBookRead: async (requested) => {
        reads.push(requested);
      },
    });
    const filters = page.getByRole("button", { name: "Filtros", exact: true });
    const toggle = page.getByRole("button", {
      name: "Rango de fechas",
      exact: true,
    });
    await filters.click();
    await toggle.click();
    const start = page.getByRole("textbox", { name: "Desde", exact: true });
    const end = page.getByRole("textbox", { name: "Hasta", exact: true });
    await start.fill("01/12/2011");
    await end.fill("31/12/2011");
    // Closing immediately after completing valid fields keeps the new range.
    await filters.click();
    await expect
      .poll(() => reads.at(-1))
      .toMatchObject({
        from: "2011-12-01",
        to: "2011-12-31",
      });
    await filters.click();
    await toggle.click();
    await page
      .getByRole("button", { name: "Abrir calendario: Rango de fechas" })
      .click();
    const calendar = page.getByRole("dialog", {
      name: "Rango de fechas",
      exact: true,
    });
    const skipped = calendar.getByRole("button", {
      name: /30 de diciembre de 2011/,
    });
    await skipped.click();
    await skipped.click();
    await expect
      .poll(() => reads.at(-1))
      .toMatchObject({
        from: "2011-12-30",
        to: "2011-12-30",
      });
    await expect(start).toHaveValue("30/12/2011");
    await expect(end).toHaveValue("30/12/2011");
    await expect(page.locator("#applied-period")).toContainText("30 dic 2011");
  });
});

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

test("guardar y pasar al siguiente espera la lectura paginada de pendientes", async ({
  page,
}) => {
  const book = preview(query);
  book.entries = [
    movement("first", "Primera recaudación", ["1", "2"]),
    movement("second", "Segunda recaudación", ["1", "2"]),
  ];
  book.totals.pending_count = 2;
  let reads = 0;
  let releaseRead!: () => void;
  const delayed = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const writes = await desktop(page, book, false, false, [], {
    paged: true,
    async beforePendingRead() {
      if (++reads > 1) await delayed;
    },
  });
  await page.getByRole("button", { name: "Revisar pendientes (2)" }).click();
  await page
    .getByRole("button", { name: "Completar desglose de Primera recaudación" })
    .click();
  const editor = page.getByRole("dialog", { name: "Completar desglose" });
  await editor.getByLabel("Importe Caja 1").fill("10");
  await editor.getByLabel("Importe Caja 2").fill("20");
  await editor
    .getByRole("button", { name: "Guardar y pasar al siguiente" })
    .click();
  await expect(editor).toHaveCount(0);
  await expect(
    page.getByText("Cargando las recaudaciones pendientes…"),
  ).toBeVisible();
  expect(writes).toHaveLength(1);
  releaseRead();
  await expect(
    editor.getByText("Segunda recaudación", { exact: false }),
  ).toBeVisible();
  expect(writes).toHaveLength(1);
});

test("los desgloses siguientes se cargan por cursor y se pueden reintentar", async ({
  page,
}) => {
  const book = preview(query);
  book.entries = Array.from({ length: 51 }, (_, index) =>
    movement(`allocation-${index}`, `Pendiente ${index + 1}`, ["1", "2"]),
  );
  book.totals.pending_count = 51;
  let reads = 0;
  await desktop(page, book, false, false, [], {
    paged: true,
    async beforePendingRead() {
      if (++reads === 2) throw Error("Fallo temporal de lectura");
    },
  });
  await page.getByRole("button", { name: "Revisar pendientes (51)" }).click();
  const dialog = page.getByRole("dialog", { name: "Revisar pendientes" });
  const first = dialog.getByRole("button", {
    name: "Completar desglose de Pendiente 1",
    exact: true,
  });
  const last = dialog.getByRole("button", {
    name: "Completar desglose de Pendiente 51",
  });
  await expect(first).toBeVisible();
  await expect(last).toHaveCount(0);
  await dialog.getByRole("button", { name: "Mostrar más" }).click();
  await expect(dialog.getByText("Fallo temporal de lectura")).toBeVisible();
  await expect(first).toBeVisible();
  await dialog.getByRole("button", { name: "Reintentar" }).click();
  await expect(last).toBeVisible();
  await expect(first).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: "Mostrar más" })).toHaveCount(
    0,
  );
  expect(reads).toBe(3);
});

test("el bloqueo automático cierra un arqueo sin guardar datos", async ({
  page,
}) => {
  const writes = await desktop(page, preview(query), false, true);
  await page.getByRole("button", { name: "Herramientas", exact: true }).click();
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

test("el bloqueo descarta la jornada, sus filtros y una respuesta pendiente", async ({
  page,
}) => {
  const tomorrow = shiftBookDay(date, 1)!;
  let release!: () => void;
  let requested = false;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await desktop(page, preview(query), false, true, [], {
    beforeBookRead: async ({ from }) => {
      if (from !== tomorrow) return;
      requested = true;
      await delayed;
    },
  });
  const title = page.locator("#book-day-title time");
  const day = page.getByRole("radio", { name: "Vista por día" });
  await day.press("Space");
  await expect(title).toHaveAttribute("datetime", date);
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await search.fill("Filtro diario privado");
  await expect(
    page.getByRole("button", {
      name: "Quitar filtro Búsqueda: Filtro diario privado",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Día siguiente" }).press("Enter");
  await expect.poll(() => requested).toBe(true);
  await page.evaluate(() =>
    (window as unknown as { expireDailySession(): void }).expireDailySession(),
  );
  await expect(
    page.getByText("El libro se ha bloqueado por inactividad."),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { renewDailySession(): void }).renewDailySession(),
  );
  await expect(
    page.getByRole("radio", { name: "Movimientos", exact: true }),
  ).toBeChecked();
  release();
  await expect(title).toHaveCount(0);
  await day.press("Space");
  await expect(title).toHaveAttribute("datetime", date);
  await expect(search).toHaveValue("");
});

test("una lectura de edición anterior al bloqueo no impide abrir el editor en la nueva sesión", async ({
  page,
}) => {
  const book = preview(query);
  book.entries = [
    movement("first", "Primera compra"),
    { ...movement("second", "Segunda compra"), position: 2 },
  ];
  book.days = [
    {
      date,
      count: 2,
      opening_cents: "51000",
      closing_cents: "45000",
      income_cents: "0",
      outgoing_cents: "6000",
      adjustment_cents: "0",
    },
  ];
  const reads: string[] = [];
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes = await desktop(page, book, false, true, [], {
    paged: true,
    beforeEntryRead: async (id) => {
      reads.push(id);
      if (id === "first") await delayed;
    },
  });
  const editor = page.getByRole("dialog", { name: "Editar movimiento" });
  try {
    await page.locator("#entry-first .concept-button").click();
    await expect.poll(() => reads).toEqual(["first"]);
    await page.evaluate(() =>
      (
        window as unknown as { expireDailySession(): void }
      ).expireDailySession(),
    );
    await expect(
      page.getByText("El libro se ha bloqueado por inactividad."),
    ).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as { renewDailySession(): void }).renewDailySession(),
    );
    await page.locator("#entry-second .concept-button").click();
    await expect
      .poll(() => reads, { timeout: 3000 })
      .toEqual(["first", "second"]);
    await expect(editor).toBeVisible();
  } finally {
    release();
  }
  await expect(
    editor.getByRole("combobox", { name: "Concepto", exact: true }),
  ).toHaveValue("Segunda compra");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  expect(writes).toEqual([]);
});

test("una petición de orden anterior al bloqueo no deja un error en la sesión nueva", async ({
  page,
}) => {
  const book = preview(query);
  book.entries = [
    movement("first", "Primera compra"),
    { ...movement("second", "Segunda compra"), position: 2 },
  ];
  book.days = [
    {
      date,
      count: 2,
      opening_cents: "51000",
      closing_cents: "45000",
      income_cents: "0",
      outgoing_cents: "6000",
      adjustment_cents: "0",
    },
  ];
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes = await desktop(page, book, false, true, [], {
    beforeBookWrite: async ({ type }) => {
      if (type !== "move_entry") return;
      await delayed;
      throw new Error("Orden de la sesión anterior.");
    },
  });
  await page.evaluate(() => {
    const bridge = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args: unknown): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    bridge.invoke = async (command, args) => {
      try {
        return await invoke(command, args);
      } finally {
        if (command === "mutate_and_get_book")
          requestAnimationFrame(() => {
            document.body.dataset.testMoveFinished = "true";
          });
      }
    };
  });
  await page
    .getByRole("button", { name: "Reordenar Segunda compra" })
    .press("ArrowUp");
  await expect.poll(() => writes.length).toBe(1);
  await page.evaluate(() =>
    (window as unknown as { expireDailySession(): void }).expireDailySession(),
  );
  await expect(
    page.getByText("El libro se ha bloqueado por inactividad."),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { renewDailySession(): void }).renewDailySession(),
  );
  await expect(
    page.getByRole("button", { name: "Reordenar Segunda compra" }),
  ).toBeVisible();
  release();
  await expect(page.locator("body")).toHaveAttribute(
    "data-test-move-finished",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "Reintentar orden" }),
  ).toHaveCount(0);
});

test("el arqueo vuelve a confirmar si cambia el saldo y conserva el recuento en el historial", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 660 });
  const writes = await desktop(page, preview(query), true, false, [], {
    failSnapshotAfterConflict: true,
  });
  await page.getByRole("button", { name: /^(Navegación|Menú)/ }).press("Enter");
  await page.getByRole("tab", { name: "Herramientas" }).press("Enter");
  await page.getByRole("button", { name: "Cuadrar efectivo" }).press("Enter");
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
  const retry = count.getByRole("button", { name: "Reintentar", exact: true });
  await expect(count.getByRole("alert")).toContainText(
    "No se pudo consultar el saldo.",
  );
  await expect(retry).toBeFocused({ timeout: 3000 });
  await page.keyboard.press("Enter");
  await expect(count.getByText("Falta 40,00 €", { exact: true })).toBeVisible();
  const notice = count.getByText(
    "La fecha o el saldo del fondo han cambiado.",
    { exact: false },
  );
  await expect(notice).toBeFocused();
  await expect(notice).toBeInViewport();
  await expect(
    count.getByRole("button", { name: "Confirmar ajuste" }),
  ).toHaveCount(0);
  expect(writes).toHaveLength(1);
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

test("el arqueo retoma el recuento y recupera una escritura confirmada sin repetir el ajuste", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  const writes = await desktop(page, preview(query), false, false, [], {
    failCashCountRead: true,
  });
  await page
    .getByRole("button", { name: "Herramientas", exact: true })
    .press("Enter");
  await page.getByRole("menuitem", { name: "Cuadrar efectivo" }).press("Enter");
  const count = page.getByRole("dialog", { name: "Cuadrar efectivo" });
  const history = page.getByRole("dialog", { name: "Historial de arqueos" });
  const amount = count.getByLabel("Efectivo contado", { exact: true });
  await amount.fill("420,00");
  await count
    .getByRole("button", { name: "Historial", exact: true })
    .press("Enter");
  await expect(history.getByText("No hay arqueos guardados.")).toBeVisible();
  await history
    .getByRole("button", { name: "Volver al recuento", exact: true })
    .press("Enter", { timeout: 3000 });
  await expect(amount).toHaveValue("420,00");
  await expect(amount).toBeFocused();
  const adjust = count.getByRole("button", {
    name: "Guardar y ajustar el fondo",
    exact: true,
  });
  await adjust.press("Enter");
  const reason = count.getByLabel("Motivo del ajuste", { exact: true });
  await expect(reason).toBeFocused();
  await reason.fill("Diferencia revisada");
  await count
    .getByRole("button", { name: "Volver", exact: true })
    .press("Enter");
  await expect(adjust).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(reason).toHaveValue("Diferencia revisada");
  await count
    .getByRole("button", { name: "Confirmar ajuste", exact: true })
    .press("Enter");
  const refresh = count.getByRole("button", {
    name: "Actualizar libro",
    exact: true,
  });
  await expect(refresh).toBeFocused();
  await expect(refresh).toBeInViewport();
  await expect(count.getByRole("alert")).toContainText(
    "El arqueo ya está guardado",
  );
  await page.keyboard.press("Enter");
  await expect(count.getByRole("alert")).toContainText("Vuelve a intentarlo");
  await expect(refresh).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    history.getByText("Falta 30,00 €", { exact: true }),
  ).toBeVisible();
  await expect(
    history.getByRole("heading", { name: "Historial de arqueos" }),
  ).toBeFocused();
  expect(writes).toHaveLength(1);
});

test("el historial de arqueos conserva la página y el foco durante un reintento", async ({
  page,
}) => {
  const cursors: (number | null)[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  const row = (seq: number, counted_cents: string): CashCount => ({
    seq,
    recorded_at: `${date}T10:00:00Z`,
    adjustment_entry_id: null,
    adjustment_voided: false,
    details: {
      id: `count-${seq}`,
      date,
      counted_cents,
      expected_cents: "45000",
      denominations: null,
      adjustment_reason: null,
    },
  });
  await desktop(page, preview(query), false, false, [], {
    readCashHistory: async (before) => {
      cursors.push(before);
      if (before === null) return { items: [row(3, "45000")], next_before: 3 };
      if (cursors.length === 2)
        return {
          code: "READ_FAILED",
          message: "No se pudo consultar la página.",
        };
      await pending;
      return { items: [row(2, "43000"), row(1, "42000")], next_before: null };
    },
  });
  await page
    .getByRole("button", { name: "Más acciones del libro" })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Historial de arqueos" })
    .press("Enter");
  const history = page.getByRole("dialog", { name: "Historial de arqueos" });
  await history
    .getByRole("button", { name: "Ver arqueos anteriores" })
    .press("Enter");
  const retry = history.getByRole("button", {
    name: "Reintentar",
    exact: true,
  });
  try {
    await expect(history.getByRole("alert")).toContainText(
      "No se pudo consultar la página.",
    );
    await expect(retry).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(retry).toBeDisabled();
    await expect(retry).toBeFocused();
    await expect(history.getByRole("alert")).toContainText(
      "No se pudo consultar la página.",
    );
    await expect(history.getByRole("listitem")).toHaveCount(1);
  } finally {
    release();
  }
  await expect(history.getByRole("listitem")).toHaveCount(3);
  await expect(
    history.getByRole("listitem").filter({ hasText: "Falta 20,00 €" }),
  ).toBeFocused();
  await expect(history.getByRole("alert")).toHaveCount(0);
  expect(cursors).toEqual([null, 3, 3]);
});

test("crea, busca, edita y aplica una plantilla variable sin guardar el borrador", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 600 });
  const writes = await desktop(page, preview(query));
  const openTemplates = async () => {
    await page.getByRole("button", { name: "Más acciones del libro" }).click();
    await page
      .getByRole("menuitem", { name: "Plantillas de movimientos" })
      .click();
  };
  await openTemplates();
  const manager = page.getByRole("dialog", {
    name: "Plantillas de movimientos",
  });
  await manager.getByRole("button", { name: "Nueva plantilla" }).click();
  const editor = page.getByRole("dialog", { name: "Nueva plantilla" });
  await expect(editor.getByLabel("Nombre de la plantilla")).toBeFocused();
  await editor.getByLabel("Nombre de la plantilla").fill("Material habitual");
  await editor
    .getByLabel("Concepto", { exact: true })
    .fill("Compra de material");
  await editor.getByLabel("Categoría").fill("Oficina");
  await editor.getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(
    manager.getByRole("button", { name: "Nueva plantilla", exact: true }),
  ).toBeFocused({ timeout: 3000 });
  await manager.getByLabel("Buscar plantillas").fill("sin coincidencias");
  await expect(
    manager.getByText("No hay plantillas que coincidan con la búsqueda."),
  ).toBeVisible();
  await manager.getByLabel("Buscar plantillas").fill("material");
  await manager
    .getByRole("button", { name: "Editar Material habitual" })
    .click();
  await page
    .getByRole("dialog", { name: "Editar plantilla" })
    .getByLabel("Observaciones")
    .fill("Pedir factura");
  await page.getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(
    manager.getByRole("button", {
      name: "Editar Material habitual",
      exact: true,
    }),
  ).toBeFocused({ timeout: 3000 });
  await manager.getByRole("button", { name: "Usar Material habitual" }).click();
  const entry = page.getByRole("dialog", { name: "Nueva salida" });
  await expect(entry.getByLabel("Concepto")).toHaveValue("Compra de material");
  await expect(entry.getByLabel("Importe", { exact: true })).toHaveValue("");
  await expect(entry.getByLabel("Fecha", { exact: true })).toHaveValue(
    date.split("-").reverse().join("/"),
  );
  await expect(entry.getByLabel("Observaciones")).toHaveValue("Pedir factura");
  expect(writes.map((action) => action.type)).toEqual([
    "save_movement_template",
    "save_movement_template",
  ]);
  await entry.getByRole("button", { name: "Cancelar" }).click();
  await openTemplates();
  await manager
    .getByRole("button", { name: "Eliminar Material habitual" })
    .click();
  await page.getByRole("button", { name: "Eliminar", exact: true }).click();
  await expect(
    manager.getByText("Todavía no hay plantillas para esta selección."),
  ).toBeVisible();
  await expect(manager.getByLabel("Buscar plantillas")).toBeFocused({
    timeout: 3000,
  });
  expect(writes[2]).toMatchObject({
    type: "delete_movement_template",
    version: 2,
  });
});

test("editar una plantilla conserva la búsqueda y bloquea cambios hasta confirmar el guardado", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  const template: MovementTemplate = {
    id: "material",
    version: 1,
    name: "Material habitual",
    kind: "expense",
    concept: "Compra de material",
    category: "Oficina",
    notes: "Nota original",
    boxes: [],
    split: false,
    fixed_cents: null,
    allocations: [],
  };
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  let started!: () => void;
  const saving = new Promise<void>((resolve) => (started = resolve));
  let listReads = 0;
  const writes = await desktop(page, preview(query), false, false, [template], {
    beforeTemplateSave: () => {
      started();
      return pending;
    },
    templateListError: () =>
      ++listReads === 2 ? "No se pudo leer la lista de plantillas." : undefined,
  });
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page
    .getByRole("menuitem", { name: "Plantillas de movimientos" })
    .click();
  const manager = page.getByRole("dialog", {
    name: "Plantillas de movimientos",
  });
  const search = manager.getByLabel("Buscar plantillas");
  await search.fill("habitual");
  const edit = manager.getByRole("button", {
    name: "Editar Material habitual",
    exact: true,
  });
  await edit.press("Enter");
  const editor = page.getByRole("dialog", { name: "Editar plantilla" });
  await editor
    .getByRole("button", { name: "Cancelar", exact: true })
    .press("Enter");
  await expect(edit).toBeFocused({ timeout: 3000 });
  await expect(search).toHaveValue("habitual");
  await page.keyboard.press("Enter");
  await editor.getByLabel("Nombre de la plantilla").fill("Compras mensuales");
  const notes = editor.getByLabel("Observaciones");
  await notes.fill("Nota al guardar");
  try {
    await editor
      .getByRole("button", { name: "Guardar plantilla", exact: true })
      .press("Enter");
    await saving;
    await expect(
      editor.getByRole("button", { name: "Guardar plantilla", exact: true }),
    ).toBeDisabled();
    await expect(editor.locator("form")).toHaveAttribute("inert", "");
    const acceptsFocus = await notes.evaluate((field) => {
      (field as HTMLElement).focus();
      return document.activeElement === field;
    });
    expect(acceptsFocus).toBe(false);
  } finally {
    release();
  }
  await expect(manager.getByRole("alert")).toContainText(
    "El cambio ya está guardado",
  );
  const retry = manager.getByRole("button", {
    name: "Actualizar lista",
    exact: true,
  });
  await expect(retry).toBeFocused();
  await expect(retry).toBeInViewport({ ratio: 0.98 });
  await page.keyboard.press("Enter");
  await expect(search).toHaveValue("habitual");
  await expect(search).toBeFocused();
  await expect(
    manager.getByText("No hay plantillas que coincidan con la búsqueda."),
  ).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    type: "save_movement_template",
    id: "material",
    version: 1,
    draft: { name: "Compras mensuales", notes: "Nota al guardar" },
  });
});

test("al quitar el desglose se guarda la suma actual de las cajas", async ({
  page,
}) => {
  const writes = await desktop(page, preview(query));
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Nueva entrada" });
  const amount = editor.getByLabel("Importe", { exact: true });
  await editor.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await amount.fill("100");
  await editor.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
  await editor.getByLabel("Importe Caja 1").fill("12,10");
  await editor.getByLabel("Importe Caja 2").fill("30,05");
  await editor.getByRole("radio", { name: "Sin desglose" }).click();
  await expect(amount).toHaveValue("42,15");
  await editor.getByRole("radio", { name: "Por caja", exact: true }).click();
  await expect(editor.getByLabel("Importe Caja 1")).toHaveValue("12,10");
  await editor.getByLabel("Importe Caja 2").fill("20,50");
  await editor.getByRole("radio", { name: "Sin desglose" }).click();
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(writes).toMatchObject([
    {
      type: "save_entry",
      entry: {
        cents: "3260",
        allocated: false,
        allocations: [],
        boxes: ["1", "2"],
      },
    },
  ]);
});

test("al cambiar una recaudación a otra entrada se conserva el total y se retiran las cajas", async ({
  page,
}) => {
  const writes = await desktop(page, preview(query));
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Nueva entrada" });
  await editor.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await editor.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
  await editor.getByLabel("Importe Caja 1").fill("0,10");
  await editor.getByLabel("Importe Caja 2").fill("0,20");
  await editor.getByRole("combobox", { name: "Clase", exact: true }).click();
  await page.getByRole("option", { name: "Otra entrada", exact: true }).click();
  await expect(editor.getByLabel("Importe", { exact: true })).toHaveValue(
    "0,30",
  );
  await editor.getByLabel("Concepto", { exact: true }).fill("Cambio");
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(writes).toMatchObject([
    {
      type: "save_entry",
      entry: {
        kind: "other_income",
        cents: "30",
        allocated: false,
        allocations: [],
        boxes: [],
      },
    },
  ]);
});

test("una plantilla fija conserva la parte de la caja restante y suma los importes al quitar el desglose", async ({
  page,
}) => {
  const writes = await desktop(page, preview(query), false, false, [
    {
      id: "split",
      version: 1,
      name: "Dos cajas",
      kind: "collection",
      concept: "Cierre",
      category: "",
      notes: "",
      boxes: ["1", "2"],
      split: true,
      fixed_cents: "3000",
      allocations: [
        { box_id: "1", cents: "1000" },
        { box_id: "2", cents: "2000" },
      ],
    },
  ]);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page
    .getByRole("menuitem", { name: "Plantillas de movimientos" })
    .click();
  await page.getByRole("button", { name: "Editar Dos cajas" }).click();
  const editor = page.getByRole("dialog", { name: "Editar plantilla" });
  const box = editor.getByRole("checkbox", { name: "Caja 1", exact: true });
  const amount = editor.getByLabel("Importe", { exact: true });
  await box.uncheck();
  await expect(amount).toHaveValue("20,00");
  await amount.fill("25,70");
  await box.check();
  await expect(editor.getByLabel("Importe Caja 2")).toHaveValue("25,70");
  await editor.getByRole("combobox", { name: "Distribución" }).click();
  await page.getByRole("option", { name: "Sin desglose" }).click();
  await expect(amount).toHaveValue("35,70");
  await editor.getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(editor).toHaveCount(0);
  expect(writes).toMatchObject([
    {
      type: "save_movement_template",
      draft: {
        fixed_cents: "3570",
        split: false,
        allocations: [],
        boxes: ["1", "2"],
      },
    },
  ]);
});

test("guarda los importes por caja desde el libro y solicita confirmación al sustituir un borrador", async ({
  page,
}) => {
  const book = preview(query);
  book.entries = [
    {
      ...movement("source", "Cierre habitual", ["1", "2"]),
      notes: "",
      allocated: true,
      pending: false,
      allocations: [
        { box_id: "1", cents: "1000" },
        { box_id: "2", cents: "2000" },
      ],
    },
  ];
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
  const row = page.getByRole("button", {
    name: "Acciones Cierre habitual",
    exact: true,
  });
  await row.click();
  await page.getByRole("menuitem", { name: "Guardar como plantilla" }).click();
  const editor = page.getByRole("dialog", { name: "Nueva plantilla" });
  await editor.getByLabel("Nombre de la plantilla").fill("Cierre diario");
  await expect(editor.getByLabel("Importe Caja 1")).toHaveValue("10,00");
  await expect(editor.getByLabel("Importe Caja 2")).toHaveValue("20,00");
  await editor.getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(editor).toHaveCount(0);
  expect(writes[0]).toMatchObject({
    type: "save_movement_template",
    draft: { fixed_cents: "3000", boxes: ["1", "2"], split: true },
  });

  await row.click();
  await page.getByRole("menuitem", { name: "Ver detalle" }).click();
  await page
    .getByRole("complementary", { name: "Detalle del movimiento" })
    .getByRole("button", { name: "Duplicar movimiento" })
    .click();
  const duplicate = page.getByRole("dialog", { name: "Duplicar movimiento" });
  await expect(duplicate.getByLabel("Importe Caja 1")).toHaveValue("10,00");
  await duplicate.getByRole("button", { name: "Cancelar" }).click();

  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  await entry.getByLabel("Concepto").fill("Borrador");
  const pick = async () => {
    await entry.getByRole("button", { name: "Usar plantilla" }).click();
    await page
      .getByRole("dialog", { name: "Usar plantilla" })
      .getByRole("button", { name: "Usar Cierre diario" })
      .click();
  };
  await pick();
  await page
    .getByRole("dialog", { name: "¿Sustituir los datos del movimiento?" })
    .getByRole("button", { name: "Cancelar" })
    .click();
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
    entry: {
      id: "",
      version: 0,
      date,
      concept: "Cierre habitual",
      cents: "3000",
      boxes: ["1", "2"],
    },
  });
});

test("usar una plantilla con cajas inactivas conserva el importe y exige revisar las cajas", async ({
  page,
}) => {
  const book = preview(query);
  book.boxes.find((box) => box.id === "2")!.active = false;
  const writes = await desktop(page, book, false, false, [
    {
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
      allocations: [
        { box_id: "1", cents: "1000" },
        { box_id: "2", cents: "2000" },
      ],
    },
  ]);
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  await entry.getByRole("button", { name: "Usar plantilla" }).click();
  const picker = page.getByRole("dialog", { name: "Usar plantilla" });
  await expect(
    picker.getByText("Contiene cajas inactivas.", { exact: false }),
  ).toBeVisible();
  await picker
    .getByRole("button", { name: "Usar Recaudación anterior" })
    .click();
  await expect(
    entry.getByText("La plantilla usa cajas inactivas.", { exact: false }),
  ).toBeVisible();
  await expect(
    entry.getByRole("checkbox", { name: "Caja 1", exact: true }),
  ).not.toBeChecked();
  await expect(
    entry.getByRole("checkbox", { name: "Caja 2", exact: true }),
  ).toHaveCount(0);
  await expect(entry.getByLabel("Importe", { exact: true })).toHaveValue(
    "30,00",
  );
  await entry.getByLabel("Importe", { exact: true }).fill("40");
  await expect(
    entry.getByText("Importe de referencia: 30,00 €.", { exact: false }),
  ).toBeVisible();
  await entry.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(entry.getByText("Selecciona al menos una caja.")).toBeVisible();
  expect(writes).toHaveLength(0);
});

test("el arqueo mantiene visibles las acciones y ambos modos caben en una ventana baja", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await desktop(page, preview(query));
  await page.getByRole("button", { name: /^(Navegación|Menú)/ }).click();
  await page.getByRole("tab", { name: "Herramientas" }).click();
  await page.getByRole("button", { name: "Cuadrar efectivo" }).click();
  const dialog = page.getByRole("dialog", { name: "Cuadrar efectivo" });
  await dialog.getByLabel("Efectivo contado", { exact: true }).fill("100");
  const save = dialog.getByRole("button", {
    name: "Guardar arqueo",
    exact: true,
  });
  const adjust = dialog.getByRole("button", {
    name: "Guardar y ajustar el fondo",
  });
  await expect(save).toBeEnabled();
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(adjust).toBeInViewport({ ratio: 1 });
  const modes = dialog.getByRole("radiogroup", {
    name: "Forma de contar el efectivo",
  });
  const overflow = () =>
    modes.evaluate((group) => group.scrollWidth - group.clientWidth);
  expect(await overflow()).toBeLessThanOrEqual(1);
  const coins = modes.getByRole("radio", { name: "Billetes y monedas" });
  const initialPosition = (await coins.boundingBox())!.x;
  await modes.getByRole("radio", { name: "Importe total" }).press("ArrowRight");
  await expect(coins).toBeChecked();
  await expect(coins).toBeFocused();
  expect(await overflow()).toBeLessThanOrEqual(1);
  expect(
    Math.abs((await coins.boundingBox())!.x - initialPosition),
  ).toBeLessThanOrEqual(1);
  const lastCoin = dialog.getByLabel("Cantidad de 2,00 €", { exact: true });
  await lastCoin.click();
  await lastCoin.fill("1");
  await expect(lastCoin).toHaveValue("1");
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(adjust).toBeInViewport({ ratio: 1 });
});

test("el título de Plantillas deja sitio para cerrar y los nombres largos de cajas se leen completos", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const book = preview(query);
  const boxName = "Caja de recaudación de actividades extraordinarias";
  book.boxes[0].name = boxName;
  await desktop(page, book);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page
    .getByRole("menuitem", { name: "Plantillas de movimientos" })
    .click();
  const manager = page.getByRole("dialog", {
    name: "Plantillas de movimientos",
  });
  const title = manager.getByRole("heading", {
    name: "Plantillas de movimientos",
  });
  const close = manager.getByRole("button", { name: "Cerrar ventana" });
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(close).toBeInViewport({ ratio: 1 });
  expect(
    (await title.boundingBox())!.x + (await title.boundingBox())!.width,
  ).toBeLessThan((await close.boundingBox())!.x);
  await close.click();
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  await entry.getByRole("checkbox", { name: boxName, exact: true }).check();
  await entry.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
  const label = entry
    .locator("label")
    .filter({ hasText: "Importe " + boxName });
  await label.scrollIntoViewIfNeeded();
  await expect(label).toBeInViewport({ ratio: 1 });
  const lines = await label.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const bounds = node.getBoundingClientRect();
    const lines = [...range.getClientRects()];
    return (
      lines.length > 1 && lines.every((line) => line.right <= bounds.right + 1)
    );
  });
  expect(lines).toBe(true);
  await label.click();
  await expect(
    entry.getByLabel("Importe " + boxName, { exact: true }),
  ).toBeFocused();
});

test("el detalle muestra la recaudación completa y devuelve el foco a su fila", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const book = preview(query);
  book.entries = [
    {
      ...movement("detail", "Recaudación de la jornada", ["1", "2"]),
      category: "Ventas",
      notes: "Cierre revisado.",
      allocated: true,
      pending: false,
      allocations: [
        { box_id: "1", cents: "1000" },
        { box_id: "2", cents: "2000" },
      ],
      query_cents: "1000",
    },
  ];
  book.days = [
    {
      date,
      opening_cents: "42000",
      closing_cents: "45000",
      income_cents: "1000",
      outgoing_cents: "0",
      adjustment_cents: "0",
      count: 1,
    },
  ];
  const writes = await desktop(page, book);
  const row = page.getByRole("button", {
    name: "Acciones Recaudación de la jornada",
  });
  // Next to the list when it fits; on top of it when it does not.
  const detail = page
    .getByRole("complementary", { name: "Detalle del movimiento" })
    .or(page.getByRole("dialog", { name: "Detalle del movimiento" }));
  const open = async () => {
    await row.press("Enter");
    await page
      .getByRole("menuitem", { name: "Ver detalle", exact: true })
      .press("Enter");
    await expect(
      detail.getByRole("heading", { name: "Detalle del movimiento" }),
    ).toBeFocused();
  };

  await open();
  await expect(detail.locator(".detail-total")).toHaveText("30,00 €");
  await expect(detail.locator(".detail-query-amount")).toContainText("10,00 €");
  await expect(detail.getByText("Ventas", { exact: true })).toBeVisible();
  await expect(
    detail.getByRole("listitem").filter({ hasText: "Caja 1" }),
  ).toContainText("10,00 €");
  await expect(
    detail.getByRole("listitem").filter({ hasText: "Caja 2" }),
  ).toContainText("20,00 €");
  await expect(detail.getByText("Cierre revisado.")).toBeVisible();
  await detail.screenshot({
    path: info.outputPath("detalle-recaudacion-1440.png"),
  });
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
  await expect(form.getByLabel("Concepto", { exact: true })).toHaveValue(
    "Recaudación de la jornada",
  );
  await form.getByRole("button", { name: "Cancelar", exact: true }).click();
  expect(writes).toHaveLength(0);
});

test("el detalle identifica las recaudaciones pendientes y los movimientos anulados", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const book = preview({ ...query, include_voided: true });
  book.entries = [
    {
      ...movement("pending", "Cierre pendiente", ["1", "2"]),
      query_cents: null,
    },
    { ...movement("voided", "Pago anulado"), position: 2, voided: true },
  ];
  book.days = [
    {
      date,
      opening_cents: "42000",
      closing_cents: "45000",
      income_cents: "0",
      outgoing_cents: "0",
      adjustment_cents: "0",
      count: 2,
    },
  ];
  await desktop(page, book);
  // Next to the list when it fits; on top of it when it does not.
  const detail = page
    .getByRole("complementary", { name: "Detalle del movimiento" })
    .or(page.getByRole("dialog", { name: "Detalle del movimiento" }));
  const open = async (label: string) => {
    await page.getByRole("button", { name: "Acciones " + label }).click();
    await page
      .getByRole("menuitem", { name: "Ver detalle", exact: true })
      .click();
  };
  await open("Cierre pendiente");
  await expect(detail.getByText("Recaudación sin desglose")).toBeVisible();
  await expect(detail.locator(".detail-query-amount")).toContainText(
    "Pendiente",
  );
  await expect(detail.getByRole("listitem").first()).toHaveText("Caja 1");
  await detail.getByRole("button", { name: "Cerrar el detalle" }).click();
  await open("Pago anulado");
  await expect(
    detail.getByText("Movimiento anulado", { exact: true }),
  ).toBeVisible();
  await expect(detail.locator(".detail-total")).toHaveText("−30,00 €");
  await expect(
    detail.getByRole("button", { name: "Editar movimiento", exact: true }),
  ).toHaveCount(0);
  await expect(
    detail.getByRole("button", { name: "Duplicar movimiento", exact: true }),
  ).toHaveCount(0);
});

test("el punto numérico escribe una coma en importes y conserva el valor exacto al guardar", async ({
  page,
}) => {
  const writes = await desktop(page, preview(query));
  const point = { key: ".", code: "NumpadDecimal", location: 3 };
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const expense = page.getByRole("dialog", { name: "Nueva salida" });
  const amount = expense.getByLabel("Importe", { exact: true });
  await amount.fill("125.50");
  await amount.evaluate((input: HTMLInputElement) =>
    input.setSelectionRange(3, 4),
  );
  await amount.dispatchEvent("keydown", point);
  await expect(amount).toHaveValue("125,50");
  expect(
    await amount.evaluate((input: HTMLInputElement) => input.selectionStart),
  ).toBe(4);
  await expense
    .getByRole("combobox", { name: "Concepto", exact: true })
    .fill("Gasto con teclado numérico");
  await expense.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({
    type: "save_entry",
    entry: { kind: "expense", cents: "12550" },
  });
  await expect(expense).toHaveCount(0);

  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const collection = page.getByRole("dialog", { name: "Nueva entrada" });
  await collection
    .getByRole("checkbox", { name: "Caja 1", exact: true })
    .check();
  await collection
    .getByRole("checkbox", { name: "Caja 2", exact: true })
    .check();
  const first = collection.getByLabel("Importe Caja 1", { exact: true });
  await first.fill("1");
  await first.press("End");
  await first.press("Period");
  await first.pressSequentially("250");
  await expect(first).toHaveValue("1.250");
  await first.dispatchEvent("keydown", point);
  await first.press("5");
  await first.press("0");
  await expect(first).toHaveValue("1.250,50");
  await collection.getByLabel("Importe Caja 2", { exact: true }).fill("10,00");
  await expect(collection.locator(".allocation-total")).toContainText(
    "1.260,50 €",
  );
  await first.fill("1.250,501");
  await first.press("Tab");
  await collection
    .getByRole("button", { name: "Guardar", exact: true })
    .click();
  await expect(collection.getByText(/máximo de dos decimales/)).toBeVisible();
  expect(writes).toHaveLength(1);
});

test("la selección y el informe identifican los movimientos fuera de la consulta", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const book = preview(query);
  book.entries = [
    movement("out-of-query", "Factura de suministros"),
    { ...movement("in-query", "Compra del mes"), position: 2 },
  ];
  book.days = [
    {
      date,
      opening_cents: "51000",
      closing_cents: "45000",
      income_cents: "0",
      outgoing_cents: "6000",
      adjustment_cents: "0",
      count: 2,
    },
  ];
  let releaseSnapshot: (() => void) | undefined;
  let holdSnapshot = true;
  const writes = await desktop(page, book, false, false, [], {
    beforeReportSnapshot: async () => {
      if (!holdSnapshot) return;
      holdSnapshot = false;
      await new Promise<void>((resolve) => {
        releaseSnapshot = resolve;
      });
    },
  });
  const totals = page.locator(".selection-info nx-selection-totals");
  const currentMovement = page.getByRole("checkbox", {
    name: "Seleccionar Compra del mes",
    exact: true,
  });
  await page
    .getByRole("checkbox", {
      name: "Seleccionar Factura de suministros",
      exact: true,
    })
    .check();
  await expect(totals.locator("dd")).toHaveCount(3);
  await currentMovement.check();
  await expect(totals.locator("dd")).toHaveText([
    "0,00 €",
    "60,00 €",
    "−60,00 €",
  ]);
  await page
    .getByRole("textbox", { name: "Buscar movimientos" })
    .fill("Compra");
  await expect(page.locator(".selection-scope")).toHaveText(
    "1 fuera de esta consulta",
  );
  // The figures already known stay in view while the book confirms them.
  await expect.poll(() => !!releaseSnapshot).toBe(true);
  await expect(totals.locator("dd")).toHaveText([
    "0,00 €",
    "60,00 €",
    "−60,00 €",
  ]);
  await currentMovement.uncheck();
  await expect(totals.locator("dd")).toHaveCount(3);
  releaseSnapshot!();
  await currentMovement.check();
  await expect(totals.locator("dd")).toHaveText([
    "0,00 €",
    "60,00 €",
    "−60,00 €",
  ]);
  await expect(
    page.getByRole("button", { name: "Filtros", exact: true }),
  ).toHaveAccessibleDescription("1 filtro aplicado");
  await page
    .getByRole("button", { name: "Revisar selección", exact: true })
    .press("Enter");
  const selection = page.getByRole("dialog", { name: "Revisar selección" });
  await expect(
    selection.getByRole("heading", { name: "Revisar selección", exact: true }),
  ).toBeFocused();
  await expect(selection.getByRole("status")).toContainText(
    "1 fuera de la consulta actual",
  );
  await expect(
    selection
      .locator(".selection-row")
      .filter({ hasText: "Factura de suministros" }),
  ).toContainText("Fuera de la consulta actual");
  await expect(
    selection.locator(".selection-row").filter({ hasText: "Compra del mes" }),
  ).not.toContainText("Fuera de la consulta actual");
  const dialogTotals = selection.locator("nx-selection-totals");
  await expect(dialogTotals.locator("dd")).toHaveText([
    "0,00 €",
    "60,00 €",
    "−60,00 €",
  ]);
  await selection.screenshot({ path: info.outputPath("seleccion-1440.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 320, height: 480 });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(dialogTotals).toBeInViewport();
  await expect(
    selection.getByRole("button", { name: "Preparar informe", exact: true }),
  ).toBeInViewport();
  await selection.screenshot({
    path: info.outputPath("seleccion-320-oscuro.png"),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await selection
    .getByRole("button", { name: "Preparar informe", exact: true })
    .click();
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  await expect(report.locator(".report-dates")).toContainText(
    "1 fuera de la consulta actual",
  );
  await expect(report.locator(".report-filters")).toHaveCount(0);
  await report.getByRole("radio", { name: "Consulta completa" }).check();
  await expect(
    report.getByText("1 filtro activo", { exact: true }),
  ).toBeVisible();
  await expect(report.locator(".report-dates")).toHaveCount(0);
  await report.getByRole("button", { name: "Cerrar ventana" }).click();
  await page
    .getByRole("button", { name: "Revisar selección", exact: true })
    .click();
  await selection
    .getByRole("checkbox", {
      name: "Quitar de la selección Factura de suministros",
    })
    .press("Space");
  await expect(dialogTotals.locator("dd").first()).toHaveText("0,00 €");
  await expect(
    selection.getByRole("checkbox", {
      name: "Quitar de la selección Compra del mes",
    }),
  ).toBeFocused();
  await page.keyboard.press("Space");
  await expect(
    selection.getByText(
      "Selecciona movimientos en el libro para preparar un informe.",
    ),
  ).toBeVisible();
  await expect(
    selection.getByRole("button", { name: "Volver al libro" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#ledger-toolbar")).toBeFocused();
  expect(writes).toHaveLength(0);
});

test("la barra de selección sale bajo los filtros, no mueve la lista y suma días distintos", async ({
  page,
}) => {
  const book = preview(query);
  const other = date.endsWith("-01")
    ? date.slice(0, 8) + "02"
    : date.slice(0, 8) + "01";
  book.entries = [
    movement("first-day", "Factura de suministros"),
    {
      ...movement("other-day", "Venta de otro día"),
      date: other,
      kind: "other_income",
      cents: "10000",
    },
  ];
  book.days = [date, other].map((day) => ({
    date: day,
    opening_cents: "51000",
    closing_cents: "45000",
    income_cents: "0",
    outgoing_cents: "6000",
    adjustment_cents: "0",
    count: 1,
  }));
  await desktop(page, book);
  const bar = page.getByRole("group", { name: "Acciones de selección" });
  const row = page.locator("#entry-first-day");
  for (const [width, height] of [
    [1440, 900],
    [768, 1024],
    [640, 900],
    [390, 844],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    await row.scrollIntoViewIfNeeded();
    const before = await row.boundingBox();
    await row.getByRole("checkbox").check();
    await expect(bar).toBeVisible();
    // Marking a row leaves it under the pointer.
    expect(Math.abs((await row.boundingBox())!.y - before!.y)).toBeLessThan(1);
    await page.locator("#entry-other-day").getByRole("checkbox").check();
    await expect(bar.locator("dd")).toHaveText([
      "100,00 €",
      "30,00 €",
      "70,00 €",
    ]);
    await bar.evaluate((el) =>
      Promise.all(el.getAnimations().map((motion) => motion.finished)),
    );
    const box = (await bar.boundingBox())!;
    const search = (await page.locator(".search-form").boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(search.y + search.height);
    expect(box.height).toBeLessThanOrEqual(width < 600 ? 92 : 44);
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    if (width >= 600) {
      const day = (await page.locator(".day-divider").first().boundingBox())!;
      expect(Math.abs(day.y - box.y - box.height)).toBeLessThanOrEqual(1);
    }
    await expect(
      page.getByRole("button", { name: "Entrada", exact: true }),
    ).toBeVisible();
    await bar.getByRole("button", { name: "Quitar selección" }).click();
    await expect(bar).toHaveCount(0);
    if (width >= 600)
      expect(Math.abs((await row.boundingBox())!.y - before!.y)).toBeLessThan(
        1,
      );
  }
});

test("las preferencias tardías completan el informe y solo se guarda la opción cambiada", async ({
  page,
}) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  const writes = await desktop(page, preview(query), false, false, [], {
    reportPreferences: async () => {
      await pending;
      return { kind: "monthly", paper: "A3", landscape: true };
    },
  });
  await currentReport(page);
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  const kind = report.getByRole("radio", { name: "Resumen diario" });
  await kind.check();
  await report.getByRole("button", { name: "Presentación y detalle" }).click();
  const paper = report.getByRole("combobox", { name: "Papel" });
  await expect(paper).toHaveText("A4");
  release();
  await expect(paper).toHaveText("A3");
  await expect(kind).toBeChecked();
  await expect(
    report.getByRole("checkbox", { name: "Orientación horizontal" }),
  ).toBeChecked();
  await report.getByRole("button", { name: "Cerrar ventana" }).click();
  await expect(report).toHaveCount(0);
  expect(writes).toEqual([
    { type: "save_report_preferences", preferences: { kind: "daily" } },
  ]);
});

test("guardar preferencias puede terminar antes de la lectura del perfil anterior", async ({
  page,
}) => {
  let releaseRead!: () => void;
  let releaseWrite!: () => void;
  const pendingRead = new Promise<void>((resolve) => (releaseRead = resolve));
  const pendingWrite = new Promise<void>((resolve) => (releaseWrite = resolve));
  const writes = await desktop(page, preview(query), false, false, [], {
    reportPreferences: async () => {
      await pendingRead;
      return { kind: "monthly", paper: "A4", notes: true };
    },
    beforeBookWrite: () => pendingWrite,
  });
  try {
    await currentReport(page);
    const report = page.getByRole("dialog", { name: "Preparar informe" });
    await report
      .getByRole("button", { name: "Presentación y detalle" })
      .click();
    await report.getByRole("combobox", { name: "Papel" }).click();
    await page.getByRole("option", { name: "A3", exact: true }).click();
    await report.getByRole("button", { name: "Cerrar ventana" }).click();
    await expect(
      report.getByText("Guardando preferencias…", { exact: true }),
    ).toBeVisible();
    await expect(report.locator("form")).toHaveAttribute("inert", "");
    expect(writes).toEqual([
      { type: "save_report_preferences", preferences: { paper: "A3" } },
    ]);
    releaseWrite();
    await expect(report).toHaveCount(0);
  } finally {
    releaseRead();
    releaseWrite();
  }
});

test("desde una consulta vacía se puede abrir el selector de periodo y limpiar filtros con teclado", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await desktop(page, preview(query));
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await search.fill("Sin resultados");
  await expect(
    page.getByRole("heading", { name: "No hay coincidencias" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cambiar periodo" }).press("Enter");
  const period = page.getByRole("combobox", { name: "Periodo", exact: true });
  await expect(period).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("option", { name: "Mes anterior", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Limpiar filtros", exact: true })
    .press("Enter");
  await expect(
    page.getByRole("button", { name: "Filtros", exact: true }),
  ).toBeFocused();
  await expect(search).toHaveValue("");
});

test("un filtro largo deja espacio para desplazar los movimientos con teclado", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const book = preview(query);
  book.boxes = Array.from({ length: 36 }, (_, index) => ({
    id: `${index + 1}`,
    name: `Caja de recaudación ${index + 1}`,
    active: true,
  }));
  book.entries = Array.from({ length: 24 }, (_, index) => ({
    ...movement(`payment-${index + 1}`, `Pago ${index + 1}`),
    position: index + 1,
  }));
  book.days = [
    {
      date,
      opening_cents: "117000",
      closing_cents: "45000",
      income_cents: "0",
      outgoing_cents: "72000",
      adjustment_cents: "0",
      count: 24,
    },
  ];
  await desktop(page, book);
  const list = page.getByLabel("Movimientos del libro", { exact: true });
  const first = page.getByRole("button", { name: "Pago 1", exact: true });
  await expect(first).toBeInViewport({ ratio: 0.98 });
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.mouse.move(640, 500);
  await page.mouse.wheel(0, 980);
  await expect(first).toBeInViewport({ ratio: 0.98 });
  expect(
    await list.evaluate((element) => element.clientHeight),
  ).toBeGreaterThanOrEqual(200);
  await list.focus();
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(100);
  await expect(list).toBeFocused();
});

test("Ajustes conserva el nombre escrito mientras se guarda el anterior", async ({
  page,
}) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes = await desktop(page, preview(query), false, false, [], {
    beforeBookWrite: () => pending,
  });
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ajustes" });
  const business = dialog.getByLabel("Nombre del negocio", { exact: true });
  const save = dialog.getByRole("button", {
    name: "Guardar negocio y apertura",
  });
  try {
    await business.fill("Primera edición");
    await save.click();
    await expect.poll(() => writes.length).toBe(1);
    await business.fill("Segunda edición");
  } finally {
    release();
  }
  await expect(save).toBeEnabled();
  await expect(business).toHaveValue("Segunda edición", { timeout: 3000 });
  await expect(dialog.locator(".save-state")).toHaveText("Cambios sin guardar");
  await save.click();
  await expect
    .poll(() => writes)
    .toMatchObject([
      { type: "save_settings", settings: { business: "Primera edición" } },
      { type: "save_settings", settings: { business: "Segunda edición" } },
    ]);
  await expect(dialog.locator(".save-state")).toHaveText("Todo guardado");
});

test("añadir y editar cajas funciona con teclado sin cerrar Ajustes ni sobrescribir otros borradores", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const writes = await desktop(page, preview(query));
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await settings.getByRole("button", { name: "Cajas", exact: true }).click();
  const create = settings.getByRole("form", {
    name: "Añadir una caja",
    exact: true,
  });
  const newName = create.getByRole("textbox", {
    name: "Nueva caja",
    exact: true,
  });
  await expect(newName).toBeInViewport({ ratio: 1 });
  await settings.getByRole("button", { name: /^Caja 1 Activa$/ }).click();
  await settings.getByRole("button", { name: /^Caja 2 Activa$/ }).click();
  const old = settings.getByRole("form", {
    name: "Editar Caja 1",
    exact: true,
  });
  const other = settings.getByRole("form", {
    name: "Editar Caja 2",
    exact: true,
  });
  await expect(
    old.getByRole("button", { name: "Guardar", exact: true }),
  ).toBeDisabled();
  await newName.fill("Caja externa");
  await newName.press("Enter");
  await settings.getByRole("button", { name: /^Caja externa Activa$/ }).click();
  await expect(
    settings.getByRole("form", { name: "Editar Caja externa", exact: true }),
  ).toBeVisible();
  await expect(newName).toHaveValue("");
  await other.getByRole("textbox").fill("Borrador de Caja 2");
  await old.getByRole("textbox").fill("Caja principal");
  await old.getByRole("textbox").press("Enter");
  const renamed = settings.getByRole("form", {
    name: "Editar Caja principal",
    exact: true,
  });
  await expect(
    renamed.getByRole("button", { name: "Guardar", exact: true }),
  ).toBeDisabled();
  await expect(other.getByRole("textbox")).toHaveValue("Borrador de Caja 2");
  await expect(
    settings.getByText("Cambios sin guardar", { exact: true }),
  ).toBeVisible();
  expect(writes).toEqual([
    {
      type: "save_box",
      cash_box: { id: "", name: "Caja externa", active: true },
    },
    {
      type: "save_box",
      cash_box: { id: "1", name: "Caja principal", active: true },
    },
  ]);
});

test("el arqueo separa subtotales, marca cantidades inválidas y conserva el modo total", async ({
  page,
}, info) => {
  await desktop(page, preview(query));
  await page.getByRole("button", { name: "Herramientas", exact: true }).click();
  await page.getByRole("menuitem", { name: "Cuadrar efectivo" }).click();
  const dialog = page.getByRole("dialog", { name: "Cuadrar efectivo" });
  const total = dialog.getByLabel("Efectivo contado", { exact: true });
  await total.fill("420,00");
  const bounds = await dialog.boundingBox();
  await dialog.getByRole("radio", { name: "Billetes y monedas" }).click();
  const note = dialog.getByLabel("Cantidad de 50,00 €", { exact: true });
  await note.fill("3,5");
  await expect(dialog.getByText("Cantidad no válida")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Guardar arqueo", exact: true }),
  ).toBeDisabled();
  await note.fill("8");
  await dialog.getByLabel("Cantidad de 20,00 €", { exact: true }).fill("2");
  await dialog.getByLabel("Cantidad de 2,00 €", { exact: true }).fill("3");
  await expect(dialog.getByText("440,00 €", { exact: true })).toBeVisible();
  await expect(dialog.getByText("6,00 €", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Falta 4,00 €")).toBeInViewport();
  expect(await dialog.boundingBox()).toEqual(bounds);
  await dialog.screenshot({
    path: info.outputPath("arqueo.png"),
    animations: "disabled",
  });
  await dialog.getByRole("radio", { name: "Importe total" }).click();
  await expect(total).toHaveValue("420,00");
  await expect(dialog.getByText("Falta 30,00 €")).toBeVisible();
  await dialog
    .getByRole("button", { name: "Guardar y ajustar el fondo" })
    .click();
  await expect(dialog.getByText(/El saldo pasará/)).toContainText("420,00 €");
  await dialog.screenshot({
    path: info.outputPath("ajuste.png"),
    animations: "disabled",
  });
});

test("una regla nueva parte de la primera plantilla y protege la edición", async ({
  page,
}, info) => {
  const changes: unknown[] = [];
  const writes = await desktop(page, preview(query), false, false, [], {
    recurrenceWrite: (action) => changes.push(action),
  });
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Movimientos recurrentes" }).click();
  const panel = page.getByRole("dialog", { name: "Movimientos recurrentes" });
  await panel.getByRole("button", { name: "Crear plantilla" }).click();
  const editor = page.getByRole("dialog", { name: "Nueva plantilla" });
  await editor.getByLabel("Nombre de la plantilla").fill("Mensajería");
  await editor.getByLabel("Concepto").fill("Envíos de pedidos");
  await editor.getByRole("combobox", { name: "Tipo de importe" }).click();
  await page.getByRole("option", { name: "Fijo" }).click();
  await editor.getByLabel("Importe", { exact: true }).fill("45,70");
  await editor.getByLabel("Categoría").fill("Transporte");
  await editor.screenshot({
    path: info.outputPath("plantilla-editar.png"),
    animations: "disabled",
  });
  await editor.getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(
    panel.getByRole("combobox", { name: "Plantilla" }),
  ).toContainText("Mensajería");
  await panel.getByRole("radio", { name: "Semanal" }).click();
  await panel.screenshot({
    path: info.outputPath("regla.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "¿Descartar los cambios?" });
  await confirm.getByRole("button", { name: "Cancelar" }).click();
  await expect(panel.getByRole("radio", { name: "Semanal" })).toBeChecked();
  await panel.getByRole("button", { name: "Guardar regla" }).click();
  await expect(
    panel.getByRole("button", { name: "Nueva recurrencia" }),
  ).toBeVisible();
  expect(writes).toMatchObject([
    { type: "save_movement_template", draft: { fixed_cents: "4570" } },
  ]);
  expect(changes).toMatchObject([
    {
      type: "save_recurrence",
      template: "template-1",
      schedule: { frequency: "weekly" },
    },
  ]);
});

test("dos recurrencias iguales se guardan como reglas distintas", async ({
  page,
}) => {
  const template: MovementTemplate = {
    id: "alquiler",
    name: "Alquiler del local",
    kind: "expense",
    version: 1,
    category: "",
    concept: "Alquiler",
    notes: "",
    fixed_cents: "92000",
    split: false,
    boxes: [],
    allocations: [],
  };
  const changes: { operation: string; id: string }[] = [];
  let fail = true;
  await desktop(page, preview(query), false, false, [template], {
    recurrenceWrite: (action) => {
      changes.push(action as { operation: string; id: string });
      if (fail) {
        fail = false;
        throw new Error("Fallo de prueba");
      }
    },
  });
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Movimientos recurrentes" }).click();
  const panel = page.getByRole("dialog", { name: "Movimientos recurrentes" });
  const create = panel.getByRole("button", { name: "Nueva recurrencia" });
  const save = panel.getByRole("button", { name: "Guardar regla" });
  for (let round = 0; round < 2; round++) {
    await create.click();
    await panel.getByRole("combobox", { name: "Plantilla" }).click();
    await page.getByRole("option", { name: "Alquiler del local" }).click();
    await save.click();
    if (round === 0) {
      await expect(panel.getByRole("alert")).toContainText("Fallo de prueba");
      await save.click();
    }
    await expect(create).toBeVisible();
  }
  expect(changes).toHaveLength(3);
  // A retry repeats the failed operation. Another rule is a new one.
  expect(changes[1].operation).toBe(changes[0].operation);
  expect(changes[2].operation).not.toBe(changes[1].operation);
  expect(changes[2].id).not.toBe(changes[1].id);
});

test("vencimientos por fecha, búsqueda, reprogramación y revisión del desglose", async ({
  page,
}, info) => {
  const templates: MovementTemplate[] = [
    "Alquiler del local",
    "Envíos y mensajería",
    "Recaudación de cajas",
    "Servicio de limpieza",
  ].map((name, i) => ({
    id: String(i),
    name,
    kind: i === 2 ? "collection" : "expense",
    version: 1,
    category: ["Alquiler", "Logística", "Ventas", "Servicios"][i],
    concept: name,
    notes: "",
    fixed_cents: ["92000", null, "12570", "8120"][i],
    split: i === 2,
    boxes: i === 2 ? ["1", "2"] : [],
    allocations:
      i === 2
        ? [
            { box_id: "1", cents: "10070" },
            { box_id: "2", cents: "2500" },
          ]
        : [],
  }));
  const rules = templates.map(({ id }, i) => ({
    id,
    template_id: id,
    revision: 1,
    schedule: { start: date, end: null, paused: i === 3, frequency: "monthly" },
    due: [shiftBookDay(date, 1), date, shiftBookDay(date, -1), null][i],
  }));
  const changes: unknown[] = [];
  await desktop(page, preview(query), false, false, templates, {
    recurrences: () => rules,
    recurrenceWrite: (action) => changes.push(action),
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const menu = page.getByRole("button", { name: "Más acciones del libro" });
  await menu.click();
  await page
    .getByRole("menuitem", { name: "Plantillas de movimientos" })
    .click();
  const manager = page.getByRole("dialog", {
    name: "Plantillas de movimientos",
  });
  await expect(
    manager.getByRole("button", { name: "Usar Alquiler del local" }),
  ).toBeVisible();
  await page.mouse.move(0, 0);
  await manager.screenshot({
    path: info.outputPath("plantillas.png"),
    animations: "disabled",
  });
  await manager.getByLabel("Buscar plantillas").fill("envios");
  await expect(manager.getByRole("listitem")).toHaveCount(1);
  await manager.getByRole("button", { name: "Limpiar búsqueda" }).click();
  await manager.getByRole("button", { name: "Cerrar", exact: true }).click();
  await menu.click();
  await page.getByRole("menuitem", { name: "Movimientos recurrentes" }).click();
  const panel = page.getByRole("dialog", { name: "Movimientos recurrentes" });
  const rows = panel.getByRole("listitem");
  await expect(rows.first()).toContainText("Recaudación");
  await expect(panel.getByText("2 vencimientos pendientes")).toBeVisible();
  await page.mouse.move(0, 0);
  await panel.screenshot({
    path: info.outputPath("recurrentes.png"),
    animations: "disabled",
  });
  const size = await panel.boundingBox();
  await panel.getByLabel("Buscar recurrencias").fill("envios");
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole("button", { name: "Revisar" }).click();
  await panel.getByRole("radio", { name: "Reprogramar" }).click();
  await expect(
    panel.getByLabel("Nuevo vencimiento", { exact: true }),
  ).toHaveValue(shiftBookDay(date, 1)!.split("-").reverse().join("/"));
  await panel.getByRole("button", { name: "Reprogramar", exact: true }).click();
  await expect(panel.getByLabel("Buscar recurrencias")).toHaveValue("envios");
  expect(changes).toMatchObject([
    {
      type: "handle_occurrence",
      action: { type: "postpone", date: shiftBookDay(date, 1) },
    },
  ]);
  await panel.getByRole("button", { name: "Limpiar búsqueda" }).click();
  await expect(rows.first()).toContainText("Recaudación");
  await rows.first().getByRole("button", { name: "Revisar" }).click();
  await expect(panel.getByRole("status")).toContainText("125,70");
  await expect(
    panel.getByRole("heading", { name: "Revisar vencimiento" }),
  ).toBeFocused();
  expect((await panel.boundingBox())!.height).toBe(size!.height);
  await panel.screenshot({
    path: info.outputPath("vencimiento.png"),
    animations: "disabled",
  });
  await panel.getByLabel(/Caja 1 .*€/).fill("12,10");
  await panel.getByRole("radio", { name: "Omitir" }).click();
  await panel.getByRole("radio", { name: "Registrar" }).click();
  await expect(panel.getByRole("status")).toContainText("37,10");
  await page.setViewportSize({ width: 320, height: 540 });
  await expect(
    panel.getByRole("button", { name: "Registrar movimiento" }),
  ).toBeInViewport();
  expect(
    await panel
      .locator("mat-dialog-content")
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await panel.getByRole("button", { name: "Registrar movimiento" }).click();
  await expect(rows).toHaveCount(4);
  expect(changes[1]).toMatchObject({
    type: "handle_occurrence",
    action: { type: "reviewed_record", cents: "3710" },
  });
});

test("una regla modificada en otra sesión se actualiza sin sobrescribirla", async ({
  page,
}) => {
  const rule = {
    id: "regla",
    template_id: "1",
    revision: 1,
    schedule: { start: date, end: null, paused: false, frequency: "monthly" },
    due: date,
  };
  let attempts = 0;
  await desktop(
    page,
    preview(query),
    false,
    false,
    [
      {
        id: "1",
        name: "Renta",
        kind: "expense",
        concept: "Renta",
        version: 1,
        category: "Local",
        notes: "",
        fixed_cents: "92000",
        boxes: [],
        split: false,
        allocations: [],
      },
    ],
    {
      recurrences: () => [rule],
      recurrenceWrite: () => {
        attempts++;
        rule.revision++;
        rule.schedule.paused = true;
        return { code: "CONFLICT", message: "La recurrencia ha cambiado." };
      },
    },
  );
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Movimientos recurrentes" }).click();
  const panel = page.getByRole("dialog", { name: "Movimientos recurrentes" });
  await panel.getByRole("button", { name: "Configurar", exact: true }).click();
  await panel.getByRole("checkbox", { name: "Pausar recurrencia" }).check();
  const save = panel.getByRole("button", { name: "Guardar regla" });
  await save.click();
  await expect(panel.getByRole("alert")).toContainText(
    "La recurrencia ha cambiado.",
  );
  await expect(save).toBeDisabled({ timeout: 2000 });
  const refresh = panel.getByRole("button", {
    name: "Actualizar vencimientos",
  });
  await refresh.click();
  await page
    .getByRole("button", { name: "Cancelar", exact: true })
    .last()
    .click();
  await expect(
    panel.getByRole("checkbox", { name: "Pausar recurrencia" }),
  ).toBeChecked();
  // The first confirmation stays in the page until its closing animation ends.
  const discard = page.getByRole("button", { name: "Descartar", exact: true });
  await expect(discard).toHaveCount(0);
  await refresh.click();
  await discard.click();
  await expect(panel.getByText(/Mensual · Pausada/)).toBeVisible();
  expect(attempts).toBe(1);
});

test("revisar un cierre protege el importe escrito en un vencimiento", async ({
  page,
}) => {
  const writes: unknown[] = [];
  await desktop(
    page,
    preview(query),
    false,
    false,
    [
      {
        id: "1",
        name: "Renta",
        kind: "expense",
        concept: "Renta",
        version: 1,
        category: "Local",
        notes: "",
        fixed_cents: "92000",
        boxes: [],
        split: false,
        allocations: [],
      },
    ],
    {
      recurrences: () => [
        {
          id: "regla",
          template_id: "1",
          revision: 1,
          schedule: {
            start: date,
            end: null,
            paused: false,
            frequency: "monthly",
          },
          due: date,
        },
      ],
      recurrenceWrite: (action) => {
        writes.push(action);
        return { code: "DAY_CLOSED", message: "La jornada está cerrada." };
      },
    },
  );
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Movimientos recurrentes" }).click();
  const panel = page.getByRole("dialog", { name: "Movimientos recurrentes" });
  await panel.getByRole("button", { name: "Revisar", exact: true }).click();
  const amount = panel.getByRole("textbox", { name: /Importe/ });
  await amount.fill("845,37");
  await panel.getByRole("button", { name: "Registrar movimiento" }).click();
  await panel.getByRole("button", { name: /Revisar cierre de/ }).click();
  const warning = page
    .getByRole("dialog")
    .filter({ hasText: "¿Descartar los cambios?" });
  await warning.getByRole("button", { name: "Cancelar" }).click();
  await expect(amount).toHaveValue("845,37");
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ action: { cents: "84537" } });
});

test.describe("con el dedo", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  const longBook = () => {
    const book = preview(query);
    book.entries = Array.from({ length: 24 }, (_, index) => ({
      ...movement("touch-" + index, "Compra " + (index + 1)),
      position: index + 1,
    }));
    book.days = [
      {
        date,
        opening_cents: "51000",
        closing_cents: "45000",
        income_cents: "0",
        outgoing_cents: "72000",
        adjustment_cents: "0",
        count: 24,
      },
    ];
    return book;
  };

  test("la cabecera acompaña y la barra de selección queda debajo de ella", async ({
    page,
  }) => {
    await desktop(page, longBook());
    const header = page.locator(".app-header");
    await page.locator("#entry-touch-1").getByRole("checkbox").tap();
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect
      .poll(async () => Math.round((await header.boundingBox())!.y))
      .toBe(0);
    const bar = page.getByRole("group", { name: "Acciones de selección" });
    await expect
      .poll(async () => Math.round((await bar.boundingBox())!.y))
      .toBe(Math.round((await header.boundingBox())!.height));
    await page.evaluate(() => window.scrollTo(0, 820));
    await page.getByRole("button", { name: /^(Navegación|Menú)/ }).tap();
    await expect(
      page.getByRole("dialog", { name: "Navegación", exact: true }),
    ).toBeVisible();
  });

  test("las secciones quedan a un toque, se apartan al leer y vuelven al subir", async ({
    page,
  }) => {
    await desktop(page, longBook());
    const sections = page.getByRole("navigation", {
      name: "Secciones del libro",
    });
    const record = page.getByRole("button", { name: "Entrada", exact: true });
    await expect(sections.getByRole("button")).toHaveCount(5);
    await expect(
      sections.getByRole("button", { name: "Libro de caja" }),
    ).toHaveAttribute("aria-current", "page");
    await page.evaluate(() => window.scrollTo(0, 500));
    await expect(sections).not.toBeInViewport();
    await expect(record).toBeInViewport({ ratio: 0.99 });
    // The day stays in view under the header while its movements go by.
    await expect
      .poll(async () =>
        Math.round(
          (await page.locator(".day-divider").first().boundingBox())!.y,
        ),
      )
      .toBe(48);
    await page.evaluate(() => window.scrollTo(0, 400));
    await expect(sections).toBeInViewport({ ratio: 0.99 });
    const last = page.locator(".movement-row").last();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(sections).toBeInViewport({ ratio: 0.99 });
    await expect
      .poll(
        async () =>
          (await last.boundingBox())!.y + (await last.boundingBox())!.height,
      )
      .toBeLessThanOrEqual((await record.boundingBox())!.y);
  });

  test("en tableta el menú queda a la vista y las acciones en una sola fila", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await desktop(page, longBook());
    await expect(
      page.getByRole("navigation", { name: "Secciones del libro" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^(Navegación|Menú)/ }),
    ).toHaveCount(0);
    const rows = await page
      .locator(".page-heading button:visible")
      .evaluateAll((all) =>
        all
          .filter((el) => el.getBoundingClientRect().height >= 40)
          .map((el) => Math.round(el.getBoundingClientRect().top / 20)),
      );
    expect(Math.max(...rows) - Math.min(...rows)).toBeLessThanOrEqual(1);
  });

  test("las hojas se cierran con el dedo y lo escrito pide confirmación", async ({
    page,
  }) => {
    await desktop(page, longBook());
    const drag = (selector: string, distance: number) =>
      page
        .locator(selector)
        .last()
        .evaluate(async (sheet, distance) => {
          const box = sheet.getBoundingClientRect();
          const x = box.left + 60;
          const from = box.top + 14;
          const target = document.elementFromPoint(x, from)!;
          const send = (type: string, y: number) => {
            const touches = [{ identifier: 1, target, clientX: x, clientY: y }];
            // WebKit does not let a page build its own touches.
            target.dispatchEvent(
              Object.assign(
                new Event(type, { bubbles: true, cancelable: true }),
                { touches: type === "touchend" ? [] : touches },
              ),
            );
          };
          send("touchstart", from);
          for (let step = 1; step <= 5; step++) {
            await new Promise((done) => setTimeout(done, 40));
            send("touchmove", from + (distance * step) / 5);
          }
          send("touchend", from + distance);
        }, distance);
    await page.locator("#entry-touch-1 .row-menu").tap();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await menu.evaluate((el) =>
      Promise.all(
        el
          .closest(".cdk-overlay-pane")!
          .getAnimations({ subtree: true })
          .map((motion) => motion.finished),
      ),
    );
    const box = (await menu.boundingBox())!;
    expect(Math.round(box.y + box.height)).toBe(844);
    expect(Math.round(box.width)).toBe(390);
    await drag(".mat-mdc-menu-panel", 160);
    await expect(menu).toHaveCount(0);

    await page.getByRole("button", { name: "Salida", exact: true }).tap();
    const entry = page.getByRole("dialog", { name: "Nueva salida" });
    await entry
      .getByRole("textbox", { name: "Importe", exact: true })
      .fill("5");
    await drag(".mat-mdc-dialog-panel", 30);
    await expect(entry).toBeVisible();
    await drag(".mat-mdc-dialog-panel", 200);
    // Nothing typed is lost without asking.
    await expect(page.getByRole("dialog")).toHaveCount(2);
    await expect(entry).toBeAttached();
  });

  test("lo que se toca es amplio y nada se sale a lo ancho", async ({
    page,
  }) => {
    await desktop(page, longBook());
    await page
      .getByRole("textbox", { name: "Buscar movimientos" })
      .fill("Compra");
    const cross = page.getByRole("button", { name: /^Quitar filtro/ });
    await expect(cross).toBeVisible();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(0);
      for (const name of ["Movimientos", "Resumen diario", "Vista por día"])
        expect(
          (await page.getByRole("radio", { name, exact: true }).boundingBox())!
            .height,
        ).toBeGreaterThanOrEqual(38);
    }
    // A little above the cross still counts as the cross.
    const box = (await cross.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y - 7);
    await expect(cross).toHaveCount(0);
  });

  test("tumbado, el menú del movimiento cabe y lleva todas las acciones", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await desktop(page, longBook());
    await page.locator("#entry-touch-1 .row-menu").tap();
    const menu = page.getByRole("menu").first();
    await expect(
      menu.getByRole("menuitem", { name: "Insertar antes" }),
    ).toBeVisible();
    await menu.evaluate((el) =>
      Promise.all(el.getAnimations().map((motion) => motion.finished)),
    );
    const box = (await menu.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(390);
    await menu.getByRole("menuitem", { name: "Anular movimiento" }).tap();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  for (const [name, width, height] of [
    ["vertical", 820, 1180],
    ["horizontal", 1180, 820],
  ] as const)
    test(
      "en tableta " + name + " se marca, se abre y se pliega sin afinar",
      async ({ page }) => {
        await page.setViewportSize({ width, height });
        await desktop(page, longBook());
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          ),
        ).toBeLessThanOrEqual(0);
        const row = page.locator("#entry-touch-3");
        const top = (await row.boundingBox())!.y;
        const cell = (await row.locator(".pick-cell").boundingBox())!;
        // The corner of the cell, not the square.
        await page.touchscreen.tap(cell.x + 6, cell.y + 6);
        await expect(row.getByRole("checkbox")).toBeChecked();
        expect(Math.abs((await row.boundingBox())!.y - top)).toBeLessThan(1);
        for (const control of [
          page.locator(".day-toggle").first(),
          page.getByRole("radio", { name: "Resumen diario", exact: true }),
          ...(width >= 1100 ? [row.locator(".drag-handle")] : []),
        ])
          expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(
            38,
          );
        await page.getByRole("button", { name: "Quitar selección" }).tap();
        const concept = (await row.locator(".concept-cell").boundingBox())!;
        await page.touchscreen.tap(
          concept.x + concept.width - 6,
          concept.y + concept.height - 5,
        );
        await expect(
          page.getByRole("dialog", { name: "Editar movimiento" }),
        ).toBeVisible();
      },
    );
});

test.describe("detalle junto al libro y clic derecho", () => {
  const day = (count: number) => {
    const book = preview(query);
    book.entries = Array.from({ length: count }, (_, index) => ({
      ...movement("side-" + index, "Compra " + (index + 1)),
      position: index + 1,
    }));
    book.days = [
      {
        date,
        opening_cents: "51000",
        closing_cents: "45000",
        income_cents: "0",
        outgoing_cents: "72000",
        adjustment_cents: "0",
        count,
      },
    ];
    return book;
  };
  const panelOf = (page: Page) =>
    page.getByRole("complementary", { name: "Detalle del movimiento" });
  const openFrom = async (page: Page, concept: string) => {
    await page
      .getByRole("button", { name: "Acciones " + concept, exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Ver detalle" }).click();
  };

  test("el panel sigue al movimiento que se elige sin tapar la lista", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await desktop(page, day(12));
    await openFrom(page, "Compra 2");
    const panel = panelOf(page);
    await expect(panel).toContainText("Compra 2");
    await expect(page.locator("#entry-side-1")).toHaveClass(/viewing/);
    const table = (await page.locator(".ledger-scroll").boundingBox())!;
    expect(table.x + table.width).toBeLessThanOrEqual(
      (await panel.boundingBox())!.x + 1,
    );
    expect(
      await page
        .locator(".ledger-scroll")
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(0);

    // Another movement: first it is read, and choosing it again edits it.
    const fifth = page.getByRole("button", { name: "Compra 5", exact: true });
    await fifth.click();
    await expect(panel).toContainText("Compra 5");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.locator("#entry-side-2 .balance").click();
    await expect(panel).toContainText("Compra 3");

    // The arrows carry the panel along and the list keeps the focus.
    const third = page.getByRole("button", { name: "Compra 3", exact: true });
    await third.focus();
    await page.keyboard.press("ArrowDown");
    await expect(panel).toContainText("Compra 4");
    await page.keyboard.press("ArrowDown");
    await expect(panel).toContainText("Compra 5");
    await expect(fifth).toBeFocused();

    await fifth.click();
    const editor = page.getByRole("dialog", { name: "Editar movimiento" });
    await expect(editor).toBeVisible();
    await editor.getByRole("button", { name: "Cancelar", exact: true }).click();
    await expect(panel).toContainText("Compra 5");
    await panel.getByRole("button", { name: "Cerrar el detalle" }).focus();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Acciones Compra 5", exact: true }),
    ).toBeFocused();

    // Without room for both, it opens on top as before.
    await openFrom(page, "Compra 2");
    await expect(panel).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(panel).toHaveCount(0);
    await openFrom(page, "Compra 2");
    await expect(
      page.getByRole("dialog", { name: "Detalle del movimiento" }),
    ).toBeVisible();
  });

  test("el clic derecho abre el menú del movimiento o el de la selección", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await desktop(page, day(6));
    const cell = page.locator("#entry-side-2 .concept-cell");
    const box = (await cell.boundingBox())!;
    await cell.click({ button: "right", position: { x: 60, y: 10 } });
    const menu = page.getByRole("menu");
    await expect(menu).toContainText("Compra 3");
    await menu.evaluate((el) =>
      Promise.all(
        el.getAnimations({ subtree: true }).map((motion) => motion.finished),
      ),
    );
    expect(Math.abs((await menu.boundingBox())!.x - box.x - 60)).toBeLessThan(
      3,
    );
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // The usual button still opens towards the inside.
    const more = page.getByRole("button", { name: "Acciones Compra 3" });
    await more.click();
    await expect(menu).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    for (const n of [2, 3])
      await page
        .getByRole("checkbox", { name: "Seleccionar Compra " + n })
        .click();
    await cell.click({ button: "right" });
    await expect(menu).toContainText("2 seleccionados");
    await page.getByRole("menuitem", { name: "Quitar selección" }).click();
    await expect(
      page.getByRole("group", { name: "Acciones de selección" }),
    ).toHaveCount(0);
    // Outside the selection, the menu is the one of that movement.
    await page.getByRole("checkbox", { name: "Seleccionar Compra 2" }).click();
    await page.getByRole("checkbox", { name: "Seleccionar Compra 4" }).click();
    await cell.click({ button: "right" });
    await expect(menu).toContainText("Compra 3");
  });
});
