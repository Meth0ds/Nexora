import { test, expect, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import { dateLabel, monthRange } from "../../src/money";
const plainSecurity = {
  phase: "plain",
  protected: false,
  revision: 0,
  session: "plain-session",
  operation: null,
  step: null,
  cancellable: false,
  message: null,
  errorCode: null,
  notice: null,
  metadataAvailable: true,
};

test("estilos Material y paneles diferidos funcionan en producción con CSP y nonce", async ({
  page,
}) => {
  const violations: string[] = [];
  await page.exposeFunction("cspViolation", (value: string) =>
    violations.push(value),
  );
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) => {
      void (
        window as unknown as { cspViolation: (v: string) => Promise<void> }
      ).cspViolation(e.violatedDirective + ": " + e.blockedURI);
    }),
  );
  await page.goto("http://127.0.0.1:1422");
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Nueva entrada" });
  await expect(dialog).toBeVisible();
  const styles = await dialog
    .getByRole("button", { name: "Guardar", exact: true })
    .evaluate((e) => ({
      radius: getComputedStyle(e).borderRadius,
      height: parseFloat(getComputedStyle(e).height),
    }));
  expect(parseFloat(styles.radius)).toBeGreaterThanOrEqual(styles.height / 2);
  expect(styles.height).toBe(44);
  await expect(dialog.getByLabel("Importe", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await settings
    .getByRole("button", { name: "Aplicación", exact: true })
    .click();
  await expect(
    settings.getByRole("button", {
      name: "Buscar actualizaciones",
      exact: true,
    }),
  ).toBeVisible();
  expect(violations).toEqual([]);
});

test("los controles de los paneles caben en ventanas de 320 y 390 px", async ({
  page,
}) => {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: width === 320 ? 480 : 600 });
    await page.goto("http://127.0.0.1:1422");
    const entry = page.getByRole("button", { name: "Entrada", exact: true });
    await expect(entry).toBeInViewport();
    const filters = await page
      .getByRole("button", { name: "Filtros", exact: true })
      .boundingBox();
    const display = await page
      .getByRole("button", { name: "Opciones de visualización" })
      .boundingBox();
    expect(
      Math.abs(
        filters!.y + filters!.height / 2 - display!.y - display!.height / 2,
      ),
    ).toBeLessThan(3);
    await entry.press("Enter");
    const entryDialog = page.getByRole("dialog", { name: "Nueva entrada" });
    await expect(
      entryDialog.getByRole("button", { name: "Guardar", exact: true }),
    ).toBeInViewport();
    await entryDialog
      .getByRole("button", { name: "Cancelar", exact: true })
      .click();
    await expect(entry).toBeFocused();

    await page.getByRole("button", { name: "Ajustes", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
    const sections = settings.getByRole("navigation").getByRole("button");
    await expect(sections).toHaveCount(4);
    for (const item of await sections.all()) {
      await expect(item).toBeInViewport({ ratio: 0.98 });
    }
    await settings.getByRole("button", { name: "Cerrar ventana" }).click();

    await page.getByRole("button", { name: "Preparar informe" }).click();
    const report = page.getByRole("dialog", { name: "Preparar informe" });
    await expect(report.getByRole("alert")).toBeVisible();
    await expect(
      report.getByRole("heading", { name: "¿Qué quieres incluir?" }),
    ).toBeInViewport();
    await expect(
      report.getByRole("combobox", { name: "Contenido" }),
    ).toBeInViewport();
    const preview = report.getByRole("radio", {
      name: "Vista previa",
      exact: true,
    });
    await report
      .getByRole("radio", { name: "Opciones", exact: true })
      .press("ArrowRight");
    await expect(preview).toBeFocused();
    await expect(preview).toBeChecked();
    await expect(
      report.getByRole("button", { name: "Guardar PDF" }),
    ).toBeInViewport({ ratio: 0.98 });
    await report.getByRole("button", { name: "Cerrar ventana" }).click();

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }
});

