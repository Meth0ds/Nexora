import { reportMenu } from "./report-navigation";
import { test, expect, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";
import AxeBuilder from "@axe-core/playwright";
async function fixture(page: Page, count = 0, closures: object[] = []) {
  page.setDefaultTimeout(7500);
  const book = preview({
    ...monthRange(),
    text: "",
    boxes: [],
    kind: "",
    category: "",
    min_cents: "",
    max_cents: "",
    include_voided: false,
    show_empty: false,
  });
  book.book_id = "operations-fixture";
  book.entries = Array.from({ length: count }, (_, i) => ({
    id: "expense-" + i,
    concept: "Material " + (i + 1),
    date: book.query.from,
    boxes: [],
    position: i + 1,
    kind: "expense",
    cents: "100",
    balance_cents: "2000",
    query_cents: "100",
    category: "Oficina",
    notes: "",
    allocations: [],
    allocated: false,
    voided: false,
    version: 1,
    created_at: "",
    updated_at: "",
    pending: false,
  }));
  if (closures.length) book.settings!.opening_date = book.query.from;
  if (count)
    book.days = [
      {
        date: book.query.from,
        count,
        opening_cents: "8000",
        closing_cents: "2000",
        income_cents: "0",
        outgoing_cents: "6000",
        adjustment_cents: "0",
      },
    ];
  await page.addInitScript(
    ({ book, closures }) => {
      const days = Array.from(
        { length: 8 },
        (_, i) => book.query.from.slice(0, 8) + String(i + 1).padStart(2, "0"),
      );
      const rows = days.map((date, i) => ({
        id: String(i),
        concept: i % 2 ? "Material de oficina" : "Venta en tienda",
        date,
        kind: i % 2 ? "expense" : "collection",
        cents: String(i % 2 ? 4500 : 12000),
        category: i % 2 ? "Papel" : "Ventas",
        version: 1,
        voided: false,
        notes: "",
        boxes: i % 2 ? [] : [["Caja principal", "12000"]],
        files:
          i === 1
            ? [
                {
                  name: "Factura.pdf",
                  id: "test",
                  mime: "application/pdf",
                  note: {
                    supplier: "Distribución",
                    reference: "AB-234",
                    verified: true,
                  },
                  size: 1234,
                  digest: "abc",
                },
              ]
            : [],
      }));
      const total = {
        income: "48000",
        outgoing: "18000",
        adjustment: "0",
        count: 8,
      };
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (cmd: string, args: any) => {
            switch (cmd) {
              case "security_status":
                return {
                  phase: "plain",
                  protected: false,
                  revision: 0,
                  session: "test",
                  metadataAvailable: true,
                };
              case "license_status":
                return { required: false, state: "disabled", canWrite: true };
              case "get_book":
                return { ...book, query: args.query };
              case "plugin:event|listen":
                return 1;
              case "plugin:app|version":
                return "1.7.6";
              case "recurrences":
                return [];
              case "update_configured":
                return false;
              case "operations": {
                const p = args.scope;
                if (p.mode === "summary")
                  return {
                    ...p,
                    business: "Mi negocio",
                    revision: "demo/23/1/1",
                    total,
                    days: Object.fromEntries(
                      rows.map((r) => [
                        r.date,
                        {
                          income: r.kind === "expense" ? "0" : r.cents,
                          outgoing: r.kind === "expense" ? r.cents : "0",
                          adjustment: "0",
                          count: 1,
                        },
                      ]),
                    ),
                    categories: { Papel: total },
                    opening: "70000",
                    files: 1,
                    bytes: 1234,
                    boxes: [],
                    closures,
                    missing: 3,
                  };
                if (p.mode === "verify") return { revision: p.revision };
                return {
                  cursor: null,
                  revision: p.revision,
                  rows: [...rows].reverse(),
                };
              }
              case "plugin:dialog|save":
                return "/tmp/ejemplo.zip";
              case "write_export_binary":
                document.body.dataset.saved = String(args.byteLength);
                return;
              default:
                throw Error("Comando inesperado: " + cmd);
            }
          },
        },
      });
    },
    { book, closures },
  );
  await page.goto("http://127.0.0.1:1422");
  await expect(page.locator("#main-book")).toBeVisible();
}
async function navigate(page: Page, name: string) {
  const direct = page
    .getByRole("navigation", { name: "Secciones del libro" })
    .getByRole("button", { name, exact: true });
  const mobile = page.getByRole("button", { name: /^(Navegación|Menú)/ });
  if (await mobile.isVisible()) {
    await mobile.click();
    const dialog = page.getByRole("dialog", { name: "Navegación" });
    if (["Informes por periodo", "Paquete de asesoría"].includes(name))
      await dialog.getByRole("tab", { name: "Informes" }).click();
    if (name === "Automatizaciones")
      await dialog.getByRole("tab", { name: "Herramientas" }).click();
    await dialog.getByRole("button", { name: new RegExp(name) }).click();
    await expect(dialog).toHaveCount(0);
  } else if (["Informes por periodo", "Paquete de asesoría"].includes(name)) {
    await reportMenu(page);
    await page.getByRole("menuitem", { name: new RegExp(name) }).click();
  } else if (await direct.isVisible()) await direct.click();
  else {
    await page
      .getByRole("button", { name: "Herramientas", exact: true })
      .click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  }
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { level: 1, name, exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(main.getByLabel("Preparando vista")).toHaveCount(0);
}
test("navegación, consulta de cifras y panel accesible", async ({
  page,
}, info) => {
  await fixture(page);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await expect(page.getByRole("menuitem")).toHaveCount(8);
  await page.screenshot({
    path: info.outputPath("menu.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Resumen", exact: true }).click();
  const d = page.locator("nx-operations");
  await expect(d).toContainText("300,00 €");
  await page.screenshot({
    path: info.outputPath("overview.png"),
    animations: "disabled",
  });
  const outgoing = d.getByRole("button", { name: /^Salidas/ });
  await outgoing.press("Enter");
  await expect(d.getByRole("heading", { name: "Salidas" })).toBeFocused();
  await expect(outgoing).toBeHidden();
  await expect(
    d.getByRole("button", { name: /Material de oficina/ }),
  ).toHaveCount(4);
  await d.getByRole("button", { name: /Volver a Resumen/ }).click();
  await expect(outgoing).toBeFocused();
  const audit = await new AxeBuilder({ page })
    .include("nx-operations")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
  ).toEqual([]);
});
test("documentos, preferencias y exportación completa", async ({
  page,
}, info) => {
  await fixture(page);
  await page.getByRole("button", { name: "Documentos", exact: true }).click();
  const d = page.locator("nx-operations");
  await d.getByRole("searchbox").fill("AB-234");
  await expect(d.getByText("Factura.pdf")).toBeVisible();
  await d.getByRole("button", { name: "Ficha", exact: true }).click();
  await expect(d.getByRole("heading", { name: "Factura.pdf" })).toBeFocused();
  await expect(d.getByLabel("Proveedor")).toHaveValue("Distribución");
  await d.getByRole("button", { name: "Volver", exact: true }).click();
  await expect(
    d.getByRole("button", { name: "Ficha", exact: true }),
  ).toBeFocused();
  await navigate(page, "Automatizaciones");
  await d.getByRole("checkbox", { name: "Gastos sin justificante" }).check();
  await d.getByRole("button", { name: "Guardar preferencias" }).click();
  await navigate(page, "Tareas pendientes");
  await expect(d.getByText(/Gastos sin justificante · 3/)).toBeVisible();
  await navigate(page, "Paquete de asesoría");
  for (let i = 0; i < 4; i++) {
    await d.getByRole("button", { name: "Continuar" }).click();
    if (i === 2)
      await page.screenshot({
        path: info.outputPath("package.png"),
        animations: "disabled",
      });
  }
  await d.getByRole("button", { name: "Guardar ZIP" }).click();
  await expect(d).toContainText("Archivo guardado");
  expect(
    Number(await page.locator("body").getAttribute("data-saved")),
  ).toBeGreaterThan(5000);
});
test("los paneles caben en ventana estrecha", async ({ page }, info) => {
  await fixture(page);
  await page.setViewportSize({ width: 360, height: 650 });
  await expect(
    page.getByRole("button", { name: /^(Navegación|Menú)/ }),
  ).toBeVisible();
  const d = page.locator("nx-operations");
  for (const name of [
    "Resumen",
    "Jornadas",
    "Documentos",
    "Informes por periodo",
    "Paquete de asesoría",
    "Tareas pendientes",
    "Automatizaciones",
  ]) {
    await navigate(page, name);
    await expect(d.getByLabel("Preparando vista")).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath(name + ".png"),
      animations: "disabled",
    });
    expect
      .soft(
        await d
          .locator(".page-content")
          .evaluate((e) => e.scrollWidth - e.clientWidth),
        name,
      )
      .toBeLessThanOrEqual(1);
  }
});
test("si cambia la revisión no se intenta guardar el informe", async ({
  page,
}) => {
  await fixture(page);
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const initial = api.invoke;
    api.invoke = async (cmd: string, args: any) => {
      if (cmd === "operations" && args.scope.mode === "verify")
        throw Error("El libro ha cambiado. Actualiza la vista para continuar.");
      if (cmd === "plugin:dialog|save")
        document.body.dataset.destination = "opened";
      return initial(cmd, args);
    };
  });
  await navigate(page, "Informes por periodo");
  const d = page.locator("nx-operations");
  await d.getByRole("button", { name: "CSV", exact: true }).click();
  await expect(d.getByRole("alert")).toContainText("El libro ha cambiado");
  expect(
    await page.locator("body").getAttribute("data-destination"),
  ).toBeNull();
});

