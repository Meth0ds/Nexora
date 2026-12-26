import { test, expect, type Page } from "@playwright/test";
import { monthRange, today } from "../../src/money";
import { preview } from "../../src/preview";
import type { EntryView, Query } from "../../src/types";
const entryShortcut = process.platform === "darwin" ? "Meta+Shift+e" : "Alt+e";
const outgoingShortcut =
  process.platform === "darwin" ? "Meta+Shift+s" : "Alt+s";
const reportCanvas = (page: Page) =>
  page
    .getByRole("region", { name: "Vista previa del informe PDF" })
    .locator("canvas");
test("configuración, recaudación agrupada, gasto, informe y recuperación", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  await page.goto("/");
  await page
    .getByLabel("Nombre del negocio o del libro")
    .fill("Nexora · Prueba de negocio");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page
    .getByLabel("Fecha de apertura", { exact: true })
    .fill(today().slice(0, 7) + "-01");
  await page.getByLabel("Efectivo inicial (€)").fill("450,00");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  // The bridge resolves the default directory independently of the wizard steps.
  await expect(
    page.getByRole("textbox", { name: "Carpeta de copias" }),
  ).toHaveValue(/\S/);
  await page.getByRole("button", { name: "Abrir mi libro" }).click();
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Nueva entrada" });
  await form.getByText("Caja 1", { exact: true }).click();
  await form.getByText("Caja 2", { exact: true }).click();
  const firstAllocation = form.getByLabel("Importe Caja 1", { exact: true });
  await firstAllocation.fill("90.000.000.000,00");
  await form.getByLabel("Importe Caja 2").fill("0,01");
  await form.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(
    form.getByRole("status").filter({ hasText: "La suma del reparto supera" }),
  ).toBeVisible();
  await expect(firstAllocation).toBeFocused();
  await expect(page.locator(".movement-row")).toHaveCount(0);
  await form.getByLabel("Importe Caja 1").fill("175,00");
  await form.getByLabel("Importe Caja 2").fill("125,00");
  await form.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.locator('[data-testid="closing-balance"]')).toHaveText(
    "750,00 €",
  );
  await expect(page.locator(".movement-row")).toHaveCount(1);
  await expect(page.locator(".concept-button")).toContainText(
    "Caja 1 + Caja 2",
  );
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const out = page.getByRole("dialog", { name: "Nueva salida" });
  await out
    .getByLabel("Concepto", { exact: true })
    .fill("Material de limpieza");
  await out.getByLabel("Importe", { exact: true }).fill("24,00");
  await out.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByTestId("closing-balance")).toHaveText("726,00 €");
  await expect(page.locator(".movement-row")).toHaveCount(2);
  await page.getByRole("radio", { name: "Movimientos", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /^Material de limpieza/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page
    .locator(".filter-boxes")
    .getByText("Caja 1", { exact: true })
    .click();
  await expect(page.locator(".query-summary")).toContainText("175,00 €");
  await expect(page.locator(".movement-row").first()).toContainText("175,00 €");
  await expect(page.locator(".movement-row").first()).not.toContainText(
    "300,00 €",
  );
  await expect(page.getByTestId("closing-balance")).toHaveText("726,00 €");
  await page
    .getByRole("button", { name: "Limpiar filtros", exact: true })
    .click();
  await page.getByLabel("Seleccionar Caja 1 + Caja 2", { exact: true }).check();
  await page
    .getByLabel("Seleccionar Material de limpieza", { exact: true })
    .check();
  await page
    .getByRole("button", { name: "Informes de la vista actual", exact: true })
    .click();
  await expect(page.getByRole("combobox", { name: "Contenido" })).toHaveText(
    "Consulta completa",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Informe de selección", exact: true })
    .click();
  await expect(reportCanvas(page)).toBeVisible({
    timeout: 60000,
  });
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Guardar PDF", exact: true }).click();
  const download = await downloadPromise;
  await download.saveAs(testInfo.outputPath("informe.pdf"));
  const csvPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar CSV", exact: true }).click();
  await (await csvPromise).saveAs(testInfo.outputPath("informe.csv"));
  const excelPromise = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Exportar Excel", exact: true })
    .click();
  const excelPath = testInfo.outputPath("informe.xlsx");
  await (await excelPromise).saveAs(excelPath);
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(excelPath);
  expect(workbook.getWorksheet("Informe")?.getCell("E6").value).toBe(300);
  expect(workbook.getWorksheet("Informe")?.getCell("D7").value).toBe(-24);
  expect(workbook.getWorksheet("Informe")?.getCell("F5").value).toBe(
    "Saldo real (referencia)",
  );
  expect(workbook.getWorksheet("Informe")?.getCell("F6").value).toBe(750);
  expect(workbook.getWorksheet("Informe")?.getCell("F7").value).toBe(726);
  expect(workbook.getWorksheet("Movimientos")?.getCell("O3").value).toBe(726);
  expect(workbook.getWorksheet("Movimientos")?.getCell("M3").value).toBe(-24);
  expect(workbook.getWorksheet("Resumen")?.getCell("B7").value).toBe(-24);
  expect(workbook.getWorksheet("Movimientos")?.getCell("E2").value).toBe(
    "30000",
  );
  expect(workbook.getWorksheet("Movimientos")?.rowCount).toBe(3);
  await page.getByRole("button", { name: "Cerrar ventana" }).click();
  await page.getByLabel("Quitar selección").click();
  await page.screenshot({
    path: testInfo.outputPath("libro.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Acciones Material de limpieza" })
    .click();
  await page
    .getByRole("menuitem", { name: "Anular movimiento", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Anular movimiento", exact: true })
    .click();
  await expect(page.getByTestId("closing-balance")).toHaveText("750,00 €");
  await page.getByRole("button", { name: "Deshacer", exact: true }).click();
  await expect(page.getByTestId("closing-balance")).toHaveText("726,00 €");
  // Recover through the independent list with the real SQLite bridge.
  await page
    .getByRole("button", { name: "Acciones Material de limpieza" })
    .click();
  await page.getByRole("menuitem", { name: "Anular movimiento" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Anular movimiento" })
    .click();
  await expect(page.getByTestId("closing-balance")).toHaveText("750,00 €");
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Movimientos anulados" }).click();
  const voided = page.getByRole("dialog", { name: "Movimientos anulados" });
  await voided.getByRole("textbox").fill("limpieza");
  await voided
    .getByRole("button", { name: "Recuperar Material de limpieza" })
    .click();
  await expect(voided).toContainText("El saldo disminuirá");
  await voided.getByRole("button", { name: "Recuperar movimiento" }).click();
  await expect(voided).toContainText("Sin coincidencias");
  await voided.getByRole("button", { name: "Ver en el libro" }).click();
  await expect(
    page.getByRole("button", { name: "Deshacer", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByTestId("closing-balance")).toHaveText("726,00 €");
  await page.reload();
  await expect(page.getByTestId("closing-balance")).toHaveText("726,00 €");
  expect(errors).toEqual([]);
  await page.getByRole("radio", { name: "Movimientos", exact: true }).click();
  const first = page
    .locator(".movement-row")
    .filter({ has: page.getByRole("button", { name: /^Caja 1 \+ Caja 2/ }) });
  const second = page.locator(".movement-row").filter({
    has: page.getByRole("button", { name: /^Material de limpieza/ }),
  });
  const source = await second.locator(".drag-handle").boundingBox();
  const target = await first.boundingBox();
  await page.mouse.move(source!.x + 8, source!.y + 8);
  await page.mouse.down();
  await page.mouse.move(source!.x + 8, source!.y - 10, { steps: 4 });
  await page.mouse.move(source!.x + 8, target!.y + 4, { steps: 15 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  await expect(page.locator(".movement-row").first()).toContainText(
    "Material de limpieza",
  );
  await expect(page.locator(".movement-row").first()).toContainText("426,00 €");
  await expect(page.getByTestId("closing-balance")).toHaveText("726,00 €");
  await page.reload();
  await page.getByRole("radio", { name: "Movimientos", exact: true }).click();
  await expect(page.locator(".movement-row").first()).toContainText(
    "Material de limpieza",
  );
  await page.route(
    "**/bridge/mutate_and_get_book",
    (route) =>
      route.fulfill({
        status: 400,
        json: { error: "Fallo de escritura de prueba" },
      }),
    { times: 1 },
  );
  const reorderHandle = second.locator(".drag-handle");
  await reorderHandle.press("ArrowDown");
  await expect(page.locator(".persistent-error")).toContainText(
    "Fallo de escritura de prueba",
  );
  await expect(page.locator(".movement-row").first()).toContainText(
    "Material de limpieza",
  );
  await expect(reorderHandle).toBeFocused();
  await page
    .getByRole("button", { name: "Reintentar orden", exact: true })
    .press("Enter");
  await expect(page.locator(".movement-row").last()).toContainText(
    "Material de limpieza",
  );
  await expect(second.locator(".concept-button")).toBeFocused();
  await expect(page.getByTestId("closing-balance")).toHaveText("726,00 €");
});

test("Ver movimiento enfoca la inserción exacta y Ajustes recupera una lectura fallida", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const date = today();
  const fixture = preview({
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
  fixture.settings!.backup_dir = "/tmp/copias";
  fixture.boxes.push(
    ...Array.from({ length: 36 }, (_, index) => ({
      id: `extra-${index}`,
      name: `Caja auxiliar ${index + 1}`,
      active: true,
    })),
  );
  const last: EntryView = {
    id: "last",
    date,
    position: 2,
    kind: "expense",
    concept: "Último del día",
    cents: "200",
    category: "",
    notes: "",
    boxes: [],
    allocations: [],
    allocated: false,
    voided: false,
    version: 1,
    created_at: "",
    updated_at: "",
    balance_cents: "800",
    query_cents: "200",
    pending: false,
  };
  const anchor: EntryView = {
    ...last,
    id: "anchor",
    position: 1,
    concept: "Fila de referencia",
  };
  fixture.entries = [anchor, last];
  fixture.days = [
    {
      date,
      opening_cents: "1000",
      closing_cents: "800",
      income_cents: "0",
      outgoing_cents: "200",
      adjustment_cents: "0",
      count: 2,
    },
  ];
  let failedRefresh = false;
  const view = (query: Query) => {
    const entries = fixture.entries.filter(
      (row) => !query.text || row.concept.includes(query.text),
    );
    return {
      ...fixture,
      query,
      entries,
      days: fixture.days.map((day) => ({ ...day, count: entries.length })),
    };
  };
  await page.route("**/bridge/get_book", async (route) => {
    if (failedRefresh) {
      failedRefresh = false;
      return route.fulfill({
        status: 500,
        json: { error: "Lectura simulada fallida" },
      });
    }
    return route.fulfill({ json: view(route.request().postDataJSON().query) });
  });
  await page.route("**/bridge/mutate_and_get_book", async (route) => {
    const { action, query } = route.request().postDataJSON();
    expect(action.before_id).toBe(anchor.id);
    fixture.entries.unshift({
      ...last,
      ...action.entry,
      id: "inserted",
      position: 1,
      balance_cents: "1500",
    });
    anchor.position = 2;
    last.position = 3;
    return route.fulfill({ json: { ...view(query), saved_id: "inserted" } });
  });
  await page.route("**/bridge/mutate", async (route) => {
    fixture.settings = route.request().postDataJSON().action.settings;
    failedRefresh = true;
    return route.fulfill({ json: "settings" });
  });
  await page.goto("/");
  await page
    .getByRole("textbox", { name: "Buscar movimientos" })
    .fill("Fila de referencia");
  await expect(page.locator(".movement-row")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Acciones Fila de referencia", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Insertar o mover" }).click();
  await page.getByRole("menuitem", { name: "Insertar antes" }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  await entry.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await entry.getByLabel("Importe", { exact: true }).fill("5,00");
  await entry.getByRole("combobox", { name: "Concepto" }).fill("Fila nueva");
  await entry.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(entry).toHaveCount(0);
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.getByRole("button", { name: "Ver movimiento" }).click();
  const inserted = page.getByRole("button", {
    name: "Fila nueva",
    exact: true,
  });
  await expect(inserted).toBeFocused();
  await expect(inserted).toBeInViewport({ ratio: 0.98, timeout: 3000 });

  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog");
  await settings.getByLabel("Nombre del negocio").fill("Nombre actualizado");
  await settings
    .getByRole("button", { name: /Guardar negocio y apertura/ })
    .click();
  await expect(settings.getByRole("alert")).toContainText(
    "El cambio se ha guardado",
  );
  await expect(page.locator(".business")).toHaveText("Mi negocio");
  await settings.getByRole("button", { name: "Actualizar libro" }).click();
  await expect(page.locator(".business")).toHaveText("Nombre actualizado");
});

test("edición, desglose pendiente, errores, teclado y selección entre periodos", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  const originalBalance = await page.getByTestId("closing-balance").innerText();
  await page.keyboard.press(entryShortcut);
  let editor = page.getByRole("dialog", { name: "Nueva entrada" });
  await editor.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await editor.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
  await editor
    .getByRole("radio", { name: "Sin desglose", exact: true })
    .click();
  await editor
    .getByLabel("Concepto", { exact: true })
    .fill("Recaudación pendiente de prueba");
  await editor.getByLabel("Importe", { exact: true }).fill("300,00");
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  const pending = page.locator(".movement-row").filter({
    has: page.getByRole("button", {
      name: "Recaudación pendiente de prueba",
      exact: true,
    }),
  });
  await expect(pending).toContainText("Sin desglose");
  const groupedBalance = await page.getByTestId("closing-balance").innerText();
  await pending
    .getByRole("button", {
      name: "Recaudación pendiente de prueba",
      exact: true,
    })
    .click();
  editor = page.getByRole("dialog", { name: "Editar movimiento" });
  await editor.getByRole("radio", { name: "Por caja", exact: true }).click();
  await editor.getByLabel("Importe Caja 1").fill("175");
  await editor.getByLabel("Importe Caja 2").fill("125");
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(pending).not.toContainText("Sin desglose");
  await expect(page.getByTestId("closing-balance")).toHaveText(groupedBalance);
  // A rejected write must leave the form and all input intact.
  await page.keyboard.press(outgoingShortcut);
  editor = page.getByRole("dialog", { name: "Nueva salida" });
  const conceptInput = editor.getByRole("combobox", { name: "Concepto" });
  await expect(editor.getByLabel("Fecha", { exact: true })).toBeFocused();
  await conceptInput.focus();
  await conceptInput.fill("Recaudación pendiente");
  await expect(
    page.getByRole("option", { name: "Recaudación pendiente de prueba" }),
  ).toBeVisible();
  await conceptInput.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(editor).toBeVisible();
  await conceptInput.press("ArrowDown");
  await expect(
    page.getByRole("option", { name: "Recaudación pendiente de prueba" }),
  ).toBeVisible();
  // Material resets its key manager after the panel's first render.
  // Wait for rendering before moving the active option and accepting it.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await conceptInput.press("ArrowDown");
  await expect(conceptInput).toHaveAttribute("aria-activedescendant", /.+/);
  await conceptInput.press("Enter");
  await expect(conceptInput).toHaveValue("Recaudación pendiente de prueba");
  await expect(editor).toBeVisible();
  await editor
    .getByLabel("Concepto", { exact: true })
    .fill("Salida conservada tras fallo");
  await editor.getByLabel("Importe", { exact: true }).fill("12,345");
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(editor.locator("mat-error")).toContainText("dos decimales");
  await expect(editor.getByLabel("Concepto", { exact: true })).toHaveValue(
    "Salida conservada tras fallo",
  );
  await editor.getByLabel("Importe", { exact: true }).fill("12,34");
  await page.route(
    "**/bridge/mutate_and_get_book",
    (route) =>
      route.fulfill({ status: 400, json: { error: "Disco lleno de prueba" } }),
    { times: 1 },
  );
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText("Disco lleno");
  await expect(editor.getByLabel("Importe", { exact: true })).toHaveValue(
    "12,34",
  );
  await expect(page.getByTestId("closing-balance")).toHaveText(groupedBalance);
  await editor.getByRole("button", { name: "Guardar y añadir otra" }).click();
  await expect(editor.getByLabel("Importe", { exact: true })).toHaveValue("");
  await expect(editor.getByLabel("Concepto", { exact: true })).toHaveValue("");
  await editor.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(editor).not.toBeVisible();
  // Date corrections retain selection across queries and do not duplicate records.
  await pending
    .getByRole("button", {
      name: "Recaudación pendiente de prueba",
      exact: true,
    })
    .click();
  editor = page.getByRole("dialog", { name: "Editar movimiento" });
  await editor
    .getByLabel("Fecha", { exact: true })
    .fill(today().slice(0, 7) + "-01");
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(editor).not.toBeVisible();
  await expect(pending).toHaveCount(1);
  await pending.getByRole("checkbox").check();
  await expect(pending.getByRole("checkbox")).toBeChecked();
  await page.getByRole("combobox", { name: "Periodo", exact: true }).click();
  await page.getByRole("option", { name: "Mes anterior", exact: true }).click();
  await expect(page.locator(".selection-info")).toContainText("1 seleccionado");
  await expect(pending).toHaveCount(0);
  await expect(page.locator(".mat-mdc-select-panel")).toHaveCount(0);
  await page.getByRole("combobox", { name: "Periodo", exact: true }).click();
  await page.getByRole("option", { name: "Este mes", exact: true }).click();
  await expect(page.locator(".mat-mdc-select-panel")).toHaveCount(0);
  await expect(pending.getByRole("checkbox")).toBeChecked();
  await page.getByLabel("Quitar selección").click();
  await expect(page.locator(".selection-info")).toHaveCount(0);
  // Whole-day selection must include exactly the two non-consecutive dates.
  const groups = page.locator(".day-group");
  await groups.filter({ has: pending }).getByRole("checkbox").first().click();
  await expect(page.locator(".selection-info")).toContainText("1 seleccionado");
  await groups
    .filter({ hasNot: pending })
    .getByRole("checkbox")
    .first()
    .click();
  await expect(page.locator(".selection-info")).toContainText(
    "4 seleccionados",
  );
  const snapshotRequest = page.waitForRequest((r) =>
    r.url().endsWith("/report_snapshot"),
  );
  await page
    .getByRole("button", { name: "Informe de selección", exact: true })
    .click();
  const snapshotBody = (await snapshotRequest).postDataJSON();
  expect(snapshotBody.ids).toHaveLength(4);
  await expect(reportCanvas(page)).toBeVisible();
  await expect(page.locator(".report-summary")).toContainText(
    "4 de 4 movimientos seleccionados",
  );
  await page.getByRole("button", { name: "Cerrar ventana" }).click();
  await page.getByLabel("Quitar selección").click();
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page
    .locator(".filter-boxes")
    .getByRole("checkbox", { name: "Caja 1", exact: true })
    .check();
  await expect(page.locator(".drag-handle").first()).toBeDisabled();
  await page
    .getByRole("button", { name: "Limpiar filtros", exact: true })
    .click();
  await page.screenshot({
    path: testInfo.outputPath("libro-angular.png"),
    fullPage: true,
  });
  // Verify the native backup/restore path through the same UI.
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "Ajustes", exact: true }),
  });
  await settings
    .getByRole("button", { name: "Copias de seguridad", exact: true })
    .click();
  await settings
    .getByRole("button", { name: "Crear copia ahora", exact: true })
    .click();
  await expect(settings.locator(".success")).toContainText(
    "creada y comprobada",
  );
  await settings
    .getByRole("button", { name: "Comprobar esta copia", exact: true })
    .click();
  await expect(settings.locator(".restore-card")).toBeVisible();
  const inspectedPath = settings.getByLabel("Ruta de copia", { exact: true });
  const originalPath = await inspectedPath.inputValue();
  await inspectedPath.fill(originalPath + ".otra");
  await expect(settings.locator(".restore-card")).toHaveCount(0);
  await inspectedPath.fill(originalPath);
  await settings
    .getByRole("button", { name: "Comprobar copia", exact: true })
    .click();
  await expect(
    settings.getByRole("button", { name: "Restaurar copia", exact: true }),
  ).toBeEnabled();
  await settings
    .getByRole("button", { name: "Restaurar copia", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .filter({
      has: page.getByRole("heading", { name: "¿Restaurar esta copia?" }),
    })
    .getByRole("button", { name: "Restaurar copia", exact: true })
    .click();
  await expect(settings).not.toBeVisible();
  await expect(
    page.getByText("Copia restaurada.", { exact: true }),
  ).toBeVisible();
  await expect(pending).toHaveCount(1);
  expect(originalBalance).not.toBe("");
});

test("interfaz legible con escalado, diálogo adaptable y preferencias persistentes", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  for (const scale of [1, 1.25, 1.5, 2]) {
    await page.setViewportSize({
      width: Math.round(1440 / scale),
      height: Math.round(940 / scale),
    });
    await expect(
      page.getByRole("button", { name: "Entrada", exact: true }),
    ).toBeInViewport();
    await page.getByRole("button", { name: "Entrada", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Nueva entrada" });
    await expect(
      dialog.getByRole("button", { name: "Guardar", exact: true }),
    ).toBeInViewport();
    await expect(dialog.getByLabel("Fecha", { exact: true })).toBeFocused();
    await page.screenshot({
      path: testInfo.outputPath(`entrada-${scale}.png`),
    });
    await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
  }
  await page.getByRole("button", { name: "Opciones de visualización" }).click();
  await page.getByRole("menuitem", { name: /Densidad compacta/ }).click();
  await page.reload();
  await expect(page.locator(".app-shell")).toHaveClass(/compact/);
  await page.keyboard.press("Control+f");
  await expect(
    page.getByRole("textbox", { name: "Buscar movimientos" }),
  ).toBeFocused();
  await page.keyboard.press(entryShortcut);
  await expect(
    page.getByRole("dialog", { name: "Nueva entrada" }),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Actualizaciones", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Buscar actualizaciones", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "escritorio",
  );
  await page.getByRole("button", { name: "Cerrar ventana" }).click();
  await expect(
    page.getByRole("button", { name: "Entrada", exact: true }),
  ).toBeEnabled();
});

test("consulta automática, errores recuperables y cinco movimientos visibles", async ({
  page,
  request,
}, testInfo) => {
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
  for (let i = 1; i <= 10; i++) {
    const response = await request.post("http://127.0.0.1:1431/mutate", {
      data: {
        action: {
          type: "save_entry",
          entry: {
            id: "",
            date: today(),
            position: 0,
            kind: "other_income",
            concept: "Lectura de prueba " + i,
            cents: "100",
            category: "",
            notes: "",
            boxes: [],
            allocations: [],
            allocated: false,
            voided: false,
            version: 0,
            created_at: "",
            updated_at: "",
          },
          before_id: null,
          after_id: null,
        },
      },
    });
    expect(response.ok()).toBe(true);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  await expect(page.locator(".movement-row")).toHaveCount(14);
  const period = page.getByRole("combobox", { name: "Periodo", exact: true });
  const appliedPeriod = await period.innerText();
  await page.route(
    "**/bridge/get_book",
    (route) =>
      route.fulfill({
        status: 400,
        json: { error: "No se pudo cambiar el periodo" },
      }),
    { times: 1 },
  );
  await period.click();
  await page.getByRole("option", { name: "Hoy", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "No se pudo cambiar el periodo",
  );
  await expect(period).toHaveText(appliedPeriod);
  await expect(page.locator(".movement-row")).toHaveCount(14);
  await page.getByRole("button", { name: "Reintentar consulta" }).click();
  await expect(period).toHaveText("Hoy");
  await period.click();
  await page.getByRole("option", { name: "Este mes", exact: true }).click();
  await expect(page.locator(".movement-row")).toHaveCount(14);
  const fixtureResponse = await request.post("http://127.0.0.1:1431/get_book", {
    data: { query },
  });
  const { writeFile } = await import("node:fs/promises");
  await writeFile(
    testInfo.outputPath("comparison-book.json"),
    JSON.stringify(await fixtureResponse.json()),
  );
  await expect(page.locator(".ledger-table thead")).toHaveCount(1);
  // All current-month movements are expanded; the latest day is first.
  await page.locator(".ledger-scroll").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(100);
  const visible = await page.locator(".movement-row").evaluateAll(
    (rows) =>
      rows.filter((row) => {
        const r = row.getBoundingClientRect();
        const parent = row.closest(".ledger-scroll")!.getBoundingClientRect();
        return r.top >= parent.top && r.bottom <= parent.bottom;
      }).length,
  );
  expect(visible).toBeGreaterThanOrEqual(5);
  await page.locator(".ledger-scroll").evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.screenshot({ path: testInfo.outputPath("nexora-1.2-libro.png") });
  // Column correspondence requested by the owner: Debe is outgoing, Haber incoming.
  const expense = page.locator(".movement-row").filter({
    has: page.getByRole("button", {
      name: "Material de limpieza",
      exact: true,
    }),
  });
  await expect(expense.locator("td").nth(4)).toHaveText("−24,00 €");
  await expect(expense.locator("td").nth(5)).toHaveText("—");
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await search.fill("Lectura de prueba");
  await expect(page.locator(".movement-row")).toHaveCount(10);
  await page.route(
    "**/bridge/get_book",
    (route) =>
      route.fulfill({
        status: 400,
        json: { error: "Consulta fallida de prueba" },
      }),
    { times: 1 },
  );
  await search.fill("limpieza");
  await expect(page.getByRole("alert")).toContainText("Consulta fallida");
  await expect(page.locator(".movement-row")).toHaveCount(10);
  await expect(page.locator(".active-filters")).toContainText(
    "Lectura de prueba",
  );
  await page.getByRole("button", { name: "Reintentar consulta" }).click();
  await expect(page.locator(".movement-row")).toHaveCount(1);
  await expect(page.locator(".active-filters")).toContainText("limpieza");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.getByLabel("Importe mínimo", { exact: true }).fill("1,234");
  await expect(page.locator("mat-error")).toContainText("dos decimales");
  await expect(page.locator(".movement-row")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Limpiar filtros", exact: true })
    .click();
  await expect(search).toHaveValue("");
  await expect(page.locator(".movement-row")).toHaveCount(14);
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.getByRole("button", { name: "Mes anterior", exact: true }).click();
  await expect(page.locator(".movement-row")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Mes siguiente", exact: true })
    .click();
  await expect(page.locator(".movement-row")).toHaveCount(14);
  const firstRequest = page.waitForRequest(
    (r) =>
      r.url().endsWith("/get_book") &&
      r.postDataJSON().query.text === "Lectura",
  );
  await page.route("**/bridge/get_book", async (route) => {
    if (route.request().postDataJSON().query.text === "Lectura") {
      await new Promise((r) => setTimeout(r, 900));
    }
    await route.continue();
  });
  await search.fill("Lectura");
  await firstRequest;
  await search.fill("limpieza");
  await expect(page.locator(".movement-row")).toHaveCount(1);
  await page.waitForTimeout(1100);
  await expect(page.locator(".active-filters")).toContainText("limpieza");
  await expect(expense).toHaveCount(1);
});

test("formulario adaptable, selección revisable y ajustes sin cambios reales", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Nueva entrada" });
  await expect(editor.getByLabel("Fecha", { exact: true })).toBeFocused();
  await editor.getByRole("checkbox", { name: "Caja 3", exact: true }).check();
  await editor.getByLabel("Importe", { exact: true }).fill("12,50");
  await page.setViewportSize({ width: 960, height: 600 });
  await expect(
    editor.getByRole("button", { name: "Guardar", exact: true }),
  ).toBeInViewport();
  await expect(editor.getByLabel("Importe", { exact: true })).toHaveValue(
    "12,50",
  );
  await editor.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page
    .getByRole("dialog", { name: "¿Descartar los cambios?" })
    .getByRole("button", { name: "Descartar", exact: true })
    .click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator(".movement-row").first().getByRole("checkbox").check();
  await page.locator(".movement-row").nth(1).getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Revisar selección", exact: true })
    .click();
  const review = page.getByRole("dialog", {
    name: "Revisar selección",
    exact: true,
  });
  await expect(review.locator(".selection-row")).toHaveCount(2);
  await review.getByRole("checkbox").first().press("Space");
  await expect(review.locator(".selection-row")).toHaveCount(1);
  await review.getByRole("button", { name: "Volver al libro" }).click();
  await expect(page.locator(".selection-info")).toContainText("1 seleccionado");
  await page.getByLabel("Quitar selección").click();
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "Ajustes", exact: true }),
  });
  const business = settings.getByLabel("Nombre del negocio", { exact: true });
  const original = await business.inputValue();
  await business.fill(original + " x");
  await expect(settings.locator(".save-state")).toHaveText(
    "Cambios sin guardar",
  );
  await business.fill("  " + original + "  ");
  await settings
    .getByRole("button", { name: "Guardar negocio y apertura", exact: true })
    .click();
  await expect(settings.locator(".success")).toContainText("Ajustes guardados");
  await expect(business).toHaveValue(original);
  await expect(settings.locator(".save-state")).toHaveText("Todo guardado");
  await settings.getByRole("button", { name: "Cajas", exact: true }).click();
  const newBox = settings.getByLabel("Nueva caja", { exact: true });
  await newBox.fill("Caja pendiente de crear");
  await settings.getByRole("button", { name: /^Caja 1 Activa$/ }).click();
  const existingBox = settings.locator(".box-row").first();
  await existingBox.getByRole("textbox").fill("  Caja 1  ");
  await existingBox
    .getByRole("button", { name: "Guardar", exact: true })
    .click();
  await expect(settings.locator(".success")).toContainText("Caja guardada");
  await expect(existingBox.getByRole("textbox")).toHaveValue("Caja 1");
  await expect(newBox).toHaveValue("Caja pendiente de crear");
  await newBox.fill("");
  await expect(settings.locator(".save-state")).toHaveText("Todo guardado");
  await settings.getByRole("button", { name: "Cerrar ventana" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("la vista previa se actualiza automáticamente y bloquea documentos obsoletos", async ({
  page,
}) => {
  for (const command of ["get_book", "report_snapshot"]) {
    await page.route(`**/bridge/${command}`, (route) =>
      route.fulfill({ json: preview(route.request().postDataJSON().query) }),
    );
  }
  await page.route("**/bridge/report_preferences", (route) =>
    route.fulfill({ json: null }),
  );
  await page.route("**/bridge/mutate", (route) => route.fulfill({ json: "" }));
  await page.goto("/");
  await page
    .getByRole("button", { name: "Informes de la vista actual", exact: true })
    .click();
  await expect(reportCanvas(page)).toBeVisible({
    timeout: 60000,
  });
  await page
    .getByRole("combobox", { name: "Tipo de informe", exact: true })
    .click();
  await page
    .getByRole("option", { name: "Resumen diario", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Imprimir", exact: true }),
  ).toBeDisabled();
  await expect(
    page
      .getByRole("region", { name: "Vista previa del informe PDF" })
      .locator(".report-preview-text"),
  ).toContainText("Resumen diario", { timeout: 60000 });
  await expect(
    page.getByRole("button", { name: "Imprimir", exact: true }),
  ).toBeEnabled();
  await page.evaluate(() => {
    window.open = () => null;
  });
  await page.getByRole("button", { name: "Imprimir", exact: true }).click();
  await expect(page.locator(".report-error [role=alert]")).toContainText(
    "Permite abrir la vista PDF",
  );
  await page.evaluate(() => {
    window.open = () => window;
  });
  await page.getByRole("button", { name: "Imprimir", exact: true }).click();
  await expect(page.locator(".report-error [role=alert]")).toHaveCount(0);
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(page.locator(".report-context")).toContainText("Resumen diario");
  await page.getByRole("radio", { name: "Vista previa", exact: true }).click();
  await expect(page.locator(".report-context")).toBeInViewport();
  await expect(reportCanvas(page)).toBeVisible();
  const reportDialog = page.getByRole("dialog", { name: "Preparar informe" });
  await expect(
    reportDialog.getByRole("button", { name: "Guardar PDF" }),
  ).toBeInViewport();
  await page.getByRole("button", { name: "Cerrar ventana" }).click();
});

test("los iconos quedan centrados en su círculo de hover", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  await page.locator(".movement-row").first().hover();
  const verify = async () => {
    const offsets = await page
      .locator("button[mat-icon-button]")
      .evaluateAll((buttons) =>
        buttons
          .filter((b) => b.getBoundingClientRect().width > 0)
          .map((button) => {
            const icon = button.querySelector("nx-icon svg");
            const ripple = button.querySelector(
              ".mat-mdc-button-persistent-ripple",
            );
            if (!icon || !ripple) return null;
            const a = icon.getBoundingClientRect(),
              b = ripple.getBoundingClientRect();
            return {
              label: button.getAttribute("aria-label"),
              x: Math.abs(a.x + a.width / 2 - b.x - b.width / 2),
              y: Math.abs(a.y + a.height / 2 - b.y - b.height / 2),
            };
          })
          .filter(Boolean),
      );
    expect(offsets.length).toBeGreaterThan(3);
    for (const offset of offsets) {
      expect(offset!.x, offset!.label ?? "icono").toBeLessThan(1);
      expect(offset!.y, offset!.label ?? "icono").toBeLessThan(1);
    }
  };
  await verify();
  await page.getByRole("button", { name: "Ajustes", exact: true }).hover();
  await page.screenshot({
    path: testInfo.outputPath("iconos-hover-centrados.png"),
  });
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Nueva entrada" }),
  ).toBeVisible();
  await verify();
  await page.getByRole("button", { name: "Cerrar ventana" }).click();
});

test("las preferencias tardías no pisan opciones de informe ya elegidas", async ({
  page,
}) => {
  for (const command of ["get_book", "report_snapshot"]) {
    await page.route(`**/bridge/${command}`, (route) =>
      route.fulfill({ json: preview(route.request().postDataJSON().query) }),
    );
  }
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/bridge/report_preferences", async (route) => {
    await gate;
    await route.fulfill({
      json: {
        paper: "A3",
        landscape: true,
        corporate: false,
        notes: true,
        breakdown: true,
      },
    });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Informes de la vista actual", exact: true })
    .click();
  const report = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "Preparar informe", exact: true }),
  });
  await report
    .getByRole("combobox", { name: "Tipo de informe", exact: true })
    .click();
  await page
    .getByRole("option", { name: "Resumen diario", exact: true })
    .click();
  await report
    .getByRole("button", { name: "Presentación y detalle", exact: true })
    .click();
  await expect(
    report.getByRole("combobox", { name: "Papel", exact: true }),
  ).toHaveText("A4");
  release();
  await expect(reportCanvas(page)).toBeVisible();
  await expect(
    report.getByRole("combobox", { name: "Tipo de informe", exact: true }),
  ).toHaveText("Resumen diario");
  await expect(
    report.getByRole("combobox", { name: "Papel", exact: true }),
  ).toHaveText("A3");
});