test("Ajustes deja espacio entre los campos y sus etiquetas flotantes", async ({
  page,
  browserName,
}) => {
  for (const width of [1280, 760, 640, 390, 320]) {
    const forcedColors = browserName === "chromium" && width === 640;
    if (browserName === "chromium") {
      await page.emulateMedia({
        forcedColors: forcedColors ? "active" : "none",
      });
    }
    await page.setViewportSize({ width, height: 600 });
    await page.goto("http://127.0.0.1:1422");
    await page.getByRole("button", { name: "Ajustes", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
    if (forcedColors) {
      await expect(settings.locator("[aria-current=page]")).toHaveCSS(
        "outline-style",
        "solid",
      );
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);

    for (const section of ["Negocio y apertura", "Copias de seguridad"]) {
      await settings
        .getByRole("button", { name: section, exact: true })
        .click();
      const fields = settings.locator(".settings-form mat-form-field");
      await expect(fields).toHaveCount(
        section === "Negocio y apertura" ? 3 : 2,
      );
      const gaps = await fields.evaluateAll((elements) => {
        const boxes = elements.map((element) =>
          element.getBoundingClientRect(),
        );
        return boxes.slice(1).map((box, i) => box.top - boxes[i].bottom);
      });
      for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(11);
      if (section === "Copias de seguridad") {
        await expect(settings.getByLabel("Ruta de copia", { exact: true })).toBeVisible();
        await expect(settings.getByRole("button", { name: "Comprobar copia", exact: true })).toBeDisabled();
      }
      if (width < 600) await settings.getByRole("button", {name: "Volver a Ajustes"}).click();
    }
  }
});

test("la rueda alcanza los resultados con el resumen y los filtros abiertos", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 640 });
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await page.getByRole("button", { name: "Ver desglose", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No hay coincidencias" })).toBeVisible();
  await expect(page.getByText("Para reordenar", { exact: false })).toHaveCount(0);

  await page.mouse.move(380, 550);
  await page.mouse.wheel(0, 620);
  const changePeriod = page.getByRole("button", { name: "Cambiar periodo" });
  await expect(changePeriod).toBeInViewport({ ratio: 0.98, timeout: 3000 });
  await expect(page.getByRole("radio", { name: "Resumen diario" })).toBeInViewport();
  await changePeriod.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "Periodo", exact: true })).toBeFocused();
});

