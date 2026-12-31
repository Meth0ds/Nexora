import { currentReport, reportMenu } from "./report-navigation";
import { test, expect, type Page, type Locator } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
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
  expect(styles.radius).toBe("10px");
  expect(styles.height).toBe(44);
  await expect(dialog.getByLabel("Importe", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await settings
    .getByRole("button", { name: "Actualizaciones", exact: true })
    .click();
  await expect(
    settings.getByRole("button", {
      name: "Buscar actualizaciones",
      exact: true,
    }),
  ).toBeVisible();
  expect(violations).toEqual([]);
});

for (const openSettings of [false, true]) {
  test(
    openSettings
      ? "el editor diferido respeta el diálogo abierto durante la carga"
      : "el editor diferido se abre una sola vez con clics repetidos",
    async ({ page }) => {
      let editorChunk = "";
      let finishLoading!: () => void;
      const loading = new Promise<void>((resolve) => {
        finishLoading = resolve;
      });
      await page.route(/\/chunk-[^/]+\.js$/, async (route) => {
        const response = await route.fetch();
        const body = await response.text();
        if (body.includes("entry-title") && body.includes("entry-form")) {
          editorChunk = route.request().url();
          await loading;
        }
        await route.fulfill({ response, body });
      });
      const editor = page.getByRole("dialog", { name: "Nueva entrada" });
      const settings = page.getByRole("dialog", {
        name: "Ajustes",
        exact: true,
      });
      try {
        await page.goto("http://127.0.0.1:1422");
        const entry = page.getByRole("button", {
          name: "Entrada",
          exact: true,
        });
        await entry.click();
        await expect.poll(() => editorChunk).not.toBe("");
        await entry.click();
        if (openSettings) {
          await page
            .getByRole("button", { name: "Ajustes", exact: true })
            .click();
          await expect(settings).toBeVisible();
        }
        await expect(editor).toHaveCount(0);
      } finally {
        finishLoading();
      }
      if (openSettings) {
        await expect
          .poll(() =>
            page.evaluate(
              (url) => performance.getEntriesByName(url).length,
              editorChunk,
            ),
          )
          .toBeGreaterThan(0);
        await expect(settings).toBeVisible();
        await settings.getByRole("button", { name: "Cerrar ventana" }).click();
        await expect(editor).toHaveCount(0);
        await page
          .getByRole("button", { name: "Entrada", exact: true })
          .click();
      }
      await expect(editor).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await editor
        .getByRole("button", { name: "Cancelar", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "Entrada", exact: true }),
      ).toBeFocused();
    },
  );
}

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
    await expect(sections).toHaveText([
      "Negocio y apertura",
      "Cajas",
      "Categorías y reglas",
      "Presupuestos",
      "Avisos",
      "Apariencia",
      "Espacio de trabajo",
      "Atajos de teclado",
      "Copias de seguridad",
      "Papelera",
      "Actualizaciones",
      "Restablecer",
    ]);
    for (const item of await sections.all()) {
      await item.scrollIntoViewIfNeeded();
      await expect(item).toBeInViewport({ ratio: 0.98 });
    }
    await settings.getByRole("button", { name: "Cerrar ventana" }).click();

    await page
      .getByRole("button", { name: "Informes de la vista actual" })
      .click();
    const report = page.getByRole("dialog", { name: "Preparar informe" });
    await expect(report.getByRole("alert")).toBeVisible();
    await expect(
      report.getByRole("heading", { name: "¿Qué quieres incluir?" }),
    ).toBeInViewport();
    await expect(
      report.getByRole("radio", { name: "Consulta completa" }),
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
      if (section === "Copias de seguridad") {
        await settings
          .getByRole("radio", { name: "Configurar", exact: true })
          .click();
        await expect(settings.locator("#backup-folder")).toBeVisible();
      }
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
        await settings
          .getByRole("radio", { name: "Restaurar", exact: true })
          .click();
        await expect(
          settings.getByLabel("Ruta de copia", { exact: true }),
        ).toBeVisible();
        await expect(
          settings.getByRole("button", {
            name: "Comprobar copia",
            exact: true,
          }),
        ).toBeDisabled();
      }
      if (width < 600)
        await settings
          .getByRole("button", { name: "Volver a Ajustes" })
          .click();
    }
  }
});

test("la rueda alcanza los resultados con el resumen y los filtros abiertos", async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 640 });
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await page.getByRole("button", { name: "Ver desglose", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "No hay coincidencias" }),
  ).toBeVisible();
  await expect(page.getByText("Para reordenar", { exact: false })).toHaveCount(
    0,
  );

  await page.mouse.move(380, 550);
  await page.mouse.wheel(0, 620);
  const changePeriod = page.getByRole("button", { name: "Cambiar periodo" });
  await expect(changePeriod).toBeInViewport({ ratio: 0.98, timeout: 3000 });
  await changePeriod.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("combobox", { name: "Periodo", exact: true }),
  ).toBeFocused();
});