test("acceso a informes por teclado y preferencias de columnas", async ({
  page,
}, info) => {
  await fixture(page);
  await page.getByRole("button", { name: "Contraer barra lateral" }).click();
  await page.getByRole("button", { name: "Ampliar barra lateral" }).click();
  await page
    .getByRole("button", { name: "Buscar una acción", exact: true })
    .click();
  const search = page.getByRole("textbox", { name: "¿Qué quieres hacer?" });
  await search.fill("informes por periodo");
  await search.press("Enter");
  const d = page.locator("nx-operations");
  const shelf = d.getByRole("group", { name: "Informes del catálogo" });
  await shelf
    .getByRole("button", { name: "Libro de caja", exact: true })
    .click();
  await d.getByText("Columnas del libro").click();
  await d.getByRole("checkbox", { name: "ID", exact: true }).check();
  await expect(
    d.getByRole("columnheader", { name: "ID", exact: true }),
  ).toBeVisible();
  await d.getByText("Columnas del libro").click();
  await page.screenshot({
    path: info.outputPath("reports.png"),
    animations: "disabled",
  });
  for (const label of ["Documentos", "Automatizaciones", "Tareas pendientes"]) {
    await navigate(page, label);
    await expect(d.getByLabel("Preparando vista")).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath(label + ".png"),
      animations: "disabled",
    });
  }
});

