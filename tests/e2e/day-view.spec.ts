import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import type { Entry, EntryView, Query } from "../../src/types";
import { test } from "./isolated-book";

const opening = "2024-02-28";
const leapDay = "2024-02-29";
const march = "2024-03-01";
const dayTitle = (page: Page) => page.locator("#book-day-title time");
const mode = (page: Page, name = "Vista por día") =>
  page.getByRole("radio", { name, exact: true });
const balance = (page: Page, label: string) =>
  page
    .locator(".day-totals > div")
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator("dd");

test.use({ timezoneId: "Europe/Madrid", actionTimeout: 8000 });

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date("2024-02-29T12:00:00Z") });
});

async function openDayFromLedger(page: Page, date: string) {
  await page
    .getByRole("button", { name: "Acciones del día " + date })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Abrir en vista por día" })
    .press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", date);
}

async function prepareDays(
  page: Page,
  request: APIRequestContext,
  isolatedBridge: string,
) {
  async function command(name: string, data: unknown) {
    const response = await request.post(isolatedBridge + "/" + name, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }

  const backupDir = await command("default_backup_dir", {});
  await command("mutate", {
    action: {
      type: "initialize",
      settings: {
        business: "Libro por día",
        opening_date: opening,
        opening_cents: "10000",
        backup_dir: backupDir,
        retention: 2,
        check_updates: false,
      },
      boxes: [1, 2, 3, 10, 11].map((number) => ({
        id: String(number),
        name: "Caja " + number,
        active: true,
      })),
      confirm_zero: false,
    },
  });
  const save = (patch: Partial<Entry>) =>
    command("mutate", {
      action: {
        type: "save_entry",
        entry: {
          id: "",
          date: leapDay,
          kind: "expense",
          concept: "Gasto del día",
          cents: "300",
          category: "",
          notes: "",
          boxes: [],
          allocations: [],
          allocated: false,
          version: 0,
          voided: false,
          position: 0,
          created_at: "",
          updated_at: "",
          ...patch,
        },
        before_id: null,
        after_id: null,
      },
    });
  const previous = await save({
    date: opening,
    kind: "other_income",
    concept: "Ingreso de apertura",
    cents: "2000",
  });
  await save({
    kind: "collection",
    concept: "Recaudación conjunta",
    cents: "2300",
    boxes: ["1", "2"],
    allocated: true,
    allocations: [
      { box_id: "1", cents: "1300" },
      { box_id: "2", cents: "1000" },
    ],
  });
  await save({});
  await save({
    kind: "adjustment_positive",
    concept: "Ajuste de caja",
    cents: "200",
  });
  const voided = await save({ concept: "Pago anulado", cents: "900" });
  await command("mutate", {
    action: { type: "void_entry", id: voided, version: 1, voided: true },
  });

  await page.route("**/bridge/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    await route.fulfill({
      response: await route.fetch({ url: isolatedBridge + "/" + name }),
    });
  });
  return previous;
}

test("el libro paginado invierte jornadas sin perder selección, saldo ni orden manual", async ({
  page,
  request,
  isolatedBridge,
}, info) => {
  await prepareDays(page, request, isolatedBridge);
  await page.goto("/?ledger=paged");
  const dates = page.locator(".day-divider");
  const order = page.getByRole("button", { name: /Invertir orden de días/ });
  await expect(dates.first()).toHaveAttribute("data-day", leapDay);
  const rows = page.locator(".movement-row .concept-button");
  await expect(rows).toHaveCount(4);
  const initial = await rows.allTextContents();
  const closing = await page.getByTestId("closing-balance").textContent();
  await page.screenshot({ path: info.outputPath("libro.png") });
  const selected = page.getByRole("checkbox", {
    name: "Seleccionar Ingreso de apertura",
    exact: true,
  });
  await selected.check();
  await order.click();
  await expect(dates.first()).toHaveAttribute("data-day", opening);
  await expect(selected).toBeChecked();
  await expect(page.getByTestId("closing-balance")).toHaveText(closing!);
  expect((await rows.allTextContents()).slice(1)).toEqual(initial.slice(0, 3));
  await page.getByRole("radio", { name: "Resumen diario" }).click();
  await order.click();
  await expect(dates.first()).toHaveAttribute("data-day", leapDay);
  await expect(
    page.getByRole("button", { name: "Quitar selección" }),
  ).toBeVisible();
  // The new page must finish reconciling its selection before the bridge closes.
  await expect(
    page.getByRole("button", { name: "Revisar selección", exact: true }),
  ).toBeEnabled();
});

