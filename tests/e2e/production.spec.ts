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
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: Record<string, unknown>) => {
          if (command === "get_book") return { ...book, query: args.query };
          if (command === "report_snapshot") return book;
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
  expect(violations).toEqual([]);
});