test("las rutas conservan el libro y el tamaño de las páginas", async ({
  page,
}, info) => {
  await fixture(page);
  const ledger = page.locator("#main-book");
  const search = ledger.locator(".search-form input");
  await expect(search).toBeVisible();
  await page.screenshot({
    path: info.outputPath("ledger.png"),
    animations: "disabled",
  });
  const instance = await ledger.elementHandle();
  let bounds = null;
  for (const name of [
    "Resumen",
    "Jornadas",
    "Documentos",
    "Informes por periodo",
    "Paquete de asesoría",
    "Automatizaciones",
    "Tareas pendientes",
  ]) {
    await navigate(page, name);
    const area = page.locator("nx-operations");
    await expect(area.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(ledger).toHaveAttribute("inert", "");
    // The days of the calendar are plain cells, as in Material's own.
    await expect(
      area.locator(
        "select,details,button:not(.mat-mdc-button-base):not(.mat-step-header):not(.mat-button-toggle-button):not([role=gridcell] > .cell)",
      ),
    ).toHaveCount(0);
    bounds ??= await area.boundingBox();
    expect(await area.boundingBox()).toEqual(bounds);
    await expect(page).toHaveURL(/#\//);
  }
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Automatizaciones",
  );
  await page.keyboard.press("Control+f");
  await expect(search).toBeFocused();
  expect(await instance!.evaluate((e) => e.isConnected)).toBe(true);
});

test("Informes reúne los cuatro destinos y mantiene el atajo de la vista actual", async ({
  page,
}, info) => {
  await fixture(page);
  await expect(
    page
      .locator(".primary-actions")
      .getByRole("button", { name: "Informes de la vista actual" }),
  ).toBeEnabled();
  await reportMenu(page);
  await expect(page.getByRole("menuitem")).toHaveCount(4);
  await expect(page.getByRole("menu")).toContainText("Filtros y selección");
  await expect(page.getByRole("menu")).toContainText("sin filtros");
  await expect(page.getByRole("menu")).toHaveCSS("opacity", "1");
  await page.getByRole("menuitem", { name: /Vista actual/ }).hover();
  await page.screenshot({
    path: info.outputPath("informes-menu.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Contraer barra lateral" }).click();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Ampliar barra lateral" }),
  ).toBeVisible();
});
test("la búsqueda, la selección y la posición se conservan al consultar otra página", async ({
  page,
}) => {
  await fixture(page, 60);
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await search.fill("Material");
  await search.press("Enter");
  const check = page.getByRole("checkbox", {
    name: "Seleccionar Material 1",
    exact: true,
  });
  await check.check();
  const viewport = page.locator(".ledger-scroll");
  await viewport.evaluate((el) => (el.scrollTop = 485));
  await expect
    .poll(() => viewport.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(300);
  const position = await viewport.evaluate((el) => el.scrollTop);
  await navigate(page, "Jornadas");
  await expect(
    page.getByRole("button", { name: "Volver al libro" }),
  ).toHaveCount(0);
  await navigate(page, "Libro de caja");
  await expect(page.locator("#main-book")).toBeFocused();
  await expect(search).toHaveValue("Material");
  await expect(check).toBeChecked();
  await expect
    .poll(() => viewport.evaluate((el) => el.scrollTop))
    .toBe(position);
});
test("el paquete permite retroceder y no saltarse pasos", async ({ page }) => {
  await fixture(page);
  await navigate(page, "Paquete de asesoría");
  const wizard = page.locator("mat-stepper");
  await expect(wizard.getByRole("tab", { name: "Generar" })).toBeDisabled();
  await wizard.getByRole("button", { name: "Continuar" }).click();
  await wizard.getByRole("button", { name: "Atrás" }).click();
  await expect(wizard.getByText("Revisa el periodo")).toBeVisible();
  await wizard.getByRole("button", { name: "Continuar" }).click();
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(
    wizard.getByText("Documentación para la asesoría"),
  ).toBeVisible();
});

test("cancelar la navegación conserva la ficha y las preferencias sin guardar", async ({
  page,
}) => {
  await fixture(page);
  for (const name of ["Documentos", "Automatizaciones"]) {
    await navigate(page, name);
    const main = page.getByRole("main");
    if (name === "Documentos") {
      await main.getByRole("button", { name: "Ficha" }).click();
      await main.getByLabel("Proveedor").fill("Proveedor nuevo");
    } else
      await main
        .getByRole("checkbox", { name: "Gastos sin justificante" })
        .check();
    const book = page
      .getByRole("navigation", { name: "Secciones del libro" })
      .getByRole("button", { name: "Libro de caja", exact: true });
    await book.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(dialog).toHaveCount(0);
    if (name === "Documentos")
      await expect(main.getByLabel("Proveedor")).toHaveValue("Proveedor nuevo");
    else
      await expect(
        main.getByRole("checkbox", { name: "Gastos sin justificante" }),
      ).toBeChecked();
    await book.click();
    await dialog.getByRole("button", { name: "Descartar" }).click();
    await expect(page.locator("#main-book")).toBeFocused();
  }
});

test("la navegación compacta mantiene todas las pestañas visibles y el tamaño al cambiar con teclado", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 520 });
  await fixture(page);
  const trigger = page.getByRole("button", { name: /^(Navegación|Menú)/ });
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Navegación" });
  const tabs = dialog.getByRole("tab");
  await expect(tabs).toHaveCount(3);
  await expect(dialog.getByRole("heading")).toBeFocused();
  const size = await dialog.boundingBox();
  for (const tab of await tabs.all())
    await expect(tab).toBeInViewport({ ratio: 0.99 });
  await tabs.first().press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("button", { name: /Vista actual del libro/ }),
  ).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(size);
  await dialog.screenshot({
    path: info.outputPath("compact-reports.png"),
    animations: "disabled",
  });
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("button", { name: "Automatizaciones" }),
  ).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(size);
  await dialog.screenshot({
    path: info.outputPath("compact-tools.png"),
    animations: "disabled",
  });
  const audit = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
  ).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("la privacidad se mantiene al consultar cifras y el reparto de cajas", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("nexora.device.v1", JSON.stringify({ privacy: true })),
  );
  await fixture(page);
  await navigate(page, "Resumen");
  const area = page.getByRole("main");
  await expect(area.getByText("Privacidad activada")).toBeVisible();
  await expect(area).not.toContainText("€");
  await navigate(page, "Informes por periodo");
  const shelf = area.getByRole("group", { name: "Informes del catálogo" });
  await shelf
    .getByRole("button", { name: "Libro de caja", exact: true })
    .click();
  await area.getByText("Columnas del libro").click();
  await area.getByRole("checkbox", { name: "Reparto en céntimos" }).check();
  const table = area.getByRole("table");
  await expect(
    table.getByRole("columnheader", { name: "Reparto en céntimos" }),
  ).toBeVisible();
  await expect(table).toContainText("••••");
  await expect(table).not.toContainText("12000");
  await expect(table).not.toContainText("€");
});