test("la jornada lee SQLite, separa saldos y filtros y vuelve a la consulta aplicada", async ({
  page,
  request,
  isolatedBridge,
}) => {
  const previous = await prepareDays(page, request, isolatedBridge);
  await page.goto("/");
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await search.fill("Ingreso de apertura");
  await expect(page.locator(".movement-row")).toHaveCount(1);
  await page
    .getByRole("checkbox", {
      name: "Seleccionar Ingreso de apertura",
      exact: true,
    })
    .check();

  await openDayFromLedger(page, opening);
  await expect(mode(page)).toBeChecked();
  await expect(search).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Día anterior" }),
  ).toBeDisabled();
  await expect(balance(page, "Saldo inicial")).toHaveText("100,00 €");

  const next = page.getByRole("button", { name: "Día siguiente" });
  await next.press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  await expect(dayTitle(page)).toHaveText("jueves, 29 de febrero de 2024");
  await expect(next).toBeFocused();
  await expect(page.locator(".day-divider")).toHaveCount(0);
  await expect(balance(page, "Saldo inicial")).toHaveText("120,00 €");
  await expect(balance(page, "Entradas")).toHaveText("23,00 €");
  await expect(balance(page, "Salidas")).toHaveText("−3,00 €");
  await expect(balance(page, "Ajustes")).toHaveText("2,00 €");
  await expect(balance(page, "Saldo al cierre")).toHaveText("142,00 €");
  await expect(page.locator(".movement-row")).toHaveCount(3);

  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.getByRole("checkbox", { name: "Mostrar anulados" }).check();
  await expect(page.locator(".movement-row.voided")).toHaveCount(1);
  await expect(balance(page, "Saldo al cierre")).toHaveText("142,00 €");
  await page.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await expect(page.locator(".query-summary")).toContainText("13,00 €");
  await expect(page.locator(".movement-row")).toHaveCount(1);
  await expect(balance(page, "Entradas")).toHaveText("23,00 €");
  await expect(balance(page, "Saldo al cierre")).toHaveText("142,00 €");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();

  const reportRequest = page.waitForRequest("**/bridge/report_snapshot");
  await page
    .getByRole("button", { name: "Informes de la vista actual", exact: true })
    .click();
  expect((await reportRequest).postDataJSON()).toMatchObject({
    query: { from: leapDay, to: leapDay, boxes: ["1"] },
    ids: null,
  });
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  await expect(report.locator(".report-summary")).toContainText(
    "Consulta de la jornada",
  );
  await report
    .getByRole("button", { name: "Cerrar ventana", exact: true })
    .click();

  const selectionRequest = page.waitForRequest("**/bridge/report_snapshot");
  await page
    .getByRole("button", { name: "Informe de selección", exact: true })
    .click();
  expect((await selectionRequest).postDataJSON()).toMatchObject({
    ids: [previous],
  });
  await expect(report.locator(".report-summary")).toHaveText(
    "1 de 1 movimiento seleccionado",
  );
  await expect(report.locator(".report-dates")).toContainText(
    "fuera de la consulta actual",
  );
  await report
    .getByRole("button", { name: "Cerrar ventana", exact: true })
    .click();

  await next.press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", march);
  await expect(
    page.getByRole("heading", { name: "No hay movimientos que coincidan" }),
  ).toBeVisible();
  await expect(balance(page, "Saldo al cierre")).toHaveText("142,00 €");
  await page
    .locator(".day-empty")
    .getByRole("button", { name: "Limpiar filtros" })
    .click();
  await expect(
    page.getByRole("heading", { name: "No hay movimientos este día" }),
  ).toBeVisible();

  await mode(page, "Resumen diario").press("Space");
  await expect(mode(page, "Resumen diario")).toBeChecked();
  await expect(search).toHaveValue("Ingreso de apertura");
  await expect(page.locator(".day-divider")).toHaveCount(1);
  await expect(page.locator(".movement-row")).toHaveCount(0);
  await mode(page).press("Space");
  await expect(dayTitle(page)).toHaveAttribute("datetime", march);
  await expect(search).toHaveValue("");

  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  await page.keyboard.press(mac ? "Meta+Shift+s" : "Alt+s");
  const entry = page.getByRole("dialog");
  await expect(entry.getByLabel("Fecha", { exact: true })).toHaveValue(
    "01/03/2024",
  );
  await entry.getByLabel("Fecha", { exact: true }).fill("2024-03-02");
  await entry
    .getByRole("textbox", { name: "Importe", exact: true })
    .fill("4,50");
  await entry
    .getByRole("combobox", { name: "Concepto", exact: true })
    .fill("Compra al día siguiente");
  await entry.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(entry).toHaveCount(0);
  await expect(dayTitle(page)).toHaveAttribute("datetime", march);
  await page
    .getByRole("button", { name: "Ver movimiento", exact: true })
    .press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", "2024-03-02");
  await expect(page.locator(".movement-row .concept-button")).toBeFocused();
  await expect(page.locator(".movement-row")).toContainText(
    "Compra al día siguiente",
  );
  await expect(balance(page, "Saldo al cierre")).toHaveText("137,50 €");

  const previousDay = page.getByRole("button", { name: "Día anterior" });
  await previousDay.press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", march);
  await previousDay.press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  const selectDay = page.getByRole("checkbox", {
    name: "Seleccionar todos los movimientos del día",
  });
  await selectDay.check();
  const totals = page.locator(".selection-info nx-selection-totals");
  // One movement is left from the previous day: all of them count.
  await expect(totals.locator("dd")).toHaveCount(3);
  await page
    .getByRole("button", { name: "Quitar selección", exact: true })
    .click();
  await expect(selectDay).not.toBeChecked();
  await selectDay.check();
  await expect(totals.locator("dd")).toHaveText([
    "25,00 €",
    "3,00 €",
    "22,00 €",
  ]);
  const snapshot = page.waitForResponse((response) =>
    response.url().endsWith("/bridge/report_snapshot"),
  );
  await page
    .getByRole("button", { name: "Informe de selección", exact: true })
    .click();
  expect((await (await snapshot).json()).totals).toMatchObject({
    query_income_cents: "2300",
    query_outgoing_cents: "300",
    query_adjustment_cents: "200",
  });
});

