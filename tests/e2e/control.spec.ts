import { test, expect, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";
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
import AxeBuilder from "@axe-core/playwright";
async function fixture(page: Page) {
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
  book.book_id = "demo";
  await page.addInitScript(
    ({ book, security }) => {
      let resolved = false;
      const date = book.query.from;
      const peer = {
        date,
        concept: "Fotocopias",
        cents: "500",
        category: "Papel",
        notes: "",
        created: "2026-11-06T10:00:00Z",
        version: 1,
      };
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (cmd: string, args: Record<string, any>) => {
            switch (cmd) {
              case "security_status":
                return security;
              case "license_status":
                return { required: false, state: "disabled", canWrite: true };
              case "plugin:event|listen":
                return 1;
              case "update_configured":
                return false;
              case "plugin:app|version":
                return "1.7.6";
              case "get_book":
                return { ...book, query: args.query };
              case "recurrences":
                return [];
              case "book_control":
                return args.pair
                  ? [
                      { ...peer, id: "A", boxes: ["Mostrador"] },
                      { ...peer, id: "B", boxes: ["Taller"] },
                    ]
                  : {
                      total: 4,
                      active: 3,
                      last: date,
                      integrity: args.check ? true : null,
                      days: [
                        {
                          date,
                          state: "closed",
                          counted: "79400",
                          closing: "79400",
                          expected: "79500",
                          adjusted: true,
                          reason: "Recuento",
                        },
                      ],
                    };
              case "review_items":
                return resolved
                  ? []
                  : [
                      {
                        id: "A",
                        peer: "B",
                        label: "Fotocopias",
                        date,
                        reasons: ["Posible duplicado"],
                      },
                    ];
              case "mutate_and_get_book":
                if (
                  args.action.type === "resolve_pair" &&
                  args.action.reason === "Dos tickets"
                )
                  resolved = true;
                return { ...book, query: args.query };
              case "plugin:dialog|open":
                return "/tmp/ventas.csv";
              case "import_sheet":
                return {
                  headers: ["Fecha", "Concepto", "Importe", "Importe"],
                  samples: ["01/12/2026", "Venta", "100,00", "35,00"],
                  rows: 1,
                  sheets: [],
                  separator: ";",
                  sheet: null,
                };
              case "preview_import": {
                if (args.mapping.amount !== 3)
                  throw Error("Columna incorrecta");
                const include = args.approved.includes(2);
                return {
                  source_digest: "fixture",
                  fingerprint: include ? "yes" : "no",
                  income_cents: include ? "3500" : "0",
                  outgoing_cents: "0",
                  before_cents: "10000",
                  after_cents: include ? "13500" : "10000",
                  valid: +include,
                  duplicates: 1,
                  invalid: 0,
                  previously_imported: 0,
                  detected_dates: "iso",
                  rows: [
                    {
                      row: 2,
                      concept: "Venta",
                      date,
                      cents: "3500",
                      included: include,
                      problem: "Posible duplicado.",
                      duplicate: true,
                      matched: "Ticket 20",
                    },
                  ],
                };
              }
              case "commit_import":
                if (args.request.approved.join() !== "2")
                  throw Error("Aprobación incorrecta");
                return "ok";
              default:
                throw Error("Comando inesperado: " + cmd);
            }
          },
        },
      });
    },
    { book, security: plainSecurity },
  );
  await page.goto("http://127.0.0.1:1422");
}
test("salud y diferencia original tras ajustar", async ({ page }, info) => {
  await fixture(page);
  await page.getByRole("button", { name: "Herramientas", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Salud del libro", exact: true })
    .click();
  await page.getByRole("button", { name: "Comprobar integridad" }).click();
  await expect(
    page.getByText("Estructura y referencias correctas"),
  ).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("health.png"),
  });
  await page.getByRole("radio", { name: "Descuadres" }).click();
  const panel = page.getByRole("dialog");
  await expect(panel).toContainText("−1,00 €");
  await expect(panel.locator("dl")).toContainText("0,00 €");
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("control.png"),
  });
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);
});
test("la resolución de dos ventas exige motivo y actualiza la lista", async ({
  page,
}, info) => {
  await fixture(page);
  await page.getByRole("button", { name: "Herramientas", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Centro de revisión", exact: true })
    .click();
  await page.getByText("Ver pareja").click();
  const button = page.getByRole("button", { name: "Son ventas distintas" });
  await expect(button).toBeDisabled();
  await page
    .getByLabel("Motivo para mantener ambas ventas")
    .fill("Dos tickets");
  await expect(button).toBeEnabled();
  await expect(button).toBeInViewport({ ratio: 0.99 });
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("pair.png"),
  });
  await button.click();
  await expect(page.getByRole("dialog")).toContainText("0 movimientos");
});
test("elige el efectivo de un TPV y autoriza solo la fila comprobada", async ({
  page,
}, info) => {
  await fixture(page);
  await page
    .getByRole("button", { name: "Más acciones del libro", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Importar movimientos" }).click();
  await page.getByText("Elegir archivo CSV o Excel").click();
  const review = page.getByRole("button", { name: "Revisar filas" });
  await expect(review).toBeDisabled();
  await page.getByRole("combobox", { name: "Importe", exact: true }).click();
  await page.getByRole("option", { name: "D · Importe · 35,00" }).click();
  await review.click();
  await page.getByRole("checkbox", { name: /Es otra venta/ }).click();
  await expect(page.getByRole("dialog")).toContainText("135,00 €");
  await expect(
    page.getByRole("checkbox", { name: /Es otra venta/ }),
  ).toBeChecked();
  await expect(
    page.getByRole("button", { name: "Importar 1 movimiento" }),
  ).toBeEnabled();
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("import.png"),
  });
  await page.getByRole("button", { name: "Importar 1 movimiento" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("el panel cabe en una ventana estrecha", async ({ page }) => {
  await fixture(page);
  await page.getByRole("button", { name: "Herramientas", exact: true }).click();
  await page.getByRole("menuitem", { name: "Control de descuadres" }).click();
  await page.setViewportSize({ width: 360, height: 640 });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Pendiente neto");
  for (const name of ["Descuadres", "Salud"]) {
    await page.getByRole("radio", { name }).click();
    await expect
      .poll(() =>
        dialog
          .locator("mat-dialog-content")
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBeLessThanOrEqual(1);
  }
});