test.describe("navegación táctil", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 580 } });
  test("abre herramientas sin pasar el cursor sobre un submenú", async ({
    page,
  }) => {
    await fixture(page);
    await page.getByRole("button", { name: /^(Navegación|Menú)/ }).tap();
    const dialog = page.getByRole("dialog", { name: "Navegación" });
    await dialog.getByRole("tab", { name: "Herramientas" }).tap();
    await dialog.getByRole("button", { name: "Automatizaciones" }).tap();
    await expect(
      page.getByRole("main").getByRole("heading", { name: "Automatizaciones" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Volver al libro" }).tap();
    await expect(page.locator("#main-book")).toBeVisible();
  });
});

test("al editar el periodo se impide exportar con resultados desactualizados", async ({
  page,
}) => {
  await fixture(page);
  await navigate(page, "Informes por periodo");
  const area = page.getByRole("main");
  const period = area.getByRole("combobox", { name: "Periodo", exact: true });
  await period.click();
  await page.getByRole("option", { name: "Rango de fechas" }).click();
  const start = area.getByRole("textbox", { name: "Desde", exact: true });
  const date = await start.inputValue();
  await start.fill("02" + date.slice(2));
  await start.press("Tab");
  // The dates apply on their own: there is no button to remember.
  await expect(area.locator(".dates")).toHaveText(/^\s*02 /);
  await expect(
    area.getByRole("button", { name: "CSV", exact: true }),
  ).toBeEnabled();
  await expect(start).toHaveValue("02" + date.slice(2));

  await period.click();
  await page.getByRole("option", { name: "Este trimestre" }).click();
  // The list is drawn inside the select while it closes.
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(period).toContainText("trimestre");
  const current = await period.innerText();
  const back = area.getByRole("button", { name: "Periodo anterior" });
  // Two quick steps are two quarters, even while the first one loads.
  await back.click();
  await back.click();
  await expect(period).not.toHaveText(current);
  await expect(start).toHaveCount(0);
  await area.getByRole("button", { name: "Periodo siguiente" }).click();
  await area.getByRole("button", { name: "Periodo siguiente" }).click();
  await expect(period).toHaveText(current);
  await expect(
    area.getByRole("button", { name: "CSV", exact: true }),
  ).toBeEnabled();
});

test("el buscador conserva el tamaño, cruza grupos con el teclado y reconoce sinónimos", async ({
  page,
}) => {
  await fixture(page);
  await page.getByRole("button", { name: "Buscar una acción" }).click();
  const dialog = page.getByRole("dialog", { name: "Buscar una acción" });
  const input = dialog.getByLabel("¿Qué quieres hacer?");
  await expect(input).toBeFocused();
  const size = await dialog.boundingBox();
  await input.press("ArrowDown");
  await expect(dialog.getByRole("button", { name: /^Entrada/ })).toBeFocused();
  await dialog
    .getByRole("button", { name: /^Cierre de jornada/ })
    .press("ArrowDown");
  await expect(
    dialog.getByRole("button", { name: "Resumen", exact: true }),
  ).toBeFocused();
  await input.fill("no coincido");
  await expect(dialog.getByRole("status")).toContainText("No hay acciones");
  expect(await dialog.boundingBox()).toEqual(size);
  await dialog.getByRole("button", { name: "Borrar búsqueda" }).click();
  await expect(input).toBeFocused();
  await input.fill("gastos");
  await input.press("ArrowDown");
  await expect(dialog.getByRole("button", { name: /^Salida/ })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(input).toBeFocused();
  await input.fill("facturas");
  await input.press("Enter");
  await expect(
    page.getByRole("main").getByRole("heading", { name: "Documentos" }),
  ).toBeVisible();
});

async function documentFixture(page: Page) {
  await fixture(page);
  await page.evaluate(async () => {
    const api = (window as any).__TAURI_INTERNALS__;
    const invoke = api.invoke;
    const bytes = new TextEncoder().encode("Documento de prueba");
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    )
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("");
    const edited = new Map<string, any>();
    const examples = [
      [
        "Factura de material.pdf",
        "Papelería del Sur",
        "FS-241",
        "Factura",
        "1250",
      ],
      [
        "Ticket de mensajería.pdf",
        "Envíos del Norte",
        "ENV-042",
        "Ticket",
        "4500",
      ],
      [
        "Recibo de mantenimiento.pdf",
        "Servicios Técnicos",
        "ST-087",
        "Recibo",
        "4500",
      ],
    ];
    api.invoke = async (cmd: string, args: any) => {
      if (
        cmd === "mutate_and_get_book" &&
        args.action.type === "record_document"
      ) {
        edited.set(args.action.id, args.action.note);
        return invoke("get_book", { query: args.query });
      }
      if (cmd === "attachment_bytes") return bytes.slice().buffer;
      if (cmd === "write_export_binary") {
        (window as any).exported = Array.from(new Uint8Array(args));
        return;
      }
      const result = await invoke(cmd, args);
      if (cmd !== "operations") return result;
      if (args.scope.mode === "summary")
        return { ...result, files: 3, bytes: bytes.length * 3, missing: 1 };
      if (!result.rows) return result;
      const rows = result.rows.map((r: any) => {
        const i = (Number(r.id) - 1) / 2;
        if (!examples[i]) return r;
        const [name, supplier, reference, kind, amount] = examples[i];
        return {
          ...r,
          concept: supplier,
          files: [
            {
              id: "sample-" + i,
              name,
              mime: "application/pdf",
              note: edited.get("sample-" + i) ?? {
                supplier,
                reference,
                verified: i !== 1,
                amount,
                issued: r.date,
                class: kind,
              },
              size: bytes.length,
              digest,
            },
          ],
        };
      });
      return { ...result, rows };
    };
  });
}
async function checkPanel(page: Page) {
  const panel = page.locator("nx-operations .page-content");
  expect(
    await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  const audit = await new AxeBuilder({ page })
    .include("nx-operations")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect
    .soft(
      audit.violations.map((v) => [
        v.id,
        v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary]),
      ]),
    )
    .toEqual([]);
}