test("el cambio rápido aplica la última fecha y un fallo conserva la jornada confirmada", async ({
  page,
}) => {
  const calls: Query[] = [];
  let releaseRead!: () => void;
  const delayed = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let fail = true;
  await page.route("**/bridge/get_book", async (route) => {
    const { query } = route.request().postDataJSON() as { query: Query };
    calls.push(query);
    if (query.from === march) await delayed;
    if (query.from === "2024-03-03" && fail) {
      fail = false;
      await route.fulfill({
        status: 503,
        json: { error: "Lectura temporalmente no disponible." },
      });
      return;
    }
    const book = preview(query);
    book.settings!.opening_date = opening;
    await route.fulfill({ json: book });
  });
  await page.goto("/");
  await mode(page).click();
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  const next = page.getByRole("button", { name: "Día siguiente" });
  await next.press("Enter");
  await expect.poll(() => calls.some(({ from }) => from === march)).toBe(true);
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  await expect(page.locator(".view-navigation-status")).toContainText(
    "1 de marzo",
  );
  await expect(
    page.getByRole("button", { name: "Entrada", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Informes de la vista actual" }),
  ).toBeDisabled();
  await next.press("Enter");
  await next.press("Enter");
  releaseRead();
  await expect(page.getByRole("alert")).toContainText(
    "Lectura temporalmente no disponible.",
  );
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  expect(calls.some(({ from }) => from === "2024-03-02")).toBe(false);
  await page
    .getByRole("button", { name: "Reintentar consulta" })
    .press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", "2024-03-03");
  await expect(page.locator("#ledger-toolbar")).toBeFocused();
  expect(calls.filter(({ from }) => from === "2024-03-03")).toHaveLength(2);
  expect(
    calls.every(({ from, to }) => from === to || from === "2024-02-01"),
  ).toBe(true);
  await expect(
    page.getByRole("button", { name: "Entrada", exact: true }),
  ).toBeEnabled();
});

test("calendario, controles y lista se adaptan desde 1920 × 1080 hasta 320 × 480", async ({
  page,
}, info) => {
  await page.route("**/bridge/get_book", async (route) => {
    const { query } = route.request().postDataJSON() as { query: Query };
    const book = preview(query);
    book.settings!.opening_date = opening;
    const entries = Array.from({ length: 270 }, (_, index): EntryView => ({
      id: String(index + 1),
      concept: "Compra del día " + String(index + 1),
      date: leapDay,
      position: index + 1,
      kind: "expense",
      cents: "1",
      category: "",
      notes: "",
      boxes: [],
      allocations: [],
      allocated: false,
      voided: false,
      version: 1,
      created_at: "",
      updated_at: "",
      balance_cents: String(100269 - index),
      query_cents: "1",
      pending: false,
    }));
    book.entries = query.from <= leapDay && query.to >= leapDay ? entries : [];
    book.days = book.entries.length
      ? [
          {
            date: leapDay,
            count: entries.length,
            opening_cents: "100270",
            closing_cents: "100000",
            income_cents: "0",
            outgoing_cents: "270",
            adjustment_cents: "0",
          },
        ]
      : [];
    book.totals = {
      ...book.totals,
      opening_cents: book.entries.length ? "100270" : "100000",
      closing_cents: "100000",
      outgoing_cents: book.entries.length ? "270" : "0",
    };
    await route.fulfill({ json: book });
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const viewport = page.locator(".ledger-scroll");
  await viewport.evaluate((el) => {
    el.scrollTop = 5000;
  });
  const overviewScroll = await viewport.evaluate((el) => el.scrollTop);
  expect(overviewScroll).toBeGreaterThan(3000);
  await mode(page).press("Space");
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(page.locator(".movement-row")).not.toHaveCount(270);
  await page
    .getByRole("button", { name: "Ir al último movimiento" })
    .press("Enter");
  await expect(page.locator("#entry-270 .concept-button")).toBeFocused();
  await expect(dayTitle(page)).toBeInViewport();
  await mode(page, "Movimientos").press("Space");
  await expect(mode(page, "Movimientos")).toBeChecked();
  await expect(dayTitle(page)).toHaveCount(0);
  await expect
    .poll(() => viewport.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(3000);
  await mode(page).press("Space");
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);

  const calendar = page.getByRole("button", {
    name: "Elegir fecha",
    exact: true,
  });
  await calendar.click();
  await expect(page.getByRole("dialog", { name: "Calendario" })).toBeVisible();
  await expect(calendar).toHaveAttribute("aria-controls", /mat-datepicker-/);
  await expect(
    page.getByRole("dialog", { name: "Calendario" }).getByRole("grid"),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(calendar).toBeFocused();
  for (const [width, height] of [
    [1920, 1080],
    [1366, 768],
    [760, 640],
    [390, 620],
    [320, 480],
  ]) {
    await page.setViewportSize({ width, height });
    await dayTitle(page).scrollIntoViewIfNeeded();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBe(width);
    await expect(mode(page)).toBeVisible();
    await calendar.press("Enter");
    const popup = page.getByRole("dialog", { name: "Calendario" });
    await expect(popup).toBeInViewport({ ratio: 0.99 });
    await expect(popup.getByRole("columnheader").first()).toHaveAccessibleName(
      "lunes",
    );
    await expect(
      popup.getByRole("button", { name: "Elegir mes y año" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(calendar).toBeFocused();
    if (width === 1920 || width === 390)
      await page.screenshot({
        path: info.outputPath(`vista-dia-${width}.png`),
        animations: "disabled",
      });
  }
  await calendar.press("Enter");
  const popup = page.getByRole("dialog", { name: "Calendario" });
  await expect(
    popup.getByRole("button", { name: /27 de febrero de 2024/i }),
  ).toBeDisabled();
  await popup
    .getByRole("button", { name: /28 de febrero de 2024/i })
    .press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", opening);
  await expect(calendar).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Día anterior" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Hoy", exact: true }).press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  await calendar.press("Enter");
  await popup.getByRole("button", { name: "Elegir mes y año" }).press("Enter");
  // Material selects the active cell. Move it with the keyboard and wait for
  // each view to put focus on that cell before confirming the selection.
  await expect(
    popup.getByRole("button", { name: "2024", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(
    popup.getByRole("button", { name: "2025", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    popup.getByRole("button", { name: /febrero de 2025/i }),
  ).toBeFocused();
  await page.keyboard.press("Home");
  await expect(
    popup.getByRole("button", { name: /enero de 2025/i }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    popup
      .getByRole("button", { name: /de enero de 2025/i })
      .and(page.locator(":focus")),
  ).toBeVisible();
  await page.keyboard.press("Home");
  await expect(
    popup.getByRole("button", { name: /^1 de enero de 2025/i }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", "2025-01-01");
  await page.getByRole("button", { name: "Día anterior" }).press("Enter");
  await expect(dayTitle(page)).toHaveAttribute("datetime", "2024-12-31");
});

test("una búsqueda recién escrita acompaña al cambio de día sin consultas duplicadas", async ({
  page,
}) => {
  const calls: Query[] = [];
  await page.route("**/bridge/get_book", async (route) => {
    const { query } = route.request().postDataJSON() as { query: Query };
    calls.push(query);
    const book = preview(query);
    book.settings!.opening_date = opening;
    await route.fulfill({ json: book });
  });
  await page.goto("/");
  await mode(page).click();
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  await page.evaluate(() => {
    const input =
      document.querySelector<HTMLInputElement>(".search-form input")!;
    input.value = "Pago de suministros";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document
      .querySelector<HTMLButtonElement>('[aria-label="Día siguiente"]')!
      .click();
  });
  await expect(dayTitle(page)).toHaveAttribute("datetime", march);
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await expect(search).toHaveValue("Pago de suministros");
  await expect(
    page.getByRole("button", {
      name: "Quitar filtro Búsqueda: Pago de suministros",
    }),
  ).toBeVisible();
  await page.clock.runFor(450);
  expect(calls.filter(({ from }) => from === march)).toEqual([
    expect.objectContaining({ text: "Pago de suministros", to: march }),
  ]);
});

test("el cambio de vista respeta movimiento reducido y el calendario protege su foco", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", async (route) => {
    const { query } = route.request().postDataJSON() as { query: Query };
    const book = preview(query);
    book.settings!.opening_date = opening;
    await route.fulfill({ json: book });
  });
  await page.goto("/");
  const day = mode(page);
  await day.press("Space");
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  await expect(day).toBeFocused();
  await expect(page.locator("nx-day-view")).toHaveCSS(
    "animation-name",
    /day-heading-in$/,
  );
  await mode(page, "Movimientos").press("Space");
  await expect(mode(page, "Movimientos")).toBeChecked();
  await expect(page.locator(".period-summary")).toHaveCSS(
    "animation-name",
    /period-summary-in$/,
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await day.press("Space");
  await expect(dayTitle(page)).toHaveAttribute("datetime", leapDay);
  await expect(page.locator("nx-day-view")).toHaveCSS("animation-name", "none");
  const calendar = page.getByRole("button", {
    name: "Elegir fecha",
    exact: true,
  });
  await calendar.press("Enter");
  const popup = page.getByRole("dialog", { name: "Calendario" });
  await expect(popup).toBeVisible();
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  await page.keyboard.press(mac ? "Meta+Shift+s" : "Alt+s");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press(mac ? "Meta+f" : "Control+f");
  await expect
    .poll(() =>
      popup.evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(calendar).toBeFocused();
});