test("quitar filtros con el teclado mantiene el foco en el siguiente control", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:1422");
  const filters = page.getByRole("button", { name: "Filtros", exact: true });
  await filters.click();
  for (const name of ["Caja 1", "Caja 2", "Caja 3"]) {
    await page.getByRole("checkbox", { name, exact: true }).check();
  }
  const remove = (box: string) => page.getByRole("button", { name: `Quitar filtro ${box}`, exact: true });
  await expect(remove("Caja 3")).toBeVisible();
  await remove("Caja 2").press("Enter");
  await expect(remove("Caja 2")).toHaveCount(0);
  await expect(remove("Caja 3")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(remove("Caja 3")).toHaveCount(0);
  await expect(remove("Caja 1")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(filters).toBeFocused();
  await expect(remove("Caja 1")).toHaveCount(0);
});

test("Escape cierra el selector y permite decidir si se descarta el movimiento", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:1422");
  const trigger = page.getByRole("button", { name: "Salida", exact: true });
  await trigger.press("Enter");
  const entry = page.getByRole("dialog", { name: "Nueva salida" });
  const kind = entry.getByRole("combobox", { name: "Clase", exact: true });
  await kind.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(entry).toBeVisible();
  const amount = entry.getByLabel("Importe", { exact: true });
  await amount.fill("12,00");
  await entry.getByRole("button", { name: "Cerrar ventana", exact: true }).hover();
  await page.keyboard.press("Escape");
  const discard = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "¿Descartar los cambios?" }),
  });
  await discard.getByRole("button", { name: "Cancelar", exact: true }).press("Enter");
  await expect(amount).toHaveValue("12,00");
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "Descartar", exact: true }).press("Enter");
  await expect(entry).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("el worker genera PDF y Excel extensos con la política de producción", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  const violations: string[] = [];
  await page.exposeFunction("cspViolation", (value: string) =>
    violations.push(value),
  );
  let exportedBytes: number[] = [];
  await page.exposeFunction("captureExport", (bytes: number[]) => {
    exportedBytes = bytes;
  });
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
  const openingDate = book.query.from.slice(0, 7) + "-02";
  book.settings!.opening_date = openingDate;
  book.settings!.opening_cents = "10000";
  book.entries = Array.from({ length: 510 }, (_, i) => ({
    id: `pdf-${i}`,
    date: openingDate,
    position: i + 1,
    kind: "other_income",
    concept: `Movimiento de prueba ${i + 1}`,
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
    balance_cents: String(10000 + (i + 1) * 100),
    query_cents: "100",
    pending: false,
  }));
  book.totals.income_cents = book.totals.query_income_cents = "51000";
  book.totals.closing_cents = "61000";
  await page.addInitScript(
    ({ book, plainSecurity }) => {
      // Test-only IPC adapter: no commands reach the user's installed application.
      let snapshots = 0;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, unknown>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status") return plainSecurity;
            if (command === "get_book") return { ...book, query: args.query };
            if (command === "report_snapshot") {
              if (++snapshots === 2) throw Error("Lectura de informe fallida");
              return book;
            }
            if (command === "report_preferences") return null;
            if (command === "plugin:app|version") return "1.2.0";
            if (command === "update_configured") return false;
            if (command === "mutate") return "";
            if (command === "plugin:dialog|save") return "/tmp/Informe Ñ.xlsx";
            if (
              command === "write_export_binary" &&
              args instanceof Uint8Array
            ) {
              await (
                window as unknown as {
                  captureExport: (bytes: number[]) => Promise<void>;
                }
              ).captureExport(Array.from(args));
              return;
            }
            throw Error("Comando de prueba inesperado: " + command);
          },
        },
      });
      document.addEventListener("securitypolicyviolation", (event) => {
        void (
          window as unknown as {
            cspViolation: (value: string) => Promise<void>;
          }
        ).cspViolation(event.violatedDirective + ": " + event.blockedURI);
      });
    },
    { book, plainSecurity },
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:1422");
  const summary = page.getByRole("region", { name: "Resumen del periodo" });
  await expect(summary.getByText("Efectivo de apertura", { exact: true })).toBeVisible();
  await expect(summary.getByText(dateLabel(openingDate), { exact: true })).toBeVisible();
  await expect(summary.getByTestId("closing-balance")).toHaveText("610,00 €");
  await page
    .getByRole("button", { name: "Preparar informe", exact: true })
    .click();
  const viewer = page.getByRole("region", { name: "Vista previa del informe PDF" });
  const canvas = viewer.locator("canvas");
  const textLayer = viewer.locator(".report-preview-text");
  await expect(canvas).toBeVisible({
    timeout: 60000,
  });
  await expect(textLayer).toContainText("Movimiento de prueba 1");
  const openingNote = `El ${dateLabel(openingDate)} se incorporaron 100,00 € al abrir el libro.`;
  await expect(page.locator(".report-opening-note")).toHaveText(openingNote);
  await expect(textLayer).toContainText(openingNote);
  const firstPage = await textLayer.textContent();
  expect(await canvas.evaluate((el: HTMLCanvasElement) => {
    const pixels = el.getContext("2d")!.getImageData(0, 0, el.width, el.height).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] === 255 && pixels[i] < 200) return true;
    }
    return false;
  })).toBe(true);
  const next = viewer.getByRole("button", { name: "Página siguiente" });
  await next.press("Enter");
  const pageNumber = viewer.getByRole("spinbutton", { name: "Número de página" });
  await expect(pageNumber).toHaveValue("2");
  await expect(next).toBeFocused();
  await expect(canvas).toBeVisible();
  await expect(textLayer).not.toHaveText(firstPage!);
  const last = (await pageNumber.getAttribute("max"))!;
  await pageNumber.fill(last);
  await pageNumber.press("Enter");
  await expect(pageNumber).toHaveValue(last);
  await expect(textLayer).toContainText("Efectivo de apertura");
  await expect(textLayer).toContainText("610,00 €");
  const reader = viewer.getByRole("group", { name: "Contenido de la página" });
  const zoomIn = viewer.getByRole("button", { name: "Ampliar zoom" });
  const fittedWidth = (await canvas.boundingBox())!.width;
  await zoomIn.press("Enter");
  await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0)
    .toBeGreaterThan(fittedWidth);
  await expect(canvas).toBeVisible();
  await reader.evaluate((element) => {
    element.scrollTop = 200;
    element.scrollLeft = 60;
  });
  await expect.poll(() => reader.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  const beforeZoom = await reader.evaluate(({ scrollTop, scrollLeft }) => ({ scrollTop, scrollLeft }));
  expect(beforeZoom.scrollLeft).toBeGreaterThan(0);
  await zoomIn.press("Enter");
  await expect(canvas).toBeVisible();
  await expect.poll(() => reader.evaluate((element) => element.scrollTop), { timeout: 3000 })
    .toBeGreaterThan(beforeZoom.scrollTop);
  await expect.poll(() => reader.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(beforeZoom.scrollLeft);
  await expect(zoomIn).toBeFocused();
  const beforeTheme = await reader.evaluate(({ scrollTop, scrollLeft }) => ({ scrollTop, scrollLeft }));
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(viewer.locator(".report-preview-paper")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(pageNumber).toHaveValue(last);
  await expect(zoomIn).toBeFocused();
  expect(await reader.evaluate(({ scrollTop, scrollLeft }) => ({ scrollTop, scrollLeft }))).toEqual(beforeTheme);
  const wideCanvas = (await canvas.boundingBox())!.width;
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect.poll(async () => (await canvas.boundingBox())?.width ?? wideCanvas)
    .toBeLessThan(wideCanvas);
  await expect(canvas).toBeVisible();
  await expect(pageNumber).toHaveValue(last);
  await expect(reader).toBeInViewport();
  await expect.poll(() => reader.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  await pageNumber.fill("1");
  await pageNumber.press("Enter");
  await expect(pageNumber).toHaveValue("1");
  await expect(canvas).toBeVisible();
  await expect.poll(() => reader.evaluate(({ scrollTop, scrollLeft }) => ({ scrollTop, scrollLeft })))
    .toEqual({ scrollTop: 0, scrollLeft: 0 });
  await viewer.getByRole("button", { name: "Zoom 150 por ciento. Ajustar al ancho" }).press("Enter");
  await page.setViewportSize({ width: 390, height: 600 });
  await page.getByRole("radio", { name: "Vista previa" }).click();
  await expect(canvas).toBeVisible();
  await expect(page.locator(".report-opening-note")).toBeInViewport({ ratio: 0.98 });
  const width = (await canvas.boundingBox())!.width;
  await viewer.getByRole("button", { name: "Ampliar zoom" }).press("Enter");
  await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0).toBeGreaterThan(width);
  await reader.evaluate((element) => { element.scrollTop = 100; });
  await page.getByRole("radio", { name: "Opciones", exact: true }).click();
  await expect(canvas).not.toBeVisible();
  await page.getByRole("radio", { name: "Vista previa", exact: true }).click();
  await expect(canvas).toBeVisible();
  await expect(pageNumber).toHaveValue("1");
  await expect.poll(() => reader.evaluate((element) => element.scrollTop)).toBeGreaterThan(50);
  await viewer.getByRole("button", { name: "Zoom 125 por ciento. Ajustar al ancho" }).press("Enter");
  await expect.poll(async () => Math.round((await canvas.boundingBox())?.width ?? 0)).toBe(Math.round(width));
  await expect(page.getByRole("button", { name: "Guardar PDF", exact: true })).toBeInViewport({ ratio: 0.98 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    page.getByRole("button", { name: "Imprimir", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Exportar Excel", exact: true })
    .click();
  await expect.poll(() => exportedBytes.length).toBeGreaterThan(0);
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(exportedBytes));
  expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
    "Informe",
    "Movimientos",
    "Resumen",
  ]);
  expect(workbook.getWorksheet("Movimientos")?.rowCount).toBe(511);
  expect(workbook.getWorksheet("Informe")?.getCell("B5").value).toBe(100);
  expect(workbook.getWorksheet("Informe")?.getCell("D5").value).toBe(dateLabel(openingDate));
  await page.getByRole("button", { name: "Actualizar vista previa" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "No se ha preparado el informe",
  );
  await expect(page.getByRole("alert")).toContainText(
    "Lectura de informe fallida",
  );
  await expect(viewer).toHaveCount(0);
  await expect(page.locator(".report-opening-note")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Exportar CSV" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Guardar PDF" }),
  ).toBeDisabled();
  expect(violations).toEqual([]);
});

test.describe("arranque de Nexora en la ventana principal", () => {
  test("conserva la marca y el estado antes de cargar Angular", async ({
    browser,
  }) => {
    const page = await browser.newPage({
      javaScriptEnabled: false,
      viewport: { width: 720, height: 480 },
    });
    try {
      await page.goto("http://127.0.0.1:1422");
      await expect(page.getByRole("heading", { name: "Nexora" })).toBeVisible();
      await expect(page.getByRole("status")).toHaveText("Abriendo tu libro…");
      await expect(page.locator(".boot-track")).toBeVisible();
      await expect(page.locator(".boot-progress")).toHaveCSS("height", "4px");
    } finally {
      await page.close();
    }
  });

  for (const firstRun of [false, true]) {
    test(
      firstRun
        ? "da paso al asistente"
        : "permite recuperar y reintentar tras un error",
      async ({ page }) => {
        await page.setViewportSize({ width: 720, height: 480 });
        let finishRead!: () => void;
        const readPending = new Promise<void>((resolve) => {
          finishRead = resolve;
        });
        await page.exposeFunction("waitForInitialRead", () => readPending);
        let finishFailedRetry!: () => void;
        const retryPending = new Promise<void>(
          (resolve) => (finishFailedRetry = resolve),
        );
        await page.exposeFunction("waitForFailedRetry", () => retryPending);
        let recoveryAttempts = 0;
        await page.exposeFunction("recordRecovery", () => {
          recoveryAttempts++;
        });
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
        if (firstRun) book.settings = null;
        await page.addInitScript(
          ({ book, firstRun, plainSecurity }) => {
            const hooks = window as unknown as {
              waitForInitialRead: () => Promise<void>;
              waitForFailedRetry: () => Promise<void>;
              recordRecovery: () => Promise<void>;
            };
            let reads = 0;
            Object.assign(window, {
              isTauri: true,
              __TAURI_INTERNALS__: {
                transformCallback: () => 1,
                invoke: async (
                  command: string,
                  args: Record<string, unknown>,
                ) => {
                  if (command === "plugin:event|listen") return 1;
                  if (command === "license_status")
                    return { required: false, state: "disabled", canWrite: true };
                  if (command === "security_status") return plainSecurity;
                  if (command === "get_book") {
                    if (++reads === 1) {
                      await hooks.waitForInitialRead();
                      if (!firstRun)
                        throw new Error("Libro de prueba inaccesible");
                    }
                    if (!firstRun && reads === 2) {
                      await hooks.waitForFailedRetry();
                      throw new Error("Segundo intento fallido");
                    }
                    return { ...book, query: args.query };
                  }
                  if (command === "plugin:dialog|open") {
                    await hooks.recordRecovery();
                    return null;
                  }
                  if (command === "default_backup_dir") return "/tmp/Copias";
                  if (command === "plugin:app|version") return "1.0.0";
                  return null;
                },
              },
            });
          },
          {
            firstRun,
            book,
            plainSecurity,
          },
        );

        await page.goto("http://127.0.0.1:1422");
        const progress = page.getByRole("progressbar", {
          name: "Apertura del libro",
        });
        await expect(progress).toBeVisible();
        const initialTrack = await page.locator(".boot-progress").boundingBox();
        await expect(page.getByRole("status")).toHaveText("Abriendo tu libro…");
        await page.emulateMedia({ reducedMotion: "reduce" });
        await expect(progress).toBeHidden();
        await expect(page.locator(".boot-track-reduced")).toBeVisible();
        expect(await page.locator(".boot-progress").boundingBox()).toEqual(
          initialTrack,
        );
        finishRead();
        if (!firstRun) {
          await expect(page.getByRole("alert")).toContainText(
            "Libro de prueba inaccesible",
          );
          const retry = page.getByRole("button", { name: "Volver a intentar" });
          await page.getByRole("button", { name: "Recuperar libro" }).click();
          await expect.poll(() => recoveryAttempts).toBe(1);
          await retry.focus();
          await expect(retry).toBeFocused();
          await page.keyboard.press("Enter");
          await expect(page.locator(".boot-status")).toBeFocused();
          finishFailedRetry();
          await expect(page.getByRole("alert")).toContainText(
            "Segundo intento fallido",
          );
          await expect(retry).toBeFocused();
          await page.keyboard.press("Enter");
        }
        await expect(
          page.getByRole("heading", {
            name: firstRun ? "Empecemos por tu negocio" : "Libro de caja",
            exact: true,
          }),
        ).toBeVisible();
        await expect(page.locator(".boot-screen")).toHaveCount(0);
        if (!firstRun) {
          await expect(page.locator("#main-book")).toBeFocused();
          await page
            .getByRole("textbox", { name: "Buscar movimientos" })
            .fill("prueba");
          await expect(page.locator(".boot-screen")).toHaveCount(0);
        }
      },
    );
  }
});

test("Nueva entrada alinea los campos y conserva el foco y las acciones en tamaños de escritorio y móvil", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [1440, 760, 390, 320]) {
    await page.setViewportSize({ width, height: width >= 760 ? 820 : 620 });
    await page.goto("http://127.0.0.1:1422");
    await page
      .getByRole("button", { name: "Entrada", exact: true })
      .press("Enter");
    const panel = page.getByRole("dialog", { name: "Nueva entrada" });
    await expect(panel.getByRole("checkbox").first()).toBeFocused();
    const rect = async (selector: string) => {
      const field = panel.locator(selector).first();
      await expect(field).toBeVisible();
      return (await field.boundingBox())!;
    };
    const date = await rect(
      ".form-grid mat-form-field:first-child .mat-mdc-text-field-wrapper",
    );
    const kind = await rect(
      ".form-grid mat-form-field:last-child .mat-mdc-text-field-wrapper",
    );
    expect(Math.abs(date.height - kind.height)).toBeLessThanOrEqual(1);
    if (width >= 760) expect(Math.abs(date.y - kind.y)).toBeLessThanOrEqual(1);
    else expect(kind.y - date.y - date.height).toBeGreaterThanOrEqual(11);
    const amount = await rect(".amount-field .mat-mdc-text-field-wrapper");
    const concept = await rect(
      "mat-form-field:has([data-concept]) .mat-mdc-text-field-wrapper",
    );
    expect(concept.y - amount.y - amount.height).toBeGreaterThanOrEqual(16);
    await expect(panel.locator(".box-choices mat-checkbox").first()).toHaveCSS(
      "outline-style",
      "solid",
    );
    await expect(
      panel.getByRole("button", { name: "Guardar", exact: true }),
    ).toBeInViewport();
    expect(
      await panel
        .locator(".panel-scroll")
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await panel.screenshot({
      path: info.outputPath("nueva-entrada-" + width + ".png"),
    });
  }
});