test("los cinco pasos revisan adjuntos, incidencias y el contenido del ZIP", async ({
  page,
}, info) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await documentFixture(page);
  await navigate(page, "Paquete de asesoría");
  const wizard = page.locator("mat-stepper");
  const next = wizard.getByRole("button", { name: "Continuar" });
  for (let i = 1; i <= 5; i++) {
    await expect(wizard.getByText("Paso " + i + " de 5")).toBeVisible();
    if (i === 2) {
      const include = wizard.getByRole("switch", {
        name: "Incluir justificantes",
      });
      await expect(include).not.toBeChecked();
      await include.click();
      await wizard
        .getByRole("checkbox", { name: /Ticket de mensajería/ })
        .uncheck();
      await expect(wizard).toContainText("2 de 3 seleccionados");
    }
    if (i === 3) {
      await wizard.getByRole("button", { name: "Atrás" }).click();
      await expect(
        wizard.getByRole("checkbox", { name: /Ticket de mensajería/ }),
      ).not.toBeChecked();
      await next.click();
    }
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: info.outputPath("paquete-" + i + ".png"),
      animations: "disabled",
    });
    await checkPanel(page);
    if (i !== 5) await next.click();
  }
  await wizard.getByRole("button", { name: "Guardar ZIP" }).click();
  await expect(
    page.getByText("Archivo guardado en este equipo."),
  ).toBeVisible();
  const { unzipSync } = await import("fflate");
  const archive = unzipSync(
    new Uint8Array(await page.evaluate(() => (window as any).exported)),
  );
  expect(
    Object.keys(archive)
      .filter((path) => path.startsWith("Justificantes/"))
      .sort(),
  ).toEqual(["Justificantes/sample-0.pdf", "Justificantes/sample-2.pdf"]);
  expect(
    JSON.parse(new TextDecoder().decode(archive["Manifiesto.json"])).attached,
  ).toBe(2);
  expect(new TextDecoder().decode(archive["06_Documentos.csv"])).not.toContain(
    "ENV-042",
  );
});

test("Documentos permite comparar importes y descargar una selección entre filtros", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await documentFixture(page);
  await navigate(page, "Documentos");
  const area = page.locator("nx-documents");
  const capture = async (name: string) => {
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: info.outputPath(name + ".png"),
      animations: "disabled",
    });
    await checkPanel(page);
  };
  await expect(area.locator(".doc")).toHaveCount(3);
  await capture("documentos");
  await area.getByRole("radio", { name: "Ver lista" }).click();
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await capture("lista");
  const input = area.getByRole("searchbox");
  await input.fill("papeleria");
  await expect(area.locator(".doc")).toHaveCount(1);
  await area.getByRole("checkbox", { name: /Seleccionar Factura de/ }).check();
  await area.getByRole("button", { name: "Ficha", exact: true }).click();
  await expect(area.getByText("Movimiento asociado")).toBeVisible();
  await expect(area.getByText(/difiere del movimiento/)).toBeVisible();
  await capture("ficha");
  const amount = area.getByRole("textbox", { name: /Importe del documento/ });
  await amount.fill("45,00");
  await expect(area.getByText(/difiere del movimiento/)).toHaveCount(0);
  await amount.fill("1,222");
  await expect(
    area.getByRole("button", { name: "Guardar ficha" }),
  ).toBeDisabled();
  await area.getByRole("button", { name: "Volver", exact: true }).click();
  await page.getByRole("button", { name: "Descartar", exact: true }).click();
  await expect(input).toHaveValue("papeleria");
  await input.fill("envios");
  await expect(area.getByRole("status")).toContainText(
    "1 fuera de la vista actual",
  );
  await area
    .getByRole("checkbox", { name: "Seleccionar todos los resultados" })
    .check();
  await area.getByRole("button", { name: /Descargar selección/ }).click();
  await expect(
    page.getByText("Archivo guardado en este equipo."),
  ).toBeVisible();
  const { unzipSync } = await import("fflate");
  const archive = unzipSync(
    new Uint8Array(await page.evaluate(() => (window as any).exported)),
  );
  expect(
    Object.keys(archive)
      .filter((path) => path.startsWith("Justificantes/"))
      .sort(),
  ).toEqual(["Justificantes/sample-0.pdf", "Justificantes/sample-1.pdf"]);
  const manifest = JSON.parse(
    new TextDecoder().decode(archive["Manifiesto.json"]),
  );
  expect(Object.keys(manifest).sort()).toEqual([
    "attached",
    "created",
    "files",
    "format",
    "scope",
  ]);
  expect(manifest.attached).toBe(2);
  expect(
    manifest.files.map((file: { name: string }) => file.name).sort(),
  ).toEqual(
    Object.keys(archive)
      .filter((name) => name !== "Manifiesto.json")
      .sort(),
  );
  await area.getByText("Quitar selección").click();
  await area.getByText("Limpiar filtros de documentos").click();
  await area.getByRole("button", { name: /Gastos sin justificante/ }).click();
  await expect(area.getByRole("button", { name: "Adjuntar" })).toHaveCount(1);
  await capture("pendientes");
});

