import { test, expect } from "@playwright/test";
import { preview } from "../../src/preview";

// Keep these regressions independent of the shared accounting fixture/database.
const query = {
  from: "2026-11-01",
  to: "2026-11-30",
  text: "",
  boxes: [],
  kind: "",
  category: "",
  min_cents: "",
  max_cents: "",
  include_voided: false,
  show_empty: false,
};
test("Escape cierra Ajustes y pide confirmar sus cambios", async ({ page }) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("heading", { name: "Ajustes", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  await page.getByLabel("Nombre del negocio", { exact: true }).fill("Borrador");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("heading", { name: "¿Descartar los cambios?" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Descartar", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("el asistente reintenta la lectura sin volver a inicializar el libro", async ({
  page,
}) => {
  let initialized = false,
    failed = false,
    writes = 0;
  await page.route("**/bridge/default_backup_dir", (route) =>
    route.fulfill({ json: "/tmp/copias" }),
  );
  await page.route("**/bridge/get_book", (route) => {
    const b = preview(query);
    if (!initialized) b.settings = null;
    if (initialized && !failed) {
      failed = true;
      return route.fulfill({
        status: 400,
        json: {
          error: { code: "OPERATION_FAILED", message: "Fallo simulado" },
        },
      });
    }
    return route.fulfill({ json: b });
  });
  await page.route("**/bridge/mutate", (route) => {
    writes++;
    initialized = true;
    return route.fulfill({ json: "settings" });
  });
  await page.goto("/");
  await page
    .getByLabel("Nombre del negocio o del libro")
    .fill("Prueba aislada");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page.getByLabel("Efectivo inicial (€)").fill("1,00");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page
    .getByRole("button", { name: "Abrir mi libro", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("ya está configurado");
  await page
    .getByRole("button", { name: "Actualizar libro", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  expect(writes).toBe(1);
});

test("la selección identifica registros anulados sin atribuirles efecto", async ({
  page,
}) => {
  const b = preview(query);
  b.entries = [
    {
      id: "anulado",
      date: query.from,
      position: 1,
      kind: "expense",
      concept: "Registro anulado",
      cents: "100",
      category: "",
      notes: "",
      boxes: [],
      allocations: [],
      allocated: false,
      voided: true,
      version: 2,
      created_at: "",
      updated_at: "",
      balance_cents: "0",
      query_cents: "100",
      pending: false,
    },
  ];
  b.days = [
    {
      date: query.from,
      opening_cents: "0",
      closing_cents: "0",
      income_cents: "0",
      outgoing_cents: "0",
      adjustment_cents: "0",
      count: 1,
    },
  ];
  await page.route("**/bridge/get_book", (route) => route.fulfill({ json: b }));
  await page.route("**/bridge/report_snapshot", (route) =>
    route.fulfill({ json: b }),
  );
  await page.goto("/");
  await page
    .getByLabel("Seleccionar Registro anulado", { exact: true })
    .check();
  await page
    .getByRole("button", { name: "Revisar selección", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Anulado · Sin efecto en el fondo",
  );
});

test("Escape cierra el informe inmediatamente aunque su PDF siga preparándose", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/report_preferences", (route) =>
    route.fulfill({ json: null }),
  );
  await page.route("**/bridge/report_snapshot", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fulfill({ json: preview(query) }).catch(() => {});
  });
  await page.goto("/");
  for (let i = 0; i < 5; i++) {
    await page
      .getByRole("button", { name: "Preparar informe", exact: true })
      .click();
    await expect(page.getByRole("combobox", { name: "Contenido" })).toHaveText(
      "Consulta completa",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("la animación de apertura no roba el foco del importe ya elegido", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Nueva salida" });
  const amount = dialog.getByLabel("Importe", { exact: true });
  await amount.fill("24,00");
  await expect(
    page.locator(".mat-mdc-dialog-container.mdc-dialog--opening"),
  ).toHaveCount(0);
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue("24,00");
  await expect(dialog.getByLabel("Concepto", { exact: true })).toHaveValue("");
});
