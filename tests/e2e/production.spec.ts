import { test, expect } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";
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
  expect(styles.radius).toBe("8px");
  expect(styles.height).toBe(44);
  await expect(dialog.getByLabel("Importe", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Aplicación", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: "Buscar actualizaciones", exact: true }),
  ).toBeVisible();
  expect(violations).toEqual([]);
});

test("el worker genera PDF y Excel extensos con la política de producción", async ({
  page,
}) => {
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
  book.entries = Array.from({ length: 510 }, (_, i) => ({
    id: `pdf-${i}`,
    date: book.query.from,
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
    balance_cents: String((i + 1) * 100),
    query_cents: "100",
    pending: false,
  }));
  book.totals.income_cents =
    book.totals.query_income_cents =
    book.totals.closing_cents =
      "51000";
  await page.addInitScript((book) => {
    // Test-only IPC adapter: no commands reach the user's installed application.
    let snapshots = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: Record<string, unknown>) => {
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
          if (command === "write_export_binary" && args instanceof Uint8Array) {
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
        window as unknown as { cspViolation: (value: string) => Promise<void> }
      ).cspViolation(event.violatedDirective + ": " + event.blockedURI);
    });
  }, book);
  await page.goto("http://127.0.0.1:1422");
  await page
    .getByRole("button", { name: "Preparar informe", exact: true })
    .click();
  await expect(page.getByTitle("Vista previa del informe PDF")).toBeVisible({
    timeout: 60000,
  });
  await expect(
    page.getByRole("button", { name: "Imprimir", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Exportar datos", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Exportar Excel", exact: true })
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
  await page.getByRole("button", { name: "Actualizar vista previa" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "No se ha preparado el informe",
  );
  await expect(page.getByRole("alert")).toContainText(
    "Lectura de informe fallida",
  );
  await expect(page.getByTitle("Vista previa del informe PDF")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Exportar datos" }),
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
          ({ book, firstRun }) => {
            const hooks = window as unknown as {
              waitForInitialRead: () => Promise<void>;
              waitForFailedRetry: () => Promise<void>;
              recordRecovery: () => Promise<void>;
            };
            let reads = 0;
            Object.assign(window, {
              isTauri: true,
              __TAURI_INTERNALS__: {
                invoke: async (
                  command: string,
                  args: Record<string, unknown>,
                ) => {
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
          },
        );

        await page.goto("http://127.0.0.1:1422");
        const progress = page.getByRole("progressbar", {
          name: "Apertura del libro",
        });
        await expect(progress).toBeVisible();
        await expect(page.getByRole("status")).toHaveText("Abriendo tu libro…");
        await page.emulateMedia({ reducedMotion: "reduce" });
        await expect(progress).toBeHidden();
        await expect(page.locator(".boot-track-reduced")).toBeVisible();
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