test("el paquete y la ficha caben a 320 píxeles con tema oscuro", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await documentFixture(page);
  await page.setViewportSize({ width: 320, height: 620 });
  await expect(
    page.getByRole("button", { name: /^(Navegación|Menú)/ }),
  ).toBeVisible();
  await navigate(page, "Documentos");
  const area = page.locator("nx-documents");
  await checkPanel(page);
  await area
    .getByRole("button", { name: "Ficha", exact: true })
    .first()
    .click();
  await checkPanel(page);
  await area.getByRole("button", { name: "Volver", exact: true }).click();
  await navigate(page, "Paquete de asesoría");
  const wizard = page.locator("mat-stepper");
  for (let i = 1; i <= 5; i++) {
    if (i === 2)
      await wizard
        .getByRole("switch", { name: "Incluir justificantes" })
        .click();
    await expect(wizard.getByText("Paso " + i + " de 5")).toBeVisible();
    await page.screenshot({
      path: info.outputPath("compacto-" + i + ".png"),
      animations: "disabled",
    });
    expect
      .soft(await wizard.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    expect
      .soft(
        await wizard
          .locator(".stage")
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBeLessThanOrEqual(1);
    await checkPanel(page);
    if (i !== 5)
      await wizard.getByRole("button", { name: "Continuar" }).click();
  }
});

test("guardar una ficha conserva los filtros, el foco y la selección", async ({
  page,
}) => {
  await documentFixture(page);
  await navigate(page, "Documentos");
  const area = page.locator("nx-documents");
  await area.getByRole("searchbox").fill("envios");
  await area.getByRole("radio", { name: "Ver lista" }).click();
  const selected = area.getByRole("checkbox", { name: /Seleccionar Ticket/ });
  await selected.check();
  const edit = area.getByRole("button", { name: "Ficha", exact: true });
  await edit.click();
  await area.getByLabel("Referencia", { exact: true }).fill("ENV-044");
  await area.getByRole("checkbox", { name: "Documento verificado" }).check();
  await area.getByRole("button", { name: "Guardar ficha" }).click();
  await expect(edit).toBeFocused();
  await expect(area.getByRole("searchbox")).toHaveValue("envios");
  await expect(area.getByRole("radio", { name: "Ver lista" })).toBeChecked();
  await expect(selected).toBeChecked();
  await expect(area.locator(".doc")).toContainText("ENV-044");
  await expect(area.locator(".doc")).toContainText("Verificado");
});

test("el paquete comprueba el límite y deja revisar más de treinta incidencias sin revelar importes", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("nexora.device.v1", JSON.stringify({ privacy: true })),
  );
  await fixture(page);
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const invoke = api.invoke;
    api.invoke = async (cmd: string, args: any) => {
      const result = await invoke(cmd, args);
      if (cmd !== "operations") return result;
      if (args.scope.mode === "summary")
        return {
          ...result,
          total: { ...result.total, count: 33 },
          missing: 32,
        };
      if (!result.rows) return result;
      const row = result.rows.find((r: any) => r.files.length);
      const file = row.files[0];
      return {
        ...result,
        rows: [
          {
            ...row,
            files: Array.from({ length: 10 }, (_, i) => ({
              ...file,
              id: "file-" + i,
              name: "Archivo " + i + ".pdf",
              size: 10 * 1024 * 1024,
            })),
          },
          ...Array.from({ length: 32 }, (_, i) => ({
            ...row,
            id: "extra-" + i,
            concept: "Gasto " + i,
            files: [],
          })),
        ],
      };
    };
  });
  await navigate(page, "Paquete de asesoría");
  const wizard = page.locator("mat-stepper");
  const next = wizard.getByRole("button", { name: "Continuar" });
  await expect(wizard).not.toContainText("€");
  await next.click();
  await wizard.getByRole("switch", { name: "Incluir justificantes" }).click();
  await expect(next).toBeDisabled();
  await expect(wizard.getByRole("alert")).toContainText("96 MiB");
  await wizard.getByRole("checkbox", { name: /Archivo 0/ }).uncheck();
  await next.click();
  await expect(wizard.getByText("Incidencias · 32")).toBeVisible();
  for (let i = 0; i < 5; i++)
    await wizard.getByRole("button", { name: "Página siguiente" }).click();
  await expect(wizard.getByText("Gasto 31", { exact: true })).toBeVisible();
  await next.click();
  await expect(wizard).not.toContainText("€");
  await expect(wizard).toContainText("••••");
  await next.click();
  await expect(wizard).toContainText(
    "Los importes ocultos en pantalla aparecerán en los archivos.",
  );
});