test("quitar filtros con el teclado mantiene el foco en el siguiente control", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:1422");
  const filters = page.getByRole("button", { name: "Filtros", exact: true });
  await filters.click();
  for (const name of ["Caja 1", "Caja 2", "Caja 3"]) {
    await page.getByRole("checkbox", { name, exact: true }).check();
  }
  const remove = (box: string) =>
    page.getByRole("button", { name: `Quitar filtro ${box}`, exact: true });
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

test("Escape cierra el selector y permite decidir si se descarta el movimiento", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:1422");
  const trigger = page.getByRole("button", { name: "Salida", exact: true });
  await trigger.press("Enter");
  const entry = page.getByRole("dialog", { name: "Nueva salida" });
  const dateToggle = entry.getByRole("button", {
    name: "Abrir calendario: Fecha",
    exact: true,
  });
  await dateToggle.press("Enter");
  const datePicker = page.getByRole("dialog", { name: "Fecha", exact: true });
  await expect(datePicker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(datePicker).toHaveCount(0);
  await expect(dateToggle).toBeFocused();
  const kind = entry.getByRole("combobox", { name: "Clase", exact: true });
  await kind.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(entry).toBeVisible();
  const amount = entry.getByLabel("Importe", { exact: true });
  await amount.fill("12,00");
  await entry
    .getByRole("button", { name: "Cerrar ventana", exact: true })
    .hover();
  await page.keyboard.press("Escape");
  const discard = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "¿Descartar los cambios?" }),
  });
  await discard
    .getByRole("button", { name: "Cancelar", exact: true })
    .press("Enter");
  await expect(discard).toHaveCount(0);
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue("12,00");
  await page.keyboard.press("Escape");
  await discard
    .getByRole("button", { name: "Descartar", exact: true })
    .press("Enter");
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
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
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
            throw Error("Comando inesperado: " + command);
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
  await expect(
    summary.getByText("Efectivo de apertura", { exact: true }),
  ).toBeVisible();
  await expect(
    summary.getByText(dateLabel(openingDate), { exact: true }),
  ).toBeVisible();
  await expect(summary.getByTestId("closing-balance")).toHaveText("610,00 €");
  await currentReport(page);
  const viewer = page.getByRole("region", {
    name: "Vista previa del informe PDF",
  });
  const sheet = (number: string) =>
    viewer.getByRole("group", { name: new RegExp(`^Página ${number} de`) });
  let paper = sheet("1");
  let canvas = paper.locator("canvas");
  let textLayer = sheet("1").locator(".report-preview-text");
  await expect(canvas).toBeVisible({
    timeout: 60000,
  });
  await expect(textLayer).toContainText("Movimiento de prueba 1");
  const openingNote = `El ${dateLabel(openingDate)} se incorporaron 100,00 € al abrir el libro.`;
  await expect(page.locator(".report-opening-note")).toHaveText(openingNote);
  await expect(textLayer).toContainText(openingNote);
  expect(
    await canvas.evaluate((el: HTMLCanvasElement) => {
      const pixels = el
        .getContext("2d")!
        .getImageData(0, 0, el.width, el.height).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] === 255 && pixels[i] < 200) return true;
      }
      return false;
    }),
  ).toBe(true);
  const next = viewer.getByRole("button", { name: "Página siguiente" });
  await next.press("Enter");
  const pageNumber = viewer.getByRole("spinbutton", {
    name: "Número de página",
  });
  await expect(pageNumber).toHaveValue("2");
  await expect(next).toBeFocused();
  await expect(sheet("2").locator("canvas")).toBeInViewport();
  const last = (await pageNumber.getAttribute("max"))!;
  const reader = viewer.getByRole("group", {
    name: "Contenido del documento",
  });
  // The whole document is read by scrolling, and far pages free their drawing.
  await pageNumber.fill("1");
  await pageNumber.press("Enter");
  await reader.hover();
  const read = new Set<string>();
  await expect
    .poll(
      async () => {
        read.add(await pageNumber.inputValue());
        await page.mouse.wheel(0, 500);
        return pageNumber.inputValue();
      },
      { intervals: [60], timeout: 40000 },
    )
    .toBe(last);
  read.add(last);
  expect([...read]).toEqual(
    Array.from({ length: Number(last) }, (_, index) => String(index + 1)),
  );
  expect(Number(last)).toBeGreaterThan(5);
  await expect(sheet(last).locator("canvas")).toBeVisible();
  await expect(canvas).toHaveCount(0);
  await expect.poll(() => viewer.locator("canvas").count()).toBeLessThan(5);
  paper = sheet(last);
  canvas = paper.locator("canvas");
  textLayer = sheet(last).locator(".report-preview-text");
  await pageNumber.fill(last);
  await pageNumber.press("Enter");
  await expect(pageNumber).toHaveValue(last);
  await expect(textLayer).toContainText("Efectivo de apertura");
  await expect(textLayer).toContainText("610,00 €");
  const zoomIn = viewer.getByRole("button", { name: "Ampliar zoom" });
  // Narrow enough for an enlarged sheet to need sideways scrolling.
  await page.setViewportSize({ width: 1200, height: 900 });
  await expect(canvas).toBeVisible();
  const fittedWidth = (await paper.boundingBox())!.width;
  await zoomIn.press("Enter");
  await expect
    .poll(async () => (await paper.boundingBox())?.width ?? 0)
    .toBeGreaterThan(fittedWidth);
  await expect(canvas).toBeVisible();
  await reader.evaluate((element) => {
    const sheets = element.querySelectorAll<HTMLElement>("nx-report-page");
    element.scrollTop = sheets[sheets.length - 1].offsetTop + 60;
    element.scrollLeft = 60;
  });
  await expect
    .poll(() => reader.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(100);
  const beforeZoom = await reader.evaluate(({ scrollTop, scrollLeft }) => ({
    scrollTop,
    scrollLeft,
  }));
  expect(beforeZoom.scrollLeft).toBeGreaterThan(0);
  await zoomIn.press("Enter");
  await expect(canvas).toBeVisible();
  await expect
    .poll(() => reader.evaluate((element) => element.scrollTop), {
      timeout: 3000,
    })
    .toBeGreaterThan(beforeZoom.scrollTop);
  await expect
    .poll(() => reader.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(beforeZoom.scrollLeft);
  await expect(zoomIn).toBeFocused();
  const beforeTheme = await reader.evaluate(({ scrollTop, scrollLeft }) => ({
    scrollTop,
    scrollLeft,
  }));
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(sheet(last)).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(pageNumber).toHaveValue(last);
  await expect(zoomIn).toBeFocused();
  expect(
    await reader.evaluate(({ scrollTop, scrollLeft }) => ({
      scrollTop,
      scrollLeft,
    })),
  ).toEqual(beforeTheme);
  const wideCanvas = (await paper.boundingBox())!.width;
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect
    .poll(async () => (await paper.boundingBox())?.width ?? wideCanvas)
    .toBeLessThan(wideCanvas);
  await expect(canvas).toBeVisible();
  await expect(pageNumber).toHaveValue(last);
  await expect(reader).toBeInViewport();
  await expect
    .poll(() => reader.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(100);
  await pageNumber.fill("1");
  await pageNumber.press("Enter");
  await expect(pageNumber).toHaveValue("1");
  paper = sheet("1");
  canvas = paper.locator("canvas");
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      reader.evaluate(({ scrollTop, scrollLeft }) => ({
        scrollTop,
        scrollLeft,
      })),
    )
    .toEqual({ scrollTop: 0, scrollLeft: 0 });
  await viewer
    .getByRole("button", { name: "Zoom 150 por ciento. Ajustar al ancho" })
    .press("Enter");
  await page.setViewportSize({ width: 390, height: 600 });
  await page.getByRole("radio", { name: "Vista previa" }).click();
  await expect(canvas).toBeVisible();
  await expect(page.locator(".report-opening-note")).toBeInViewport({
    ratio: 0.98,
  });
  const width = (await paper.boundingBox())!.width;
  await viewer.getByRole("button", { name: "Ampliar zoom" }).press("Enter");
  await expect
    .poll(async () => (await paper.boundingBox())?.width ?? 0)
    .toBeGreaterThan(width);
  await reader.evaluate((element) => {
    element.scrollTop = 100;
  });
  await page.getByRole("radio", { name: "Opciones", exact: true }).click();
  await expect(canvas).not.toBeVisible();
  await page.getByRole("radio", { name: "Vista previa", exact: true }).click();
  await expect(canvas).toBeVisible();
  await expect(pageNumber).toHaveValue("1");
  await expect
    .poll(() => reader.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(50);
  await viewer
    .getByRole("button", { name: "Zoom 125 por ciento. Ajustar al ancho" })
    .press("Enter");
  await expect
    .poll(async () => Math.round((await paper.boundingBox())?.width ?? 0))
    .toBe(Math.round(width));
  await expect(
    page.getByRole("button", { name: "Guardar PDF", exact: true }),
  ).toBeInViewport({ ratio: 0.98 });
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
  await workbook.xlsx.load(Uint8Array.from(exportedBytes).buffer);
  expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
    "Informe",
    "Movimientos",
    "Resumen",
  ]);
  expect(workbook.getWorksheet("Movimientos")?.rowCount).toBe(511);
  expect(workbook.getWorksheet("Informe")?.getCell("B5").value).toBe(100);
  expect(workbook.getWorksheet("Informe")?.getCell("D5").value).toBe(
    dateLabel(openingDate),
  );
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
        const migrationPath =
          "/tmp/nexora-previa-migracion-7b584a1c-91f7-4504-9a7c-9453b643d7a0.sqlite";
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
          ({ book, firstRun, plainSecurity, migrationPath }) => {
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
                    return {
                      required: false,
                      state: "disabled",
                      canWrite: true,
                    };
                  if (command === "security_status") return plainSecurity;
                  if (command === "open_ledger") {
                    if (++reads === 1) {
                      await hooks.waitForInitialRead();
                      if (!firstRun)
                        throw new Error("Libro de prueba inaccesible");
                    }
                    if (!firstRun && reads === 2) {
                      await hooks.waitForFailedRetry();
                      throw new Error("Segundo intento fallido");
                    }
                    const view = `startup-fixture-${reads}`;
                    return {
                      view,
                      summary: { ...book, query: args.query, entries: [] },
                      movement_count: book.entries.length,
                      page: {
                        cursor: { view, page: 0 },
                        entries: book.entries,
                        start: 0,
                        has_previous: false,
                        has_next: false,
                      },
                    };
                  }
                  if (command === "plugin:dialog|open") {
                    await hooks.recordRecovery();
                    return null;
                  }
                  if (command === "recent_book_backups")
                    return [
                      {
                        path: "/tmp/copia-local.sqlite",
                        created_at: "2026-11-07T18:01:00Z",
                        encrypted: false,
                      },
                      {
                        path: migrationPath,
                        created_at: "2026-11-06T18:00:00Z",
                        encrypted: false,
                        before_migration: true,
                      },
                    ];
                  if (
                    command === "inspect_backup" &&
                    args.path === migrationPath
                  )
                    return {
                      path: migrationPath,
                      token: "verified-before-update",
                      business: "Negocio anterior a la actualización",
                      created_at: "2026-11-06T18:00:00Z",
                      opening_date: "2026-10-01",
                      entries: 24,
                      encrypted: false,
                    };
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
            migrationPath,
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
          await page
            .getByRole("button", { name: "Copias recientes", exact: true })
            .click();
          const copies = page.getByRole("dialog", {
            name: "Copias recientes del equipo",
          });
          const filter = copies.getByRole("button", {
            name: "Solo copias anteriores a actualizaciones",
          });
          await expect(
            copies.getByText("Copia anterior a la actualización", {
              exact: true,
            }),
          ).toBeVisible();
          await filter.press("Enter");
          await expect(filter).toHaveAttribute("aria-pressed", "true");
          await expect(
            copies.getByText("copia-local.sqlite", { exact: true }),
          ).toHaveCount(0);
          await copies
            .getByRole("button", {
              name: /^Comprobar copia anterior a la actualización/,
            })
            .press("Enter");
          const confirmation = page.getByRole("dialog", {
            name: "¿Recuperar el libro?",
          });
          await expect(confirmation).toContainText(
            "Negocio anterior a la actualización",
          );
          await confirmation.getByRole("button", { name: "Cancelar" }).click();
          await expect(confirmation).toHaveCount(0);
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
    await expect(panel.getByLabel("Fecha", { exact: true })).toBeFocused();
    const rect = async (selector: string) => {
      const field = panel.locator(selector).first();
      await expect(field).toBeVisible();
      return (await field.boundingBox())!;
    };
    const date = await rect(
      ".form-grid nx-date-field .mat-mdc-text-field-wrapper",
    );
    const kind = await rect(
      ".form-grid > mat-form-field .mat-mdc-text-field-wrapper",
    );
    expect(Math.abs(date.height - kind.height)).toBeLessThanOrEqual(1);
    if (width >= 760) expect(Math.abs(date.y - kind.y)).toBeLessThanOrEqual(1);
    else expect(kind.y - date.y - date.height).toBeGreaterThanOrEqual(11);
    const amount = await rect(".amount-field .mat-mdc-text-field-wrapper");
    const concept = await rect(
      "mat-form-field:has([data-concept]) .mat-mdc-text-field-wrapper",
    );
    expect(concept.y - amount.y - amount.height).toBeGreaterThanOrEqual(16);
    await page.keyboard.press("Tab");
    await expect(
      panel.getByRole("button", { name: "Abrir calendario: Fecha" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      panel.getByRole("combobox", { name: "Clase", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    const firstBox = panel.locator(".box-choices mat-checkbox").first();
    await expect(firstBox.getByRole("checkbox")).toBeFocused();
    await expect(firstBox).toHaveCSS("outline-style", "solid");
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

test("los controles de recaudación conservan su altura y el pie queda visible", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, height] of [
    [1440, 630],
    [760, 500],
    [390, 540],
    [320, 480],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("http://127.0.0.1:1422");
    await page
      .getByRole("button", { name: "Entrada", exact: true })
      .press("Enter");
    const panel = page.getByRole("dialog", { name: "Nueva entrada" });
    await panel.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
    await panel.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
    const group = panel.getByRole("radiogroup", {
      name: "Distribución de la recaudación",
    });
    const dimensions = await group.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      return {
        height: bounds.height,
        labelsFit: [
          ...node.querySelectorAll(".mat-button-toggle-label-content"),
        ].every((label) => {
          const content = label.getBoundingClientRect();
          return (
            content.top >= bounds.top - 1 &&
            content.bottom <= bounds.bottom + 1 &&
            content.left >= bounds.left - 1 &&
            content.right <= bounds.right + 1
          );
        }),
      };
    });
    expect(dimensions.height).toBeGreaterThanOrEqual(44);
    expect(dimensions.labelsFit).toBe(true);
    await group.getByText("Sin desglose", { exact: true }).click();
    await expect(panel.getByLabel("Importe", { exact: true })).toBeVisible();
    await group.getByText("Por caja", { exact: true }).click();
    await expect(panel.getByLabel("Importe Caja 2")).toBeVisible();
    const extra = panel.getByRole("button", {
      name: "Categoría, notas y posición",
    });
    expect((await extra.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await extra.scrollIntoViewIfNeeded();
    await expect(extra).toBeInViewport({ ratio: 0.99 });
    await expect(
      panel.getByRole("button", { name: "Guardar", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await panel.screenshot({
      path: info.outputPath(`recaudacion-${width}.png`),
    });
    await extra.press("Enter");
    await expect(panel.getByLabel("Observaciones")).toBeVisible();
    expect(
      await panel
        .locator(".panel-scroll")
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
});

type PdfTransfer = { command: string; valid: boolean };
async function openWorkflowFixture(page: Page, conflict?: "day" | "query") {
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
  await page.addInitScript(
    ({ book, security, conflict }) => {
      const saved = {
        id: "original",
        name: "Guardada",
        pinned: false,
        period: "fixed",
        revision: 1,
        query: book.query,
      };
      let queries: unknown[] =
        conflict === "query"
          ? [{ item: saved, resolved: saved.query, missing_boxes: [] }]
          : [];
      let dayChanged = false;
      let dayClosed = false;
      let queriesNeedRefresh = false;
      let savedOnce = false;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, any>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status") return security;
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "update_configured") return false;
            if (command === "plugin:app|version") return "1.6.2";
            if (command === "get_book") return { ...book, query: args.query };
            if (command === "recurrences") return [];
            if (command === "saved_queries") {
              if (queriesNeedRefresh) {
                queriesNeedRefresh = false;
                throw Error("No se pudo leer la lista de consultas.");
              }
              return queries;
            }
            if (command === "book_catalog")
              return {
                active: "current",
                books: [
                  { id: "current", alias: "Libro principal" },
                  { id: "other", alias: "Tienda" },
                ],
              };
            if (command === "history")
              return { items: [], next_before: null, current: null };
            if (command === "day_review")
              return {
                date: args.date,
                state: conflict === "day" && !dayClosed ? "open" : "closed",
                revision: 1,
                opening_cents: "45000",
                expected_cents: dayChanged ? "46000" : "45000",
                income_cents: dayChanged ? "1000" : "0",
                outgoing_cents: "0",
                adjustment_cents: "0",
                pending_count: 0,
                saved_cents: "45000",
                saved_counted_cents: "45000",
                closed_at: "2026-11-07T10:00:00Z",
                reason: "",
                book_revision: dayChanged ? "new" : "rev",
              };
            if (command === "mutate" && args.action.type === "close_day") {
              if (!dayChanged) {
                dayChanged = true;
                throw { code: "CONFLICT", message: "La jornada ha cambiado." };
              }
              const draft = args.action.draft;
              if (
                draft.book_revision !== "new" ||
                draft.count.expected_cents !== "46000" ||
                draft.count.counted_cents !== "42000" ||
                draft.count.adjustment_reason !== null
              )
                throw Error("El cierre no corresponde al recuento revisado.");
              dayClosed = true;
              return draft.count.date;
            }
            if (command === "mutate" && args.action.type === "save_query") {
              if (conflict === "query") {
                queriesNeedRefresh = true;
                queries = [
                  {
                    item: { ...saved, revision: 2, name: "Modificada" },
                    resolved: saved.query,
                    missing_boxes: [],
                  },
                ];
                throw {
                  code: "CONFLICT",
                  message: "La consulta guardada ha cambiado.",
                };
              }
              if (savedOnce) throw Error("Se repitió la escritura confirmada.");
              savedOnce = true;
              queriesNeedRefresh = true;
              const item = { ...args.action.item, revision: 1 };
              queries = [{ item, resolved: item.query, missing_boxes: [] }];
              return item.id;
            }
            if (command === "compare_periods")
              return [args.first, args.second].map(([from, to], index) => ({
                query: { ...book.query, ...args.filters, from, to },
                totals: {
                  ...book.totals,
                  query_income_cents: index ? "217000" : "185000",
                  query_outgoing_cents: index ? "89000" : "86400",
                  closing_cents: index ? "276600" : "148600",
                },
                movements: index ? 74 : 62,
                boxes: [
                  {
                    id: "drawer",
                    name: "Caja 1",
                    attributed_cents: "400",
                    pending_count: 0,
                  },
                ],
                categories: {
                  Compras: "-1200",
                  "": "150",
                  "Sin categoría": "230",
                },
              }));
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    { book: preview(query), security: plainSecurity, conflict },
  );
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("http://127.0.0.1:1422");
  const menu = page.getByRole("button", { name: "Herramientas", exact: true });
  const open = async (label: string) => {
    if (label === "Consultas guardadas") {
      await page.getByRole("button", { name: label, exact: true }).click();
    } else if (label === "Comparar periodos") {
      await (await reportMenu(page, label)).click();
    } else {
      await menu.click();
      await page.getByRole("menuitem", { name: label, exact: true }).click();
    }
    return page.getByRole("dialog", { name: label, exact: true });
  };
  return { menu, open };
}

test("el cierre conserva el recuento al actualizar y exige volver a elegir el ajuste", async ({
  page,
}) => {
  const { open } = await openWorkflowFixture(page, "day");
  const dialog = await open("Cierre de jornada");
  const counted = dialog.getByRole("textbox", { name: "Efectivo contado" });
  const reason = dialog.getByLabel("Motivo u observaciones (opcional)");
  const adjust = dialog.getByRole("checkbox", {
    name: "Registrar un ajuste por la diferencia",
  });
  const review = dialog.getByRole("button", {
    name: "Revisar cierre",
    exact: true,
  });
  const submit = dialog.getByRole("button", {
    name: "Confirmar cierre",
    exact: true,
  });
  await counted.fill("430");
  await expect(review).toBeEnabled();
  await reason.fill("Recuento manual");
  await adjust.check();
  await counted.fill("450");
  await expect(adjust).toHaveCount(0);
  await counted.fill("420");
  await expect.soft(adjust).not.toBeChecked();
  await adjust.check();
  await review.click();
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "La jornada ha cambiado",
  );
  await expect(review).toBeDisabled();
  await dialog.getByRole("button", { name: "Actualizar jornada" }).click();
  await expect(
    dialog.getByRole("status").filter({ hasText: "Faltan" }),
  ).toContainText("40,00 €");
  await expect(counted).toHaveValue("420");
  await expect(reason).toHaveValue("Recuento manual");
  await reason.clear();
  await expect(adjust).not.toBeChecked();
  await expect(review).toBeEnabled();
  await review.click();
  await submit.click();
  await expect(
    dialog.getByText("Cierre guardado", { exact: true }),
  ).toBeVisible();
});

test("la consulta guardada modificada conserva el borrador y bloquea la versión antigua", async ({
  page,
}) => {
  const { open } = await openWorkflowFixture(page, "query");
  const dialog = await open("Consultas guardadas");
  const edit = dialog.getByRole("button", { name: "Editar", exact: true });
  const name = dialog.getByLabel("Nombre de la consulta");
  const save = dialog.getByRole("button", { name: "Guardar consulta" });
  await edit.click();
  await expect(name).toHaveValue("Guardada");
  await name.fill("Mi borrador");
  await expect(name).toHaveValue("Mi borrador");
  await save.click();
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Actualizar datos" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "No se pudo leer la lista",
  );
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Actualizar datos" }).click();
  await expect(dialog.getByText("Modificada", { exact: true })).toBeVisible();
  await expect(name).toHaveValue("Mi borrador");
  await expect(save).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "Eliminar consulta" }),
  ).toBeDisabled();
  await edit.click();
  await expect(name).toHaveValue("Modificada");
  await expect(save).toBeEnabled();
});

test("comparar distingue las filas vacías de una categoría llamada Sin categoría", async ({
  page,
}) => {
  const { open } = await openWorkflowFixture(page);
  const dialog = await open("Comparar periodos");
  const empty = dialog.getByRole("button", {
    name: "Ver Neto sin categoría del periodo A",
  });
  const named = dialog.getByRole("button", {
    name: "Ver Neto por categoría · Sin categoría del periodo A",
  });
  await expect(empty).toHaveText("1,50 €");
  await expect(named).toHaveText("2,30 €");
  await named.click();
  const chip = page.getByRole("button", {
    name: "Quitar filtro Categoría «Sin categoría»",
    exact: true,
  });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toHaveCount(0);
  await open("Comparar periodos");
  await empty.click();
  await expect(
    page.getByRole("button", {
      name: "Quitar filtro Sin categoría",
      exact: true,
    }),
  ).toBeVisible();
});

test("los flujos de cierre, consultas y comparación conservan controles y foco", async ({
  page,
}, info) => {
  const { menu, open } = await openWorkflowFixture(page);
  const closure = await open("Cierre de jornada");
  await expect(closure.getByText("Cerrada", { exact: true })).toBeVisible();
  await closure
    .getByRole("button", { name: "Reabrir jornada", exact: true })
    .click();
  await expect(
    closure.getByRole("button", { name: "Confirmar reapertura" }),
  ).toBeDisabled();
  await closure.getByLabel("Motivo de reapertura").fill("Recuento comprobado");
  await expect(
    closure.getByRole("button", { name: "Confirmar reapertura" }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  const saved = await open("Consultas guardadas");
  await saved.getByLabel("Nombre de la consulta").fill("Lectura de fin de mes");
  await saved.getByRole("checkbox", { name: "Fijar consulta" }).check();
  await saved.getByRole("button", { name: "Guardar consulta" }).click();
  await expect(saved.getByRole("alert")).toContainText(
    "El cambio está guardado",
  );
  await expect(
    saved.getByRole("button", { name: "Guardar consulta" }),
  ).toBeDisabled();
  const retryQueries = saved.getByRole("button", {
    name: "Actualizar consultas",
  });
  await expect(retryQueries).toBeFocused();
  await retryQueries.press("Enter");
  await expect(
    saved.getByRole("listitem").filter({ hasText: "Lectura de fin de mes" }),
  ).toContainText("Fijada");
  await expect(saved.locator("#saved-query-list")).toBeFocused();
  await saved.getByRole("button", { name: "Aplicar" }).click();
  await expect(saved).toHaveCount(0);
  const desktopCompare = await open("Comparar periodos");
  await expect(
    desktopCompare.getByRole("columnheader", { name: "Variación" }),
  ).toBeVisible();
  await desktopCompare.screenshot({
    path: info.outputPath("comparacion-1920.png"),
  });
  await desktopCompare
    .getByRole("button", { name: "Cambiar periodos" })
    .press("Enter");
  await expect(desktopCompare.getByLabel("Desde A")).toBeFocused();
  await desktopCompare
    .getByRole("button", { name: "Comparar", exact: true })
    .press("Enter");
  await expect(desktopCompare.locator("#comparison-ranges")).toBeFocused();
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.setViewportSize({ width: 320, height: 480 });
  await expect(
    desktopCompare.getByRole("button", { name: "Cerrar" }),
  ).toBeInViewport({ ratio: 0.99 });
  const content = desktopCompare.locator("mat-dialog-content");
  expect(
    await content.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  expect(
    await desktopCompare
      .locator(".workflow-reveal")
      .evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("none");
  await desktopCompare.screenshot({
    path: info.outputPath("comparacion-320.png"),
  });
  await desktopCompare
    .getByRole("button", {
      name: "Ver Neto por categoría · Compras del periodo B",
    })
    .click();
  await expect(desktopCompare).toHaveCount(0);
  const boxCompare = await open("Comparar periodos");
  await boxCompare
    .getByRole("button", {
      name: "Ver Recaudación atribuida · Caja 1 del periodo B",
    })
    .click();
  await expect(boxCompare).toHaveCount(0);
  await expect(page.getByText(/Importe atribuido a /)).toBeVisible();
});

test("una regla sugiere la categoría y cancelar un posible duplicado conserva el borrador", async ({
  page,
}) => {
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
  book.category_settings = {
    revision: 1,
    items: [
      {
        name: "Electricidad",
        aliases: ["Luz"],
        color: "#006f68",
        archived: false,
        icon: "⚡",
        parent: "",
      },
    ],
    rules: [{ contains: "Endesa", category: "Electricidad" }],
    limit_cents: "50000",
  };
  await page.addInitScript(
    ({ book, security }) => {
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, any>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status") return security;
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "update_configured") return false;
            if (command === "plugin:app|version") return "1.6.1";
            if (command === "get_book") return { ...book, query: args.query };
            if (command === "recurrences") return [];
            if (command === "possible_duplicate")
              return args.candidate.cents === "50000";
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    { book, security: plainSecurity },
  );
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Nueva salida" });
  const concept = dialog.getByRole("combobox", {
    name: "Concepto",
    exact: true,
  });
  await concept.fill("Pago Endesa");
  await dialog
    .getByRole("button", { name: "Usar categoría «Electricidad»" })
    .click();
  const category = dialog.getByRole("combobox", {
    name: "Categoría",
    exact: true,
  });
  await expect(category).toHaveValue("Electricidad");
  await category.fill("Oficina");
  await concept.fill("Endesa oficina");
  await expect(category).toHaveValue("Oficina");
  await dialog.getByLabel("Importe", { exact: true }).fill("500");
  await dialog.getByRole("button", { name: "Guardar", exact: true }).click();
  const warning = page.getByRole("dialog", {
    name: "¿Guardar este movimiento?",
  });
  await expect(warning).toContainText("Ya hay un movimiento");
  await expect(warning).not.toContainText("supera el límite");
  await warning.getByRole("button", { name: "Cancelar" }).click();
  await expect(category).toHaveValue("Oficina");
  await expect(concept).toHaveValue("Endesa oficina");
});

test("la importación conserva las columnas y la revisión cuando falla una lectura", async ({
  page,
}) => {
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
  const commits: unknown[] = [];
  let releasePreview: (() => void) | undefined;
  let waitForPreview = false;
  await page.exposeFunction("recordImport", (request: unknown) =>
    commits.push(request),
  );
  await page.exposeFunction("pauseImportPreview", () => {
    if (waitForPreview)
      return new Promise<void>((resolve) => {
        releasePreview = resolve;
      });
  });
  await page.addInitScript(
    ({ book, security }) => {
      let historyReads = 0;
      let rejectDuplicates = true;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, any>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status") return security;
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "update_configured") return false;
            if (command === "plugin:app|version") return "1.6.1";
            if (command === "get_book") return { ...book, query: args.query };
            if (command === "recurrences") return [];
            if (command === "plugin:dialog|open") return "/tmp/movimientos.csv";
            if (command === "import_batches")
              return [
                {
                  id: "batch",
                  label: "Movimientos",
                  movements: 2,
                  created_at: "2026-01-01T10:00:00Z",
                  reversed_at:
                    ++historyReads > 1 ? "2026-01-02T10:00:00Z" : null,
                },
              ];
            if (command === "import_sheet") {
              if (args.source.separator === ";")
                throw new Error("No se pudo leer con ese separador.");
              return {
                sheets: [],
                headers: ["Fecha", "Concepto", "Importe"],
                rows: 1,
                separator: "\t",
                separator_ambiguous: false,
                sheet: null,
              };
            }
            if (command === "preview_import") {
              await (
                window as unknown as { pauseImportPreview(): Promise<void> }
              ).pauseImportPreview();
              if (args.approved.includes(3) && rejectDuplicates) {
                rejectDuplicates = false;
                throw new Error("No se pudieron comprobar los duplicados.");
              }
              const manual = args.mapping.date_format === "month_first";
              const included = args.approved.includes(3);
              return {
                source_digest: "file",
                fingerprint: included
                  ? "both"
                  : manual
                    ? "resolved"
                    : "ambiguous",
                valid: Number(manual) + Number(included),
                income_cents: included ? "1800" : manual ? "1500" : "0",
                outgoing_cents: "0",
                invalid: Number(!manual),
                duplicates: Number(manual),
                previously_imported: 0,
                detected_dates: "ambiguous",
                rows: [
                  {
                    row: 2,
                    concept: "Cuota",
                    date: manual ? "2026-11-12" : null,
                    cents: manual ? "1500" : null,
                    category_change: manual ? ["Luz", "Electricidad"] : null,
                    above_limit: manual,
                    included: manual,
                    problem: manual ? null : "La fecha es ambigua.",
                  },
                  ...(manual
                    ? [
                        {
                          row: 3,
                          concept: "Venta",
                          date: "2026-11-13",
                          cents: "300",
                          included,
                          duplicate: true,
                          problem: "Posible duplicado.",
                        },
                      ]
                    : []),
                ],
              };
            }
            if (command === "commit_import") {
              const capture = window as unknown as {
                recordImport(request: unknown): Promise<number>;
              };
              if ((await capture.recordImport(args.request)) === 1) {
                throw {
                  code: "CONFLICT",
                  message: "El archivo o el libro han cambiado.",
                };
              }
              return "id";
            }
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    { book: preview(query), security: plainSecurity },
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Importar movimientos" }).click();
  const wizard = page.getByRole("dialog", { name: "Importar movimientos" });
  const history = wizard.getByRole("button", {
    name: "Historial de importación",
  });
  await history.click();
  await wizard.getByRole("button", { name: "Revertir lote" }).click();
  const reverse = wizard.getByRole("button", { name: "Confirmar reversión" });
  await expect(reverse).toBeVisible();
  await history.click();
  await expect(wizard.getByText(/2 movimientos · Revertido/)).toBeVisible();
  await expect.soft(reverse).toHaveCount(0);
  await wizard
    .getByRole("button", { name: "Elegir archivo CSV o Excel" })
    .click();
  await expect(wizard.getByText("Detectado · Tabulador")).toBeVisible();
  const separator = wizard.getByRole("combobox", {
    name: "Separador de columnas",
  });
  await separator.click();
  await page.getByRole("option", { name: "Punto y coma" }).click();
  await expect(
    wizard.getByText("No se pudo leer con ese separador."),
  ).toBeVisible();
  await expect(separator).toContainText("Detectar");
  await wizard.getByRole("button", { name: "Revisar filas" }).click();
  await expect(
    wizard
      .getByRole("status")
      .filter({ hasText: "El orden de algunas fechas es ambiguo" }),
  ).toBeVisible();
  await expect(
    wizard.getByRole("button", { name: "Importar 0 movimientos" }),
  ).toBeDisabled();
  await wizard.getByRole("button", { name: "Volver a las columnas" }).click();
  const interpretMonthFirst = async () => {
    await wizard.getByRole("combobox", { name: "Formato de fecha" }).click();
    await page.getByRole("option", { name: "Mes/día/año" }).click();
    await wizard.getByRole("button", { name: "Revisar filas" }).click();
  };
  await interpretMonthFirst();
  await expect(wizard.getByText(/2026-11-12/)).toBeVisible();
  await expect(
    wizard.locator("dl").filter({ hasText: "Entradas incluidas" }),
  ).toContainText("15,00 €");
  const filter = wizard.getByRole("combobox", { name: "Filtrar vista previa" });
  await filter.click();
  await page.getByRole("option", { name: "Excluidas", exact: true }).click();
  await expect(page.locator(".cdk-overlay-pane [role=listbox]")).toHaveCount(0);
  await expect(wizard.getByText(/2026-11-12/)).toHaveCount(0);
  await expect(
    wizard.getByRole("button", { name: "Importar 1 movimiento" }),
  ).toBeDisabled();
  await filter.click();
  await page.getByRole("option", { name: "Superan el límite" }).click();
  await expect(wizard.getByText(/2026-11-12/)).toBeVisible();
  await filter.click();
  await page.getByRole("option", { name: "Todas las filas" }).click();
  const duplicates = wizard.getByRole("checkbox", {
    name: "Es otra venta · incluir fila 3",
  });
  await duplicates.click();
  await expect(
    wizard.getByText("No se pudieron comprobar los duplicados."),
  ).toBeVisible();
  await expect(duplicates).not.toBeChecked();
  await expect(duplicates).toBeFocused();
  await duplicates.click();
  await expect(duplicates).toBeChecked();
  await wizard.getByRole("button", { name: "Volver a las columnas" }).click();
  await wizard
    .getByRole("checkbox", { name: "El archivo expresa importes en céntimos" })
    .check();
  await wizard.getByRole("button", { name: "Revisar filas" }).click();
  await expect(duplicates).not.toBeChecked();
  const importButton = wizard.getByRole("button", {
    name: "Importar 1 movimiento",
  });
  await expect(
    wizard.getByText("Categoría · Luz → Electricidad"),
  ).toBeVisible();
  await expect(importButton).toBeDisabled();
  const approval = wizard.getByRole("checkbox", {
    name: "Confirmo los importes superiores al límite (1)",
  });
  await approval.check();
  await importButton.click();
  await expect(wizard.getByRole("alert")).toContainText(
    "El archivo o el libro han cambiado.",
  );
  await expect(importButton).toHaveCount(0);
  const recheck = wizard.getByRole("button", {
    name: "Volver a comprobar el archivo",
  });
  await expect(recheck).toBeFocused();
  await recheck.press("Enter");
  await expect(
    wizard.getByRole("button", { name: "Revisar filas" }),
  ).toBeFocused();
  await interpretMonthFirst();
  await expect(approval).not.toBeChecked();
  await approval.check();
  await importButton.click();
  await expect(wizard).toHaveCount(0);
  expect(commits).toHaveLength(2);
  expect(commits[1]).toMatchObject({
    source: { path: "/tmp/movimientos.csv" },
    mapping: { date_format: "month_first" },
    approved: [],
    fingerprint: "resolved",
  });
  expect(commits[1]).not.toHaveProperty("source.separator");
  expect(commits[0]).not.toMatchObject({
    operation: (commits[1] as { operation: string }).operation,
  });

  waitForPreview = true;
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Importar movimientos" }).click();
  await wizard
    .getByRole("button", { name: "Elegir archivo CSV o Excel" })
    .click();
  await wizard.getByRole("button", { name: "Revisar filas" }).click();
  await expect.poll(() => !!releasePreview).toBe(true);
  await wizard.getByRole("button", { name: "Cancelar preparación" }).click();
  await expect(wizard).toHaveCount(0);
  releasePreview!();
  await expect(
    page.getByRole("button", { name: "Más acciones del libro" }),
  ).toBeFocused();
  expect(commits).toHaveLength(2);
});

test("las recurrencias y los comprobantes recuperan una lectura fallida sin repetir la escritura", async ({
  page,
}) => {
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
  const book = preview(query);
  book.category_settings = {
    revision: 1,
    items: [
      {
        name: "Electricidad",
        aliases: ["Luz"],
        color: "#006f68",
        archived: false,
        icon: "⚡",
        parent: "",
      },
    ],
    rules: [],
    limit_cents: "1000",
  };
  const date = book.settings!.opening_date;
  const previousDay = new Date(`${date}T23:59:00`);
  previousDay.setDate(previousDay.getDate() - 1);
  await page.clock.setFixedTime(previousDay);
  book.days = [
    {
      date,
      opening_cents: "45000",
      closing_cents: "43500",
      income_cents: "0",
      outgoing_cents: "1500",
      adjustment_cents: "0",
      count: 1,
    },
  ];
  book.entries = [
    {
      id: "expense",
      date,
      position: 0,
      kind: "expense",
      concept: "Cuota de servicio",
      cents: "1500",
      category: "",
      notes: "",
      boxes: [],
      allocations: [],
      allocated: false,
      voided: false,
      version: 1,
      created_at: "",
      updated_at: "",
      query_cents: "1500",
      balance_cents: "43500",
      pending: false,
    },
  ];
  const operations: string[] = [];
  let dueReads = 0;
  const invoice = await PDFDocument.create();
  invoice.addPage().drawText("Factura de servicio");
  invoice.addPage().drawText("Detalle de la factura");
  const invoiceBytes = Array.from(await invoice.save());
  await page.exposeFunction("recordWorkflow", (operation: string) =>
    operations.push(operation),
  );
  await page.exposeFunction("recordDueRead", () => {
    dueReads++;
  });
  await page.addInitScript(
    ({ book, security, date, invoiceBytes }) => {
      let ruleRecorded = false,
        failRuleRead = false;
      let receiptAdded = false,
        failReceiptRead = false;
      // The thumbnail reads it first, then the viewer.
      let failedReads = 2;
      const calls = window as unknown as {
        recordWorkflow(operation: string): Promise<unknown>;
        recordDueRead(): Promise<void>;
      };
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, any>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status") return security;
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "update_configured") return false;
            if (command === "plugin:app|version") return "1.6.1";
            if (command === "get_book") return { ...book, query: args.query };
            if (command === "movement_templates")
              return [
                {
                  id: "template",
                  name: "Cuota de servicio",
                  category: "Luz",
                  kind: "expense",
                  concept: "Cuota de servicio",
                  version: 3,
                  fixed_cents: "1500",
                  boxes: [],
                  allocations: [],
                },
              ];
            if (command === "possible_duplicate") return true;
            if (command === "recurrences") {
              await calls.recordDueRead();
              if (failRuleRead) {
                failRuleRead = false;
                throw Error("No se pudo consultar la regla.");
              }
              return [
                {
                  id: "rule",
                  template_id: "template",
                  revision: ruleRecorded ? 2 : 1,
                  schedule: {
                    frequency: "monthly",
                    start: date,
                    end: date,
                    paused: false,
                  },
                  due: ruleRecorded ? null : date,
                },
              ];
            }
            if (command === "movement_attachments") {
              await calls.recordWorkflow("listar comprobantes");
              if (failReceiptRead) {
                failReceiptRead = false;
                throw Error("No se pudieron consultar los comprobantes.");
              }
              return [
                {
                  id: "invoice",
                  name: "factura.pdf",
                  mime: "application/pdf",
                  size: invoiceBytes.length,
                },
                ...(receiptAdded
                  ? [
                      {
                        id: "receipt",
                        name: "recibo.png",
                        mime: "image/png",
                        size: 68,
                      },
                    ]
                  : []),
              ];
            }
            if (command === "attachment_bytes") {
              await calls.recordWorkflow("leer " + args.id);
              if (args.id === "invoice")
                return Uint8Array.from(invoiceBytes).buffer;
              if (failedReads > 0) {
                failedReads--;
                throw Error("No se pudo leer el comprobante.");
              }
              return Uint8Array.from(
                atob(
                  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
                ),
                (ch) => ch.charCodeAt(0),
              ).buffer;
            }
            if (command === "plugin:dialog|open") return "/tmp/recibo.png";
            if (command === "plugin:dialog|save")
              return "/tmp/recibo-copia.png";
            if (command === "export_attachment") {
              await calls.recordWorkflow("guardar " + args.id);
              return null;
            }
            if (command === "mutate") {
              if (args.action.type === "save_recurrence") {
                if (args.action.revision !== 2 || !args.action.schedule.paused)
                  throw Error("Versión o borrador incorrecto");
                return "rule";
              }
              await calls.recordWorkflow(args.action.type);
              if (args.action.type === "handle_occurrence") {
                const reviewed = args.action.action;
                if (
                  reviewed.type !== "reviewed_record" ||
                  reviewed.category !== "Electricidad" ||
                  reviewed.template_version !== 3
                )
                  throw Error("Falta la categoría revisada");
                ruleRecorded = true;
                failRuleRead = true;
              }
              if (args.action.type === "add_attachment") {
                receiptAdded = true;
                failReceiptRead = true;
              }
              return "id";
            }
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    { book, security: plainSecurity, date, invoiceBytes },
  );
  await page.goto("http://127.0.0.1:1422");
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
  await expect.poll(() => dueReads).toBeGreaterThan(0);
  await page.evaluate(
    () =>
      new Promise<void>((rendered) => requestAnimationFrame(() => rendered())),
  );
  // What is due is counted next to Tareas pendientes.
  const pending = page
    .getByRole("button", { name: "Tareas pendientes" })
    .and(page.locator('[aria-description="1 aviso pendiente"]'));
  await expect(pending).toHaveCount(0);
  const readsBeforeMidnight = dueReads;
  await page.clock.setFixedTime(new Date(`${date}T00:01:00`));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(pending).toBeVisible();
  expect(dueReads).toBe(readsBeforeMidnight);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Movimientos recurrentes" }).click();
  const recurrent = page.getByRole("dialog", {
    name: "Movimientos recurrentes",
  });
  await recurrent
    .getByRole("button", { name: "Configurar", exact: true })
    .click();
  await recurrent.getByRole("checkbox", { name: "Pausar recurrencia" }).check();
  await recurrent.getByRole("button", { name: "Revisar", exact: true }).click();
  await expect(
    recurrent.getByText("Categoría · Luz → Electricidad"),
  ).toBeVisible();
  await recurrent
    .getByRole("button", { name: "Registrar movimiento", exact: true })
    .click();
  const recordWarning = page.getByRole("dialog", {
    name: "¿Registrar este vencimiento?",
  });
  await expect(recordWarning).toContainText("Ya hay un movimiento");
  await expect(recordWarning).toContainText("supera el límite");
  await recordWarning.getByRole("button", { name: "Cancelar" }).click();
  expect(operations).toEqual([]);
  await recurrent
    .getByRole("button", { name: "Registrar movimiento", exact: true })
    .click();
  await recordWarning
    .getByRole("button", { name: "Registrar de todos modos" })
    .click();
  await expect(recurrent.getByRole("alert")).toContainText(
    "El cambio está guardado",
  );
  await expect(
    recurrent.getByRole("button", { name: "Revisar", exact: true }),
  ).toBeDisabled();
  await recurrent
    .getByRole("button", { name: "Actualizar vencimientos" })
    .click();
  await expect(recurrent.getByText("Mensual · Terminada")).toBeVisible();
  await expect(
    recurrent.getByRole("checkbox", { name: "Pausar recurrencia" }),
  ).toBeChecked();
  await recurrent.getByRole("button", { name: "Guardar regla" }).click();
  await expect(
    recurrent.getByRole("button", { name: "Nueva recurrencia" }),
  ).toBeVisible();
  await recurrent.getByRole("button", { name: "Cerrar", exact: true }).click();

  await page
    .getByRole("button", { name: "Acciones Cuota de servicio" })
    .click();
  await page
    .getByRole("menuitem", { name: "Ver detalle", exact: true })
    .click();
  const detail = page
    .getByRole("complementary", { name: "Detalle del movimiento" })
    .or(page.getByRole("dialog", { name: "Detalle del movimiento" }));
  const addReceipt = detail.getByRole("button", {
    name: "Adjuntar PDF o imagen",
  });
  const pdfReceipt = detail.getByRole("button", {
    name: "Ver comprobante factura.pdf",
  });
  await expect(pdfReceipt).toBeVisible();
  await expect(pdfReceipt).toHaveAccessibleDescription(/^PDF · /);
  await expect(addReceipt).toBeVisible();
  // Thumbnails are read on their own, after the list.
  const writes = () => operations.filter((name) => !name.startsWith("leer "));
  expect(writes()).toEqual(["handle_occurrence", "listar comprobantes"]);
  await expect(pdfReceipt.locator("canvas")).toBeVisible();
  await expect(pdfReceipt.getByText("2 págs.")).toBeVisible();
  await addReceipt.click();
  await expect(detail.getByRole("alert")).toContainText(
    "El cambio está guardado",
  );
  await expect(addReceipt).toBeDisabled();
  await detail.getByRole("button", { name: "Actualizar comprobantes" }).click();
  await expect(detail.getByText("recibo.png", { exact: true })).toBeVisible();
  await expect.poll(() => operations.at(-1)).toBe("leer receipt");
  expect(writes()).toEqual([
    "handle_occurrence",
    "listar comprobantes",
    "add_attachment",
    "listar comprobantes",
    "listar comprobantes",
  ]);

  const imageReceipt = detail.getByRole("button", {
    name: "Ver comprobante recibo.png",
  });
  await imageReceipt.click();
  const imageViewer = page.getByRole("dialog", { name: "recibo.png" });
  await expect(imageViewer.getByRole("alert")).toContainText(
    "No se pudo abrir el comprobante",
  );
  await imageViewer
    .getByRole("button", { name: "Reintentar vista previa" })
    .click();
  const image = imageViewer.getByRole("img", { name: "recibo.png" });
  await expect(image).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(1);
  await imageViewer.getByRole("button", { name: "Tamaño original" }).click();
  await expect(
    imageViewer.getByRole("button", { name: "Ajustar a la ventana" }),
  ).toBeVisible();
  await imageViewer
    .getByRole("button", { name: "Guardar copia", exact: true })
    .click();
  const warning = page.getByRole("dialog", {
    name: "Guardar copia del comprobante",
  });
  await expect(warning).toContainText("fuera del libro");
  await warning.getByRole("button", { name: "Elegir destino" }).click();
  await expect.poll(() => operations.at(-1)).toBe("guardar receipt");
  await imageViewer
    .getByRole("button", { name: "Volver al movimiento" })
    .click();
  await expect(imageViewer).toHaveCount(0);
  await expect(imageReceipt).toBeFocused();

  await page.setViewportSize({ width: 360, height: 580 });
  // There is no longer room next to the list: the detail opens on top.
  await expect(detail).toHaveCount(0);
  await page
    .getByRole("button", { name: "Acciones Cuota de servicio" })
    .click();
  await page
    .getByRole("menuitem", { name: "Ver detalle", exact: true })
    .click();
  await pdfReceipt.click();
  const pdfViewer = page.getByRole("dialog", { name: "factura.pdf" });
  const pdf = pdfViewer.getByRole("region", {
    name: "Vista previa del comprobante PDF",
  });
  await expect(
    pdf.getByText("Factura de servicio", { exact: true }),
  ).toBeVisible();
  await expect(
    pdfViewer.getByRole("button", { name: "Guardar copia" }),
  ).toBeInViewport();
  await expect(
    pdf.getByText("Detalle de la factura", { exact: true }),
  ).toBeVisible();
  await pdf.getByRole("button", { name: "Página siguiente" }).click();
  await expect(
    pdf.getByRole("group", { name: "Página 2 de 2" }),
  ).toBeInViewport({ ratio: 0.5 });
  await expect(
    pdf.getByRole("spinbutton", { name: "Número de página" }),
  ).toHaveValue("2");
  const pageContent = pdf.getByRole("group", {
    name: "Contenido del documento",
  });
  await pageContent.hover();
  await pageContent.focus();
  await page.keyboard.press("Escape");
  await expect(pdfViewer).toHaveCount(0);
  await expect(pdfReceipt).toBeFocused();
});

const exportPassword = "Frase segura para Nexora 42";

async function installPdfFixture(
  page: Page,
  protectedBook: boolean,
  paged = false,
  onSelection?: (step: string) => void | Promise<void>,
) {
  const withSelection = !!onSelection;
  if (onSelection) await page.exposeFunction("selectionStep", onSelection);
  const transfers: PdfTransfer[] = [];
  const chunks: number[] = [];
  const released: string[] = [];
  let printResult: "cancelled" | "sent" | "failed" = "cancelled";
  await page.exposeFunction("recordPdfTransfer", (transfer: PdfTransfer) => {
    transfers.push(transfer);
    return printResult;
  });
  if (paged)
    await page.exposeFunction("recordReportChunk", (index: number) =>
      chunks.push(index),
    );
  if (paged)
    await page.exposeFunction("recordReportRelease", (id: string) =>
      released.push(id),
    );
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
  const book = preview(query);
  if (paged)
    book.entries.push({
      id: "bloque-0",
      date: query.from,
      position: 0,
      kind: "other_income",
      concept: "Movimiento de la prueba",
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
      balance_cents: "100",
      query_cents: "100",
      pending: false,
    });
  if (withSelection) {
    book.entries.push({
      ...book.entries[0],
      id: "bloque-1",
      position: 1,
      concept: "Segundo movimiento",
    });
    book.days.push({
      date: query.from,
      count: 2,
      opening_cents: "0",
      closing_cents: "200",
      income_cents: "200",
      outgoing_cents: "0",
      adjustment_cents: "0",
    });
  }
  await page.addInitScript(
    ({ book, security, password, paged, withSelection }) => {
      const marked = new Set<string>();
      const step = (action: string) =>
        (
          window as unknown as { selectionStep(action: string): Promise<void> }
        ).selectionStep(action);
      let version = 0;
      const id = "f1095731-9924-4c12-8dcb-c3e8b3cf3277";
      const summary = { ...book, entries: [] };
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (
            command: string,
            args: Record<string, unknown> | Uint8Array,
          ) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "security_status") return security;
            if (command === "get_book")
              return {
                ...book,
                query: (args as Record<string, unknown>).query,
              };
            if (paged && command === "open_ledger")
              return {
                view: id,
                summary,
                movement_count: withSelection ? 2 : 1001,
                page: {
                  cursor: { view: id, page: 0 },
                  start: 0,
                  entries: book.entries,
                  has_next: !withSelection,
                  has_previous: false,
                },
              };
            if (withSelection && command === "update_ledger_selection") {
              const { change } = args as {
                change: { type: string; id: string };
              };
              await step(change.type);
              if (change.type === "toggle") {
                if (!marked.delete(change.id)) marked.add(change.id);
              } else if (change.type === "day") {
                if (marked.size === book.entries.length) marked.clear();
                else for (const entry of book.entries) marked.add(entry.id);
              } else if (change.type === "clear") marked.clear();
              if (change.type !== "inspect") version++;
              return {
                version: "v" + version,
                total: marked.size,
                outside: 0,
                marked: [...marked],
                by_day: { [book.entries[0].date]: marked.size },
                totals: null,
              };
            }
            if (withSelection && command === "review_ledger_selection") {
              await step("review");
              if ((args as { version: string }).version !== "v" + version)
                throw Error("Selección desactualizada");
              return {
                entries: book.entries.filter((entry) => marked.has(entry.id)),
                outside: [],
                has_next: false,
              };
            }
            if (
              withSelection &&
              command === "prepare_report_pages" &&
              (args as { selection: string }).selection !== "v2"
            )
              throw Error("Selección desactualizada");
            if (paged && command === "update_ledger_selection")
              return {
                version: id,
                total: 0,
                outside: 0,
                marked: [],
                by_day: {},
                totals: null,
              };
            if (paged && command === "prepare_report_pages")
              return {
                id,
                summary,
                count: 2,
                chunks: 2,
                first_date: book.entries[0].date,
                last_date: book.entries.at(-1)?.date,
              };
            if (paged && command === "report_page") {
              const { chunk } = args as { chunk: number };
              await (
                window as unknown as {
                  recordReportChunk: (index: number) => Promise<void>;
                }
              ).recordReportChunk(chunk);
              return [
                {
                  ...book.entries[0],
                  id: `bloque-${chunk}`,
                  concept: chunk
                    ? "Movimiento del segundo bloque"
                    : "Movimiento del primer bloque",
                },
              ];
            }
            if (paged && command === "release_report_pages") {
              await (
                window as unknown as {
                  recordReportRelease: (id: string) => Promise<void>;
                }
              ).recordReportRelease((args as { id: string }).id);
              return null;
            }
            if (command === "report_snapshot") return book;
            if (command === "report_preferences") return null;
            if (command === "update_configured") return false;
            if (command === "plugin:app|version") return "1.5.13";
            if (command === "plugin:dialog|save")
              return "/tmp/Nexora-Fixture.pdf";
            if (
              [
                "print_pdf_binary",
                "write_export_binary",
                "write_encrypted_pdf",
              ].includes(command)
            ) {
              if (!(args instanceof Uint8Array))
                throw Error("Faltan los datos PDF");
              const encrypted = command === "write_encrypted_pdf";
              const end = encrypted ? 1 + args[0] : 0;
              const decoder = new TextDecoder();
              const valid =
                (!encrypted ||
                  decoder.decode(args.subarray(1, end)) === password) &&
                decoder.decode(args.subarray(end, end + 5)) === "%PDF-";
              const status = await (
                window as unknown as {
                  recordPdfTransfer: (value: PdfTransfer) => Promise<string>;
                }
              ).recordPdfTransfer({ command, valid });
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
      book,
      security: {
        ...plainSecurity,
        protected: protectedBook,
        phase: protectedBook ? "unlocked" : "plain",
      },
      password: exportPassword,
      paged,
      withSelection,
    },
  );
  return {
    transfers,
    chunks,
    released,
    setPrintResult(result: typeof printResult) {
      printResult = result;
    },
  };
}

test("la selección restaura la casilla de la fila y el estado parcial del día tras un rechazo", async ({
  page,
}) => {
  let first = true;
  await installPdfFixture(page, true, true, (step) => {
    if (step === "day") throw Error("Error de jornada");
    if (step === "toggle" && first) {
      first = false;
      throw Error("Error de movimiento");
    }
  });
  await page.goto("http://127.0.0.1:1422");
  const row = page.locator("#entry-bloque-0").getByRole("checkbox");
  const day = page.locator(".day-divider").getByRole("checkbox").first();
  await row.click();
  await expect(page.locator(".ledger-page-error")).toContainText(
    "Error de movimiento",
  );
  await expect(row).not.toBeChecked();
  await row.click();
  await expect(day).toHaveJSProperty("indeterminate", true);
  await day.click();
  await expect(page.locator(".ledger-page-error")).toContainText(
    "Error de jornada",
  );
  await expect(day).toHaveJSProperty("indeterminate", true);
  await expect(day).not.toBeChecked();
  await expect(row).toBeChecked();
});

for (const failure of ["toggle", "review"]) {
  test(`la revisión de selección se recupera sin repetir el cambio al fallar ${failure}`, async ({
    page,
  }) => {
    const steps: string[] = [];
    await installPdfFixture(page, true, true, (step) => {
      steps.push(step);
      if (steps.length === (failure === "toggle" ? 4 : 5) && step === failure)
        throw Error("Fallo de prueba");
    });
    await page.goto("http://127.0.0.1:1422");
    const review = page.getByRole("button", {
      name: "Revisar selección",
      exact: true,
    });
    await page.locator("#entry-bloque-0").getByRole("checkbox").check();
    await expect(review).toBeEnabled();
    await page.locator("#entry-bloque-1").getByRole("checkbox").check();
    await review.click();
    const dialog = page.getByRole("dialog", { name: "Revisar selección" });
    const rows = dialog.getByRole("checkbox");
    await expect(rows).toHaveCount(2);
    await rows.first().click();
    await expect(dialog).toContainText("Fallo de prueba");
    await expect(rows).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "Preparar informe" }),
    ).toBeDisabled();
    const retry = dialog.getByRole("button", { name: "Reintentar" });
    await expect(retry).toBeFocused();
    await retry.click();
    await expect(rows).toHaveCount(failure === "toggle" ? 2 : 1);
    await expect(rows.first()).toBeFocused();
    await expect(rows.first()).toBeChecked();
    await expect(
      dialog.getByRole("button", { name: "Preparar informe" }),
    ).toBeEnabled();
    expect(steps).toEqual([
      "toggle",
      "toggle",
      "review",
      "toggle",
      ...(failure === "review" ? ["review"] : []),
      "review",
    ]);
    if (failure === "review") {
      await expect(dialog).not.toContainText("Movimiento de la prueba");
      await rows.first().click();
      await expect(rows).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "Volver al libro" }),
      ).toBeFocused();
      expect(steps.at(-1)).toBe("toggle");
    }
  });
}

test("el informe y la revisión esperan la confirmación de la última selección", async ({
  page,
}) => {
  let confirm!: () => void;
  const pending = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  let toggles = 0;
  await installPdfFixture(page, true, true, (step) => {
    if (step === "toggle" && ++toggles === 2) return pending;
  });
  await page.goto("http://127.0.0.1:1422");
  const report = page.getByRole("button", {
    name: "Informe de selección",
    exact: true,
  });
  const review = page.getByRole("button", {
    name: "Revisar selección",
    exact: true,
  });
  await page.locator("#entry-bloque-0").getByRole("checkbox").check();
  await expect(report).toBeEnabled();
  await page.locator("#entry-bloque-1").getByRole("checkbox").check();
  try {
    await expect(report).toBeDisabled();
    await expect(review).toBeDisabled();
    await expect(
      page.getByRole("button", {
        name: "Informes de la vista actual",
        exact: true,
      }),
    ).toBeDisabled();
    await expect(await reportMenu(page)).toBeDisabled();
    await page.keyboard.press("Escape");
  } finally {
    confirm();
  }
  await expect(review).toBeEnabled();
  await report.click();
  const dialog = page.getByRole("dialog", { name: "Preparar informe" });
  await expect(
    dialog.getByRole("radio", { name: "Movimientos seleccionados (2)" }),
  ).toBeChecked();
  await expect(
    dialog.getByText("Movimiento del primer bloque", { exact: true }),
  ).toBeVisible();
});

test("el PDF por bloques presenta ambos tramos en un solo documento", async ({
  page,
}) => {
  const { chunks, released } = await installPdfFixture(page, true, true);
  await page.goto("http://127.0.0.1:1422");
  await currentReport(page);
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  await expect(
    report.getByText("Movimiento del primer bloque", { exact: true }),
  ).toBeVisible();
  const second = report.getByText("Movimiento del segundo bloque", {
    exact: true,
  });
  await expect(second).toBeVisible();
  await report.getByRole("button", { name: "Página siguiente" }).click();
  await expect(second).toBeInViewport();

  // Searching starts at the page being read and never closes the report.
  const shortcut = process.platform === "darwin" ? "Meta+f" : "Control+f";
  await page.keyboard.press(shortcut);
  const search = report.getByRole("textbox", {
    name: "Buscar en el documento",
  });
  await expect(search).toBeFocused();
  const marks = report.locator(".report-preview-marks i");
  const found = report.locator(".report-preview-found");
  await search.fill("MOVIMIENTO DEL");
  await expect(found).toContainText("2 de 2");
  await expect(marks).toHaveCount(2);
  const current = report.locator(".report-preview-marks i.current");
  await expect(current).toBeInViewport();
  const inkOf = (text: Locator) =>
    text.evaluate((element) => element.getBoundingClientRect().top);
  expect(Math.abs((await inkOf(current)) - (await inkOf(second)))).toBeLessThan(
    6,
  );
  await search.press("Enter");
  await expect(found).toContainText("1 de 2");
  await expect(
    report.getByText("Movimiento del primer bloque", { exact: true }),
  ).toBeInViewport();
  await expect(current).toBeInViewport();
  await search.press("Shift+Enter");
  await expect(found).toContainText("2 de 2");
  await search.fill("no existe");
  await expect(found).toHaveText("Sin resultados");
  await expect(marks).toHaveCount(0);
  await expect(
    report.getByRole("button", { name: "Resultado siguiente" }),
  ).toBeDisabled();
  await search.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(
    report.getByRole("button", { name: "Buscar en el documento" }),
  ).toBeFocused();
  expect(chunks).toEqual([0, 1]);
  expect(released).toEqual([]);
  await report.getByRole("button", { name: "Buscar en el documento" }).blur();
  // Escape dismisses the "Página siguiente" tooltip first while the pointer is over it.
  await report.getByRole("heading", { name: "Preparar informe" }).hover();
  await expect(page.locator("mat-tooltip-component")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(report).toHaveCount(0);
  await expect
    .poll(() => released)
    .toEqual(["f1095731-9924-4c12-8dcb-c3e8b3cf3277"]);
});

for (const protectedBook of [false, true]) {
  test(`guardar PDF con contraseña desde un libro ${protectedBook ? "cifrado" : "sin cifrar"}`, async ({
    page,
  }) => {
    const { transfers: writes } = await installPdfFixture(page, protectedBook);
    await page.setViewportSize({ width: 390, height: 640 });
    if (protectedBook)
      await page.route("**/pdf-preview/pdf.worker.min.mjs", (route) =>
        route.abort(),
      );
    await page.goto("http://127.0.0.1:1422");
    await currentReport(page);
    if (protectedBook) {
      await page
        .getByRole("radio", { name: "Vista previa", exact: true })
        .click();
      await expect(page.getByTitle("Vista previa del sistema")).toBeVisible();
    }
    await page
      .getByRole("button", { name: "Guardar PDF", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Guardar PDF",
      exact: true,
    });

    if (protectedBook) {
      await expect(
        dialog.getByRole("button", { name: "Guardar con contraseña" }),
      ).toBeFocused();
      await dialog
        .getByRole("button", { name: "Guardar sin contraseña" })
        .click();
      await expect(
        page.getByRole("dialog", { name: "Guardar PDF sin contraseña" }),
      ).toContainText("Cualquiera que obtenga este PDF");
      expect(writes).toEqual([]);
      await page.getByRole("button", { name: "Volver", exact: true }).click();
    } else {
      await expect(
        dialog.getByRole("button", { name: "Guardar sin contraseña" }),
      ).toBeFocused();
    }

    await dialog
      .getByRole("button", { name: "Guardar con contraseña" })
      .click();
    const entry = page.getByRole("dialog", { name: "Contraseña del PDF" });
    const password = entry.getByLabel("Contraseña del PDF", { exact: true });
    const repeat = entry.getByLabel("Repite la contraseña", { exact: true });
    await expect(password).toBeFocused();
    await password.fill("Contraseña de prueba número 42");
    await repeat.fill("Contraseña de prueba número 42");
    await entry.getByRole("button", { name: "Guardar con contraseña" }).click();
    await expect(entry.getByRole("alert")).toContainText(
      "Usa letras sin tildes ni ñ",
    );
    await password.fill(exportPassword);
    await repeat.fill("Otra frase distinta");
    await entry.getByRole("button", { name: "Guardar con contraseña" }).click();
    await expect(entry.getByRole("alert")).toHaveText(
      "Las contraseñas no coinciden.",
    );
    expect(writes).toEqual([]);
    await repeat.fill(exportPassword);
    await repeat.press("Enter");
    await expect
      .poll(() => writes)
      .toEqual([{ command: "write_encrypted_pdf", valid: true }]);
    await expect(page.getByText("PDF guardado con contraseña.")).toBeVisible();

    await page
      .getByRole("button", { name: "Guardar PDF", exact: true })
      .click();
    await dialog
      .getByRole("button", { name: "Guardar sin contraseña" })
      .click();
    if (protectedBook) {
      expect(writes).toHaveLength(1);
      const confirmation = page.getByRole("dialog", {
        name: "Guardar PDF sin contraseña",
      });
      await confirmation
        .getByRole("button", { name: "Guardar sin contraseña" })
        .click();
    }
    await expect
      .poll(() => writes.map((write) => write.command))
      .toEqual(["write_encrypted_pdf", "write_export_binary"]);
  });
}

test("advierte antes de imprimir datos cifrados y ofrece guardar un PDF con contraseña", async ({
  page,
}, info) => {
  const { transfers, setPrintResult } = await installPdfFixture(page, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:1422");
  await currentReport(page);
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  const print = report.getByRole("button", { name: "Imprimir", exact: true });
  await expect(print).toBeEnabled();
  await print.press("Enter");
  const warning = page.getByRole("dialog", {
    name: "Imprimir informe",
    exact: true,
  });
  await expect(warning).toContainText(
    "Si imprimes a PDF, el archivo podrá abrirse sin contraseña.",
  );
  await expect(warning.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await page.screenshot({
    path: info.outputPath("impresion-cifrada-1440.png"),
    caret: "initial",
  });
  expect(transfers).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(warning).toHaveCount(0);
  await expect(print).toBeFocused();
  expect(transfers).toEqual([]);

  await page.setViewportSize({ width: 390, height: 600 });
  const more = report.getByRole("button", { name: "Más acciones del informe" });
  const openPrint = async () => {
    await more.press("Enter");
    await page
      .getByRole("menuitem", { name: "Imprimir", exact: true })
      .press("Enter");
    await expect(
      warning.getByRole("button", { name: "Abrir impresión" }),
    ).toBeInViewport({ ratio: 0.98 });
  };
  await openPrint();
  await warning.screenshot({
    path: info.outputPath("impresion-cifrada-390.png"),
    caret: "initial",
  });
  await warning.getByRole("button", { name: "Abrir impresión" }).press("Enter");
  await expect
    .poll(() => transfers)
    .toEqual([{ command: "print_pdf_binary", valid: true }]);
  await expect(more).toBeFocused();
  await expect(page.getByText("Trabajo de impresión enviado.")).toHaveCount(0);

  await openPrint();
  await warning
    .getByRole("button", { name: "Guardar con contraseña" })
    .press("Enter");
  const credentials = page.getByRole("dialog", { name: "Contraseña del PDF" });
  await expect(
    credentials.getByLabel("Contraseña del PDF", { exact: true }),
  ).toBeFocused();
  await credentials.getByRole("button", { name: "Volver" }).press("Enter");
  await expect(
    warning.getByRole("button", { name: "Guardar con contraseña" }),
  ).toBeFocused();
  await warning
    .getByRole("button", { name: "Guardar con contraseña" })
    .press("Enter");
  await credentials
    .getByLabel("Contraseña del PDF", { exact: true })
    .fill(exportPassword);
  const repeat = credentials.getByLabel("Repite la contraseña", {
    exact: true,
  });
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
  await expect(error).toContainText(
    "No se ha enviado el documento a la impresora",
  );
  await expect(error).toContainText(
    "La impresora de prueba no está disponible.",
  );
  await expect(more).toBeFocused();

  setPrintResult("sent");
  await openPrint();
  await warning.getByRole("button", { name: "Abrir impresión" }).press("Enter");
  await expect(page.getByText("Trabajo de impresión enviado.")).toBeVisible();
  expect(transfers.at(-1)).toEqual({
    command: "print_pdf_binary",
    valid: true,
  });
  expect(transfers).toHaveLength(4);
  await expect(error).toHaveCount(0);
  await expect(more).toBeFocused();
});

test("Libros abre el selector y un fallo conserva el libro actual", async ({
  page,
}) => {
  const switches: unknown[] = [];
  await page.exposeFunction("recordBookSwitch", (action: unknown) =>
    switches.push(action),
  );
  await page.addInitScript(
    ({ book, security }) => {
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, unknown>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status")
              return {
                ...security,
                bookAlias: "Oficina central y almacén con nombre muy largo",
              };
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "update_configured") return false;
            if (command === "recurrences") return [];
            if (command === "get_book") {
              if (sessionStorage.getItem("book-unavailable")) {
                throw {
                  code: "INVALID_DATA",
                  message: "No se pudo leer el libro.",
                };
              }
              return { ...book, query: args.query };
            }
            if (command === "book_catalog")
              return {
                active: "active",
                books: [
                  { id: "active", alias: "Oficina central", issue: null },
                  {
                    id: "missing",
                    alias: "Tienda ausente",
                    issue: "No se encuentra la carpeta del libro.",
                  },
                  { id: "good", alias: "Tienda norte", issue: null },
                ],
              };
            if (command === "change_book") {
              await (
                window as unknown as {
                  recordBookSwitch(action: unknown): Promise<void>;
                }
              ).recordBookSwitch(args.action);
              throw {
                code: "SECURITY_IO",
                message: "No se pudo guardar la selección.",
              };
            }
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    {
      book: preview({} as ReturnType<typeof preview>["query"]),
      security: plainSecurity,
    },
  );
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("http://127.0.0.1:1422");
  const header = page.getByRole("button", {
    name: "Cambiar libro",
    exact: true,
  });
  await expect(header).toBeInViewport();
  await expect(header).toHaveText("Libros");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
  await header.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Libros de Nexora" });
  await expect(dialog.getByText("Libro activo")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Abrir Tienda ausente" }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Abrir Tienda norte" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "No se pudo guardar la selección",
  );
  expect(switches).toEqual([{ type: "open", id: "good" }]);
  await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
  await expect(header).toBeFocused();

  await page.evaluate(() => sessionStorage.setItem("book-unavailable", "yes"));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText(
    "No se ha podido abrir el libro",
  );
  await page
    .getByRole("button", { name: "Cambiar libro", exact: true })
    .click();
  await expect(dialog.getByText("No se pudo abrir este libro")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Abrir Tienda norte" }),
  ).toBeEnabled();
});

test("Libros cambia de sesión con progreso y conserva la ventana", async ({
  page,
}) => {
  let complete!: () => void;
  await page.exposeFunction(
    "finishCatalogSwitch",
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  );
  const book = preview({} as ReturnType<typeof preview>["query"]);
  await page.addInitScript(
    ({ book, security }) => {
      let second = false;
      Object.assign(window, {
        isTauri: true,
        nexoraLiveSwitchSentinel: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, unknown>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status")
              return {
                ...security,
                bookAlias: second ? "Tienda norte" : "Oficina central",
                session: second ? "segunda-sesion" : "primera-sesion",
                revision: second ? 1 : 0,
                lockRevision: second ? 1 : 0,
              };
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "update_configured") return false;
            if (command === "recurrences") return [];
            if (command === "get_book") return { ...book, query: args.query };
            if (command === "book_catalog")
              return {
                active: second ? "good" : "active",
                books: [
                  { id: "active", alias: "Oficina central", issue: null },
                  { id: "good", alias: "Tienda norte", issue: null },
                ],
              };
            if (command === "change_book") {
              await (
                window as unknown as { finishCatalogSwitch(): Promise<void> }
              ).finishCatalogSwitch();
              second = true;
              return;
            }
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    { book, security: plainSecurity },
  );
  await page.goto("http://127.0.0.1:1422");
  const button = page.getByRole("button", {
    name: "Cambiar libro",
    exact: true,
  });
  await expect(button).toHaveText("Libros");
  const navigations: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations.push(frame.url());
  });
  await button.press("Enter");
  await page.getByRole("button", { name: "Abrir Tienda norte" }).click();
  await expect(
    page.getByRole("progressbar", { name: "Cambio de libro", exact: true }),
  ).toBeVisible();
  expect(typeof complete).toBe("function");
  complete();
  await expect(page.locator(".app-header .business")).toHaveText(
    "Tienda norte",
  );
  await expect(
    page.getByRole("dialog", { name: "Libros de Nexora" }),
  ).toHaveCount(0);
  expect(navigations).toEqual([]);
});

test("crear desde Libros conserva el nombre y empieza en la configuración de cajas", async ({
  page,
}) => {
  const writes: unknown[] = [];
  await page.exposeFunction("recordNewBook", (action: unknown) =>
    writes.push(action),
  );
  const book = preview({} as ReturnType<typeof preview>["query"]);
  await page.addInitScript(
    ({ book, security }) => {
      let alias = "";
      let settings = book.settings;
      const record = (
        window as unknown as { recordNewBook(action: unknown): Promise<void> }
      ).recordNewBook;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, unknown>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status")
              return {
                ...security,
                bookAlias: alias || null,
                session: alias ? "libro-nuevo" : "libro-principal",
                revision: alias ? 1 : 0,
                lockRevision: alias ? 1 : 0,
              };
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "update_configured") return false;
            if (command === "recurrences") return [];
            if (command === "get_book")
              return { ...book, settings, query: args.query };
            if (command === "open_ledger")
              return {
                view: "setup",
                summary: { ...book, settings, query: args.query },
                movement_count: 0,
                page: {
                  cursor: { view: "setup", page: 0 },
                  start: 0,
                  entries: [],
                  has_previous: false,
                  has_next: false,
                },
              };
            if (command === "default_backup_dir") return "C:\\Copias";
            if (command === "book_catalog")
              return {
                active: "principal",
                books: [
                  { id: "principal", alias: "Libro principal", issue: null },
                ],
              };
            if (command === "change_book") {
              const action = args.action as { alias: string };
              await record(action);
              alias = action.alias.trim();
              settings = null;
              return;
            }
            if (command === "mutate") {
              const action = args.action as { settings: typeof settings };
              await record(action);
              settings = action.settings;
              return "settings";
            }
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    { book, security: plainSecurity },
  );
  await page.goto("http://127.0.0.1:1422");
  await page
    .getByRole("button", { name: "Cambiar libro", exact: true })
    .click();
  const catalog = page.getByRole("dialog", { name: "Libros de Nexora" });
  await expect(catalog.getByLabel("Nombre del libro")).toHaveCount(0);
  await catalog.getByRole("button", { name: "Crear libro" }).click();
  // Creating has its own step, with a way back that forgets what was typed.
  const step = page.getByRole("dialog", { name: "Crear un libro" });
  const alias = step.getByLabel("Nombre del libro");
  await expect(alias).toBeFocused();
  await expect(step.getByRole("button", { name: "Continuar" })).toBeDisabled();
  await alias.fill("Prueba");
  await step.getByRole("button", { name: "Atrás" }).click();
  await expect(
    catalog.getByRole("heading", { name: "Libros de Nexora" }),
  ).toBeFocused();
  await catalog.getByRole("button", { name: "Crear libro" }).click();
  await expect(alias).toHaveValue("");
  await alias.fill("Tienda del Mercado");
  await alias.press("Enter");
  await expect(page.getByLabel("Nombre del negocio o del libro")).toHaveValue(
    "Tienda del Mercado",
  );
  const next = page.getByRole("button", { name: "Continuar", exact: true });
  await page.getByLabel("Efectivo inicial (€)").fill("25");
  await next.click();
  await next.click();
  await expect(page.getByLabel("Carpeta de copias")).toHaveValue("C:\\Copias");
  await next.click();
  await page.getByRole("radio", { name: /Continuar sin cifrar/ }).click();
  await next.click();
  await page.getByRole("button", { name: "Crear libro", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
  expect(writes).toMatchObject([
    { type: "create", alias: "Tienda del Mercado" },
    {
      type: "initialize",
      settings: { business: "Tienda del Mercado", opening_cents: "2500" },
    },
  ]);
});

test("la recuperación del catálogo pide confirmación y conserva un listado revisable", async ({
  page,
}) => {
  const writes: unknown[] = [];
  await page.exposeFunction("recordCatalogRestore", (args: unknown) =>
    writes.push(args),
  );
  await page.addInitScript(() => {
    let listReads = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (command: string, args: Record<string, unknown>) => {
          if (command === "plugin:event|listen") return 1;
          if (command === "security_status")
            throw { code: "CATALOG_RECOVERY", message: "Revisa el catálogo." };
          if (command === "inspect_book_catalog") {
            const token = "catalog-" + ++listReads;
            return {
              reason: "damaged",
              token,
              using_snapshot: true,
              active: "a",
              books: [
                {
                  id: "a",
                  alias: "Principal",
                  issue: "No se encuentra el archivo del libro.",
                },
                { id: "b", alias: "Tienda", issue: null },
              ],
              candidates: [
                {
                  id: "8a65ce0a-5ba2-4ed1-b993-6ae727abac67",
                  issue: "Archivo incompleto.",
                },
              ],
            };
          }
          if (command === "restore_book_catalog") {
            await (
              window as unknown as {
                recordCatalogRestore(value: unknown): Promise<void>;
              }
            ).recordCatalogRestore(args);
            if (args.token === "catalog-1")
              throw {
                code: "CONFLICT",
                message: "El catálogo ha cambiado. Actualiza el listado.",
              };
            return;
          }
          throw Error("Comando inesperado: " + command);
        },
      },
    });
  });
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("http://127.0.0.1:1422");
  await expect(
    page.getByRole("heading", { name: "Recuperar acceso a tus libros" }),
  ).toBeVisible();
  await expect(page.getByText(/copia verificada/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Abrir Principal" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: /Recuperar carpeta/ }),
  ).toBeDisabled();
  const open = page.getByRole("button", { name: "Abrir Tienda" });
  const confirm = page.getByRole("dialog", { name: "Restaurar el catálogo" });
  await open.press("Enter");
  await confirm.getByRole("button", { name: "Cancelar" }).click();
  await expect(open).toBeFocused();
  expect(writes).toEqual([]);

  await open.press("Enter");
  await confirm.getByRole("button", { name: "Restaurar y abrir" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "El catálogo ha cambiado",
  );
  await page.getByRole("button", { name: "Actualizar listado" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await open.press("Enter");
  await confirm.getByRole("button", { name: "Restaurar y abrir" }).click();
  await expect(page.getByText("Abriendo el libro seleccionado…")).toBeVisible();
  expect(writes).toEqual([
    { id: "b", token: "catalog-1" },
    { id: "b", token: "catalog-2" },
  ]);
});

test("comparar permite probar otros intervalos y recuperar las fechas y la vista anterior", async ({
  page,
}, info) => {
  const { open } = await openWorkflowFixture(page);
  const dialog = await open("Comparar periodos");
  const ranges = dialog.locator("#comparison-ranges");
  await expect(ranges).toBeVisible();
  const dates = await ranges.innerText();
  const bounds = await dialog.boundingBox();
  await dialog.screenshot({
    path: info.outputPath("comparar.png"),
    animations: "disabled",
  });
  await dialog.getByRole("button", { name: "Cambiar periodos" }).click();
  await dialog.getByRole("button", { name: "Ayer y hoy" }).click();
  await expect(
    dialog.getByRole("button", { name: "Exportar", exact: true }),
  ).toHaveCount(0);
  await expect(dialog.getByRole("table")).toHaveCount(0);
  await dialog.screenshot({
    path: info.outputPath("periodos.png"),
    animations: "disabled",
  });
  expect(await dialog.boundingBox()).toEqual(bounds);
  await dialog.getByRole("button", { name: "Cancelar cambios" }).click();
  await expect(ranges).toBeFocused();
  expect(await ranges.innerText()).toBe(dates);
  await dialog.getByRole("button", { name: "Exportar", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await dialog.getByRole("radio", { name: "Corregida" }).click();
  await expect(dialog.getByText(/Vista corregida/)).toBeVisible();
  await expect(
    dialog.getByRole("button", {
      name: "Ver Entradas de la consulta del periodo A",
    }),
  ).toHaveCount(0);
});

test("los iconos hacen su gesto completo y respetan el movimiento reducido", async ({
  page,
}) => {
  await installPdfFixture(page, false);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("http://127.0.0.1:1422");
  const button = page.getByRole("button", {
    name: "Informes de la vista actual",
    exact: true,
  });
  const icon = button.locator("nx-icon").first();
  await expect(icon).toBeVisible();
  await expect(icon).not.toHaveAttribute("data-play");
  await button.hover();
  await expect(icon).toHaveAttribute("data-play", "");
  expect(
    await icon.evaluate(
      (element) => element.getAnimations({ subtree: true }).length,
    ),
  ).toBeGreaterThan(0);
  // It finishes on its own, although the pointer leaves.
  await page.mouse.move(0, 0);
  await expect(icon).not.toHaveAttribute("data-play");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await button.hover();
  await expect(icon).not.toHaveAttribute("data-play");
});

async function installRemovalFixture(page: Page) {
  const calls: { command: string; args: unknown }[] = [];
  await page.exposeFunction(
    "recordRemoval",
    (command: string, args: unknown) => void calls.push({ command, args }),
  );
  const book = preview({} as ReturnType<typeof preview>["query"]);
  await page.addInitScript(
    ({ book, security }) => {
      const summary = (id: string, alias: string, locked = false) => ({
        id,
        alias,
        deleted_at: null as string | null,
        modified_at: "2026-12-28T18:20:00Z",
        bytes: 3_240_000,
        protected: locked,
      });
      let books = [
        summary("active", "Cafetería La Plaza"),
        summary("shop", "Tienda del Mercado"),
        summary("safe", "Oficina central y almacén de la calle Mayor", true),
      ];
      let gone: typeof books = [];
      const record = (
        window as unknown as {
          recordRemoval(command: string, args: unknown): Promise<void>;
        }
      ).recordRemoval;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, unknown>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status")
              return { ...security, bookAlias: "Cafetería La Plaza" };
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "update_configured") return false;
            if (command === "recurrences") return [];
            if (command === "get_book") return { ...book, query: args.query };
            if (command === "book_catalog")
              return {
                active: "active",
                deleted: gone.length,
                books: books.map(({ id, alias }) => ({
                  id,
                  alias,
                  issue: null,
                })),
              };
            if (command === "book_summary")
              return books.find((item) => item.id === args.id);
            if (command === "deleted_books") return gone;
            if (command === "plugin:dialog|open")
              return "/Copias/tienda.nexora";
            if (command === "inspect_backup") {
              if (args.credential !== "la clave correcta")
                throw {
                  code: "BAD_CREDENTIAL",
                  message: "Escribe la contraseña de la copia.",
                };
              return {
                path: args.path,
                token: "copia",
                business: "Tienda del puerto",
                entries: 1,
              };
            }
            if (command === "discard_backup_preview") {
              await record(command, args);
              return;
            }
            if (command === "change_book") {
              await record(command, args);
              throw { code: "IO", message: "No queda espacio en el disco." };
            }
            if (/^(delete_book|(restore|purge)_deleted_book)$/.test(command))
              await record(command, args);
            if (command === "delete_book") {
              const item = books.find((item) => item.id === args.id)!;
              books = books.filter((other) => other !== item);
              gone = [{ ...item, deleted_at: "2026-12-30T10:00:00Z" }, ...gone];
              return;
            }
            if (command === "restore_deleted_book") {
              const item = gone.find((item) => item.id === args.id)!;
              gone = gone.filter((other) => other !== item);
              books = [...books, item];
              return item.alias;
            }
            if (command === "purge_deleted_book") {
              const item = gone.find((item) => item.id === args.id)!;
              if (item.protected && args.credential !== "la clave correcta")
                throw {
                  code: "BAD_CREDENTIAL",
                  message:
                    "La contraseña o clave de emergencia no es correcta.",
                };
              gone = gone.filter((other) => other !== item);
              return;
            }
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    { book, security: plainSecurity },
  );
  await page.goto("http://127.0.0.1:1422");
  await page
    .getByRole("button", { name: "Cambiar libro", exact: true })
    .click();
  return { calls, dialog: page.locator("mat-dialog-container") };
}

test("un libro eliminado se puede deshacer y recuperar desde la misma ventana", async ({
  page,
}) => {
  const { calls, dialog } = await installRemovalFixture(page);
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  await expect(button("Eliminar Cafetería La Plaza")).toBeDisabled();
  await expect(dialog.getByText(/Libros eliminados/)).toHaveCount(0);

  await button("Eliminar Tienda del Mercado").click();
  await expect(
    dialog.getByRole("heading", { name: "Eliminar libro" }),
  ).toBeFocused();
  await expect(dialog.getByText("3,2 MB")).toBeVisible();
  await button("Cancelar").click();
  await expect(
    dialog.getByRole("heading", { name: "Libros de Nexora" }),
  ).toBeFocused();
  expect(calls).toEqual([]);

  await button("Eliminar Tienda del Mercado").click();
  await button("Eliminar libro").click();
  await expect(dialog.getByRole("status")).toContainText(
    "«Tienda del Mercado» está en Libros eliminados",
  );
  await button("Deshacer").click();
  await expect(button("Abrir Tienda del Mercado")).toBeVisible();

  await button("Eliminar Tienda del Mercado").click();
  await button("Eliminar libro").click();
  await button("Listo").click();
  await expect(button("Abrir Tienda del Mercado")).toHaveCount(0);
  await button("Libros eliminados (1)").click();
  await button("Recuperar Tienda del Mercado").click();
  await expect(
    dialog.getByText("«Tienda del Mercado» vuelve a estar en tus libros."),
  ).toBeVisible();
  await expect(dialog.getByText("No hay libros eliminados")).toBeVisible();
  await button("Volver a Libros").click();
  await expect(button("Abrir Tienda del Mercado")).toBeVisible();
  expect(calls.map(({ command }) => command)).toEqual([
    "delete_book",
    "restore_deleted_book",
    "delete_book",
    "restore_deleted_book",
  ]);
});

test("eliminar para siempre exige el nombre exacto y la contraseña del libro", async ({
  page,
}) => {
  const name = "Oficina central y almacén de la calle Mayor";
  await page.setViewportSize({ width: 360, height: 640 });
  const { calls, dialog } = await installRemovalFixture(page);
  const button = (label: string) =>
    dialog.getByRole("button", { name: label, exact: true });
  await button("Eliminar " + name).click();
  await button("Eliminar libro").click();
  await button("Listo").click();
  await button("Libros eliminados (1)").click();
  await button(`Eliminar ${name} para siempre`).click();
  const confirm = button("Eliminar para siempre");
  await expect(confirm).toBeDisabled();
  const field = dialog.getByLabel("Nombre del libro");
  const password = dialog.getByRole("textbox", {
    name: "Contraseña de este libro",
  });
  await field.fill("Oficina central");
  await password.fill("equivocada");
  await expect(confirm).toBeDisabled();
  // Intro no salta la comprobación.
  await field.press("Enter");
  expect(calls).toHaveLength(1);
  await field.fill(name);
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText("no es correcta");
  await expect(password).toHaveValue("");
  await expect(field).toHaveValue(name);
  await dialog
    .getByRole("checkbox", { name: "Usar clave de emergencia" })
    .click();
  await dialog
    .getByRole("textbox", { name: "Clave de emergencia" })
    .fill("la clave correcta");
  await confirm.click();
  await expect(dialog.getByRole("status")).toContainText("ya no está");
  expect(calls.at(-1)).toEqual({
    command: "purge_deleted_book",
    args: {
      id: "safe",
      confirmation: name,
      credential: "la clave correcta",
      recovery: true,
      session: "plain-session",
    },
  });
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await button("Listo").click();
  await expect(dialog.getByText("No hay libros eliminados")).toBeVisible();
});

test("importar una copia tiene su paso y al volver no deja nada abierto", async ({
  page,
}) => {
  const { calls, dialog } = await installRemovalFixture(page);
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  await button("Importar copia").click();
  await expect(
    dialog.getByRole("heading", { name: "Importar una copia" }),
  ).toBeVisible();
  // The file is asked for at once; a protected copy then asks for its key.
  await expect(dialog.getByText("tienda.nexora")).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText("contraseña");
  const credential = dialog.getByLabel("Contraseña de la copia");
  await credential.fill("la clave correcta");
  await credential.press("Enter");
  await expect(dialog.getByText("1 movimiento")).toBeVisible();
  const name = dialog.getByLabel("Nombre del libro");
  await expect(name).toHaveValue("Tienda del puerto");

  // A failure keeps the step and what was typed.
  await name.fill("Puerto");
  await button("Importar como libro nuevo").click();
  await expect(dialog.getByRole("alert")).toContainText("espacio");
  await expect(name).toHaveValue("Puerto");
  await button("Atrás").click();
  await expect(
    dialog.getByRole("heading", { name: "Libros de Nexora" }),
  ).toBeFocused();
  expect(calls.map((call) => call.command)).toEqual([
    "change_book",
    "discard_backup_preview",
  ]);
  expect(calls[0].args).toMatchObject({
    action: { type: "import", alias: "Puerto", token: "copia" },
  });
});