test("los controles de recaudación conservan su altura y el pie queda visible", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, height] of [[1440, 630], [760, 500], [390, 540], [320, 480]]) {
    await page.setViewportSize({ width, height });
    await page.goto("http://127.0.0.1:1422");
    await page.getByRole("button", { name: "Entrada", exact: true }).press("Enter");
    const panel = page.getByRole("dialog", { name: "Nueva entrada" });
    await panel.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
    await panel.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
    const group = panel.getByRole("radiogroup", { name: "Distribución de la recaudación" });
    const dimensions = await group.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      return {
        height: bounds.height,
        labelsFit: [...node.querySelectorAll(".mat-button-toggle-label-content")].every((label) => {
          const content = label.getBoundingClientRect();
          return content.top >= bounds.top - 1 && content.bottom <= bounds.bottom + 1 &&
            content.left >= bounds.left - 1 && content.right <= bounds.right + 1;
        }),
      };
    });
    expect(dimensions.height).toBeGreaterThanOrEqual(44);
    expect(dimensions.labelsFit).toBe(true);
    await group.getByText("Sin desglose", { exact: true }).click();
    await expect(panel.getByLabel("Importe", { exact: true })).toBeVisible();
    await group.getByText("Por caja", { exact: true }).click();
    await expect(panel.getByLabel("Importe Caja 2")).toBeVisible();
    const extra = panel.getByRole("button", { name: "Categoría, notas y posición" });
    expect((await extra.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await extra.scrollIntoViewIfNeeded();
    await expect(extra).toBeInViewport({ ratio: 0.99 });
    await expect(panel.getByRole("button", { name: "Guardar", exact: true })).toBeInViewport({ ratio: 1 });
    await panel.screenshot({ path: info.outputPath(`recaudacion-${width}.png`) });
    await extra.press("Enter");
    await expect(panel.getByLabel("Observaciones")).toBeVisible();
    expect(await panel.locator(".panel-scroll").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});

type PdfTransfer = { command: string; valid: boolean };
const exportPassword = "Frase segura para Nexora 42";

async function installPdfFixture(page: Page, protectedBook: boolean) {
  const transfers: PdfTransfer[] = [];
  let printResult: "cancelled" | "sent" | "failed" = "cancelled";
  await page.exposeFunction("recordPdfTransfer", (transfer: PdfTransfer) => {
    transfers.push(transfer);
    return printResult;
  });
  const query = {
    ...monthRange(),
    text: "", boxes: [], kind: "", category: "", min_cents: "", max_cents: "",
    include_voided: false, show_empty: false,
  };
  await page.addInitScript(
    ({ book, security, password }) => {
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, unknown> | Uint8Array) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status") return security;
            if (command === "get_book") return { ...book, query: (args as Record<string, unknown>).query };
            if (command === "report_snapshot") return book;
            if (command === "report_preferences") return null;
            if (command === "update_configured") return false;
            if (command === "plugin:app|version") return "1.5.13";
            if (command === "plugin:dialog|save") return "/tmp/Nexora-Fixture.pdf";
            if (["print_pdf_binary", "write_export_binary", "write_encrypted_pdf"].includes(command)) {
              if (!(args instanceof Uint8Array)) throw Error("Faltan los datos PDF");
              const encrypted = command === "write_encrypted_pdf";
              const end = encrypted ? 1 + args[0] : 0;
              const decoder = new TextDecoder();
              const valid =
                (!encrypted || decoder.decode(args.subarray(1, end)) === password) &&
                decoder.decode(args.subarray(end, end + 5)) === "%PDF-";
              const status = await (window as unknown as {
                recordPdfTransfer: (value: PdfTransfer) => Promise<string>;
              }).recordPdfTransfer({ command, valid });
              if (command === "print_pdf_binary" && status === "failed")
                throw Error("La impresora de prueba no está disponible.");
              return status === "sent";
            }
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    {
      book: preview(query),
      security: {
        ...plainSecurity,
        protected: protectedBook,
        phase: protectedBook ? "unlocked" : "plain",
      },
      password: exportPassword,
    },
  );
  return {
    transfers,
    setPrintResult(result: typeof printResult) {
      printResult = result;
    },
  };
}

for (const protectedBook of [false, true]) {
  test(`guardar PDF con contraseña desde un libro ${protectedBook ? "cifrado" : "sin cifrar"}`, async ({
    page,
  }) => {
    const { transfers: writes } = await installPdfFixture(page, protectedBook);
    await page.setViewportSize({ width: 390, height: 640 });
    if (protectedBook)
      await page.route("**/pdf-preview/pdf.worker.min.mjs", (route) => route.abort());
    await page.goto("http://127.0.0.1:1422");
    await page.getByRole("button", { name: "Preparar informe", exact: true }).click();
    if (protectedBook) {
      await page.getByRole("radio", { name: "Vista previa", exact: true }).click();
      await expect(page.getByTitle("Vista previa del sistema")).toBeVisible();
    }
    await page.getByRole("button", { name: "Guardar PDF", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Guardar PDF", exact: true });

    if (protectedBook) {
      await expect(dialog.getByRole("button", { name: "Guardar con contraseña" })).toBeFocused();
      await dialog.getByRole("button", { name: "Guardar sin contraseña" }).click();
      await expect(page.getByRole("dialog", { name: "Guardar PDF sin contraseña" }))
        .toContainText("Cualquiera que obtenga este PDF");
      expect(writes).toEqual([]);
      await page.getByRole("button", { name: "Volver", exact: true }).click();
    } else {
      await expect(dialog.getByRole("button", { name: "Guardar sin contraseña" })).toBeFocused();
    }

    await dialog.getByRole("button", { name: "Guardar con contraseña" }).click();
    const entry = page.getByRole("dialog", { name: "Contraseña del PDF" });
    const password = entry.getByLabel("Contraseña del PDF", { exact: true });
    const repeat = entry.getByLabel("Repite la contraseña", { exact: true });
    await expect(password).toBeFocused();
    await password.fill("Contraseña de prueba número 42");
    await repeat.fill("Contraseña de prueba número 42");
    await entry.getByRole("button", { name: "Guardar con contraseña" }).click();
    await expect(entry.getByRole("alert")).toContainText("Usa letras sin tildes ni ñ");
    await password.fill(exportPassword);
    await repeat.fill("Otra frase distinta");
    await entry.getByRole("button", { name: "Guardar con contraseña" }).click();
    await expect(entry.getByRole("alert")).toHaveText("Las contraseñas no coinciden.");
    expect(writes).toEqual([]);
    await repeat.fill(exportPassword);
    await repeat.press("Enter");
    await expect.poll(() => writes).toEqual([{ command: "write_encrypted_pdf", valid: true }]);
    await expect(page.getByText("PDF guardado con contraseña.")).toBeVisible();

    await page.getByRole("button", { name: "Guardar PDF", exact: true }).click();
    await dialog.getByRole("button", { name: "Guardar sin contraseña" }).click();
    if (protectedBook) {
      expect(writes).toHaveLength(1);
      const confirmation = page.getByRole("dialog", { name: "Guardar PDF sin contraseña" });
      await confirmation.getByRole("button", {name: "Guardar sin contraseña"}).click();
    }
    await expect.poll(() => writes.map((write) => write.command))
      .toEqual(["write_encrypted_pdf", "write_export_binary"]);
  });
}

test("advierte antes de imprimir datos cifrados y ofrece guardar un PDF con contraseña", async ({ page }, info) => {
  const { transfers, setPrintResult } = await installPdfFixture(page, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Preparar informe", exact: true }).click();
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  const print = report.getByRole("button", { name: "Imprimir", exact: true });
  await expect(print).toBeEnabled();
  await print.press("Enter");
  const warning = page.getByRole("dialog", { name: "Imprimir informe", exact: true });
  await expect(warning).toContainText("Si imprimes a PDF, el archivo podrá abrirse sin contraseña.");
  await expect(warning.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await page.screenshot({ path: info.outputPath("impresion-cifrada-1440.png"), caret: "initial" });
  expect(transfers).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(warning).toHaveCount(0);
  await expect(print).toBeFocused();
  expect(transfers).toEqual([]);

  await page.setViewportSize({ width: 390, height: 600 });
  const more = report.getByRole("button", { name: "Más acciones del informe" });
  const openPrint = async () => {
    await more.press("Enter");
    await page.getByRole("menuitem", { name: "Imprimir", exact: true }).press("Enter");
    await expect(warning.getByRole("button", { name: "Abrir impresión" })).toBeInViewport({ ratio: 0.98 });
  };
  await openPrint();
  await warning.screenshot({ path: info.outputPath("impresion-cifrada-390.png"), caret: "initial" });
  await warning.getByRole("button", { name: "Abrir impresión" }).press("Enter");
  await expect.poll(() => transfers).toEqual([{ command: "print_pdf_binary", valid: true }]);
  await expect(more).toBeFocused();
  await expect(page.getByText("Trabajo de impresión enviado.")).toHaveCount(0);

  await openPrint();
  await warning.getByRole("button", { name: "Guardar con contraseña" }).press("Enter");
  const credentials = page.getByRole("dialog", { name: "Contraseña del PDF" });
  await expect(credentials.getByLabel("Contraseña del PDF", { exact: true })).toBeFocused();
  await credentials.getByRole("button", { name: "Volver" }).press("Enter");
  await expect(warning.getByRole("button", { name: "Guardar con contraseña" })).toBeFocused();
  await warning.getByRole("button", { name: "Guardar con contraseña" }).press("Enter");
  await credentials.getByLabel("Contraseña del PDF", { exact: true }).fill(exportPassword);
  const repeat = credentials.getByLabel("Repite la contraseña", { exact: true });
  await repeat.fill(exportPassword);
  await repeat.press("Enter");
  await expect(page.getByText("PDF guardado con contraseña.")).toBeVisible();
  expect(transfers).toEqual([
    { command: "print_pdf_binary", valid: true },
    { command: "write_encrypted_pdf", valid: true },
  ]);
  await expect(more).toBeFocused();

  setPrintResult("failed");
  await openPrint();
  await warning.getByRole("button", { name: "Abrir impresión" }).press("Enter");
  const error = report.getByRole("alert");
  await expect(error).toContainText("No se ha enviado el documento a la impresora");
  await expect(error).toContainText("La impresora de prueba no está disponible.");
  await expect(more).toBeFocused();

  setPrintResult("sent");
  await openPrint();
  await warning.getByRole("button", { name: "Abrir impresión" }).press("Enter");
  await expect(page.getByText("Trabajo de impresión enviado.")).toBeVisible();
  expect(transfers.at(-1)).toEqual({ command: "print_pdf_binary", valid: true });
  expect(transfers).toHaveLength(4);
  await expect(error).toHaveCount(0);
  await expect(more).toBeFocused();
});