test("una búsqueda del paquete solo cambia los justificantes que coinciden", async ({
  page,
}) => {
  await documentFixture(page);
  await navigate(page, "Paquete de asesoría");
  const w = page.locator("mat-stepper");
  const next = w.getByRole("button", { name: "Continuar" });
  await next.click();
  await w.getByRole("switch", { name: "Incluir justificantes" }).click();
  await w.getByRole("button", { name: "Quitar todos" }).click();
  const search = w.getByRole("searchbox");
  await search.fill("mensajeria");
  await expect(w.getByRole("checkbox")).toHaveCount(1);
  await w.getByRole("button", { name: /^Seleccionar/ }).click();
  await expect(w).toContainText("1 de 3 seleccionados", { timeout: 2000 });
  await search.fill("material");
  await w.getByRole("button", { name: /^Seleccionar/ }).click();
  await w.getByRole("button", { name: /^Quitar/ }).click();
  await search.fill("no coincide");
  await expect(w.getByRole("button", { name: /^Seleccionar/ })).toBeDisabled();
  await expect(w.getByRole("button", { name: /^Quitar/ })).toBeDisabled();
  await search.fill("");
  await expect(
    w.getByRole("checkbox", { name: /Ticket de mensajería/ }),
  ).toBeChecked();
  for (let i = 0; i < 3; i++) await next.click();
  await w.getByRole("button", { name: "Guardar ZIP" }).click();
  await expect(
    page.getByText("Archivo guardado en este equipo."),
  ).toBeVisible();
  const { unzipSync } = await import("fflate");
  const zip = unzipSync(
    new Uint8Array(await page.evaluate(() => (window as any).exported)),
  );
  expect(
    Object.keys(zip).filter((k) => k.startsWith("Justificantes/")),
  ).toEqual(["Justificantes/sample-1.pdf"]);
  const meta = JSON.parse(new TextDecoder().decode(zip["Manifiesto.json"]));
  expect(meta).toMatchObject({
    attached: 1,
    opening: "70000",
    closing: "100000",
  });
});

test("una ficha ya guardada se puede releer sin repetir la escritura", async ({
  page,
}) => {
  await documentFixture(page);
  await navigate(page, "Documentos");
  const area = page.locator("nx-documents");
  await area.getByRole("searchbox").fill("envios");
  await area.getByRole("button", { name: "Ficha", exact: true }).click();
  await area.getByRole("textbox", { name: "Referencia" }).fill("ENV-120");
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const invoke = api.invoke;
    let writes = 0,
      fail = false;
    api.invoke = async (cmd: string, args: any) => {
      if (
        cmd === "mutate_and_get_book" &&
        args.action.type === "record_document"
      ) {
        document.body.dataset.writes = String(++writes);
        await invoke(cmd, args);
        fail = true;
        throw {
          code: "WRITE_COMMITTED",
          committed: true,
          message: "No se ha podido releer el libro.",
        };
      }
      if (cmd === "get_book" && fail) {
        fail = false;
        throw { code: "READ_FAILED", message: "Lectura interrumpida" };
      }
      return invoke(cmd, args);
    };
  });
  await area.getByRole("button", { name: "Guardar ficha" }).click();
  const retry = area.getByRole("button", { name: "Actualizar documentos" });
  await expect(retry).toBeVisible({ timeout: 3000 });
  await expect(area.getByText("Cambios sin guardar")).toHaveCount(0);
  await retry.click();
  await expect(area.getByRole("alert")).toContainText("guardado");
  await retry.click();
  await expect(
    area.getByRole("button", { name: "Ficha", exact: true }),
  ).toBeFocused();
  await expect(area.getByRole("searchbox")).toHaveValue("envios");
  await expect(area).toContainText("ENV-120");
  await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
});

test("Resumen busca movimientos vigentes aunque toda la primera página esté anulada", async ({
  page,
}) => {
  await fixture(page);
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const invoke = api.invoke;
    api.invoke = async (cmd: string, args: any) => {
      const result = await invoke(cmd, args);
      if (cmd !== "operations" || args.scope.mode !== "page") return result;
      if (args.scope.cursor) return result;
      return {
        ...result,
        rows: Array.from({ length: 500 }, (_, index) => ({
          ...result.rows[0],
          voided: true,
          id: "anulado" + index,
        })),
        cursor: [args.scope.to, "1", "anulado499"],
      };
    };
  });
  await navigate(page, "Resumen");
  const latest = page.locator("nx-overview .recent");
  await expect(latest).toHaveCount(5, { timeout: 2500 });
  await expect(page.getByText("Sin movimientos vigentes.")).toHaveCount(0);
});

test("unas preferencias incompletas no impiden usar informes ni tareas", async ({
  page,
}) => {
  await fixture(page);
  await page.evaluate(() => {
    localStorage.setItem(
      "nx.operations.v1.operations-fixture",
      JSON.stringify({
        favorites: ["Antiguo", "Resumen diario", "Resumen diario"],
        columns: ["Antigua"],
        done: null,
        deferred: null,
        advisor: true,
        missing: true,
        chart: false,
      }),
    );
  });
  await navigate(page, "Informes por periodo");
  const area = page.locator("nx-operations");
  const shelf = area.getByRole("group", { name: "Informes del catálogo" });
  await expect(shelf.getByRole("button", { name: "Antiguo" })).toHaveCount(0);
  await shelf
    .getByRole("button", { name: "Libro de caja", exact: true })
    .click();
  await expect(
    area.getByRole("columnheader", { name: "Efecto" }),
  ).toBeVisible();
  await navigate(page, "Tareas pendientes");
  await expect(area.getByText(/Gastos sin justificante · 3/)).toBeVisible();
  await navigate(page, "Automatizaciones");
  await expect(
    area.getByRole("checkbox", { name: "Gastos sin justificante" }),
  ).toBeChecked();
});

test("aplicar otro periodo revoca el permiso de adjuntar justificantes", async ({
  page,
}) => {
  await documentFixture(page);
  await navigate(page, "Paquete de asesoría");
  const w = page.locator("mat-stepper");
  const next = w.getByRole("button", { name: "Continuar" });
  await next.click();
  const include = w.getByRole("switch", { name: "Incluir justificantes" });
  await include.click();
  await w.getByRole("searchbox").fill("ticket");
  await w.getByRole("button", { name: "Atrás" }).click();
  await w.getByRole("button", { name: "Usar el mes anterior" }).click();
  await next.click();
  await expect(include).not.toBeChecked({ timeout: 2500 });
  await include.click();
  await expect(w.getByRole("searchbox")).toHaveValue("");
  await include.click();
  for (let i = 0; i < 3; i++) await next.click();
  await w.getByRole("button", { name: "Guardar ZIP" }).click();
  await expect(
    page.getByText("Archivo guardado en este equipo."),
  ).toBeVisible();
  const { unzipSync } = await import("fflate");
  const zip = unzipSync(
    new Uint8Array(await page.evaluate(() => (window as any).exported)),
  );
  expect(
    Object.keys(zip).filter((k) => k.startsWith("Justificantes/")),
  ).toEqual([]);
  expect(zip["06_Documentos.csv"]).toBeUndefined();
});

test("un cursor repetido detiene la carga y permite volver a intentarlo", async ({
  page,
}) => {
  await fixture(page);
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const invoke = api.invoke;
    let calls = 0;
    api.invoke = async (cmd: string, args: any) => {
      const result = await invoke(cmd, args);
      if (
        cmd === "operations" &&
        args.scope.mode === "documents" &&
        ++calls <= 2
      )
        return { ...result, cursor: [args.scope.to, "2", "ultimo"] };
      return result;
    };
  });
  await navigate(page, "Documentos");
  const area = page.locator("nx-operations");
  await expect(area.getByRole("alert")).toContainText("siguiente página", {
    timeout: 3000,
  });
  await expect(area.locator("nx-documents")).toHaveCount(0);
  await area.getByRole("button", { name: "Actualizar", exact: true }).click();
  await expect(area.getByText("Factura.pdf")).toHaveCount(1);
});

test("el catálogo pone delante los favoritos y en ventanas estrechas es un desplegable", async ({
  page,
}) => {
  await fixture(page);
  await navigate(page, "Informes por periodo");
  const area = page.locator("nx-operations");
  const shelf = area.getByRole("group", { name: "Informes del catálogo" });
  await shelf.getByRole("button", { name: "Descuadres", exact: true }).click();
  await expect(
    area.getByRole("heading", { name: "Descuadres", exact: true }),
  ).toBeVisible();
  await area.getByRole("button", { name: "Añadir a favoritos" }).click();
  await expect(shelf.getByRole("button").first()).toHaveText(
    /Descuadres\s*Favorito/,
  );
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(shelf).toBeHidden();
  await expect(
    area.getByRole("combobox", { name: "Informe", exact: true }),
  ).toHaveText("Descuadres");
});

test("Jornadas muestra el mes con el estado de cada día y su detalle al lado", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { from, to } = monthRange();
  const on = (day: number) => from.slice(0, 8) + String(day).padStart(2, "0");
  const closing = (day: number, counted: string, state = "closed") => ({
    date: on(day),
    state,
    expected: "50000",
    counted,
    closing: "50000",
    adjusted: false,
    reason: day === 3 ? "Cambio mal dado" : "",
  });
  // The last day of the month, so every day of the fixture has passed.
  await page.clock.setFixedTime(new Date(to + "T12:00:00"));
  await fixture(page, 0, [
    closing(2, "50000"),
    closing(3, "49500"),
    closing(4, "50000", "review"),
  ]);
  await navigate(page, "Jornadas");
  const calendar = page.locator("nx-day-calendar");
  const cell = (day: number) => calendar.locator(`[data-day="${on(day)}"]`);
  const detail = calendar.getByRole("region", { name: "Jornada elegida" });
  await expect(cell(1)).toHaveAccessibleName(/Sin cerrar, 1 movimiento$/);
  await expect(cell(2)).toHaveAccessibleName(/Cuadrada/);
  await expect(cell(3)).toHaveAccessibleName(/Con diferencia, .5,00\s€/);
  await expect(cell(4)).toHaveAccessibleName(/Pendiente de revisión/);
  await expect(detail).toContainText("Hoy, sin cerrar");

  await cell(3).click();
  await expect(detail).toContainText("Con diferencia");
  await expect(detail).toContainText("Cambio mal dado");
  await expect(detail).toContainText("495,00");
  // The arrows move day by day and week by week, with a single Tab stop.
  await page.keyboard.press("ArrowRight");
  await expect(cell(4)).toBeFocused();
  await expect(detail).toContainText("Pendiente de revisión");
  await page.keyboard.press("ArrowDown");
  await expect(cell(11)).toBeFocused();
  await expect(calendar.locator('.cell[tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowLeft");
  await expect(cell(3)).toBeFocused();
  await calendar.evaluate((el) =>
    Promise.all(
      el.getAnimations({ subtree: true }).map((motion) => motion.finished),
    ),
  );
  const audit = await new AxeBuilder({ page })
    .include("nx-day-calendar")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
  ).toEqual([]);

  // Its movements, and back to the same day.
  await detail.getByRole("button", { name: "Ver movimientos" }).click();
  const main = page.getByRole("main");
  await expect(
    main.getByRole("button", { name: /Venta en tienda/ }),
  ).toHaveCount(1);
  await main.getByRole("button", { name: "Volver a Jornadas" }).click();
  await expect(detail).toContainText("Cambio mal dado");

  // On a phone the day chosen comes into view, below the month.
  await page.setViewportSize({ width: 390, height: 844 });
  await cell(2).click();
  await expect(detail).toBeInViewport({ ratio: 0.6 });
  expect(
    await page
      .locator(".page-content")
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(0);
});

test("todas las secciones empiezan donde empieza el libro", async ({
  page,
}) => {
  await fixture(page);
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await navigate(page, "Libro de caja");
    const left = async () =>
      (await page
        .getByRole("main")
        .getByRole("heading", { level: 1 })
        .boundingBox())!.x;
    const book = await left();
    for (const name of ["Resumen", "Jornadas", "Documentos"]) {
      await navigate(page, name);
      expect(Math.abs((await left()) - book)).toBeLessThanOrEqual(1);
    }
  }
});
