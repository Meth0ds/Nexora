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

test("una inspección anterior no reaparece al cambiar la ruta de copia", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/bridge/inspect_backup", async (route) => {
    const { path } = route.request().postDataJSON();
    if (path.endsWith("anterior.sqlite")) await pending;
    await route.fulfill({
      json: {
        path,
        token: path,
        business: path.endsWith("anterior.sqlite")
          ? "Negocio anterior"
          : "Negocio correcto",
        entries: 0,
        created_at: "2026-11-01T00:00:00Z",
        opening_date: "2026-11-01",
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog");
  const backups = settings.getByRole("button", { name: "Copias de seguridad" });
  await backups.click();
  const path = settings.getByLabel("Ruta de copia");
  const inspect = settings.getByRole("button", { name: "Comprobar copia" });
  await path.fill("/tmp/anterior.sqlite");
  const started = page.waitForRequest("**/bridge/inspect_backup");
  await inspect.click();
  await started;
  await path.fill("/tmp/correcta.sqlite");
  release();
  await expect(backups).toBeEnabled();
  await expect(settings.getByText("Negocio anterior")).toHaveCount(0);
  await expect(
    settings.getByRole("button", { name: "Restaurar copia" }),
  ).toHaveCount(0);
  await inspect.click();
  await expect(settings.getByText("Negocio correcto")).toBeVisible();
});

test("cancelar o terminar CSV conserva las opciones capturadas y procesa la última vista", async ({
  page,
}) => {
  const snapshots: string[] = [];
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/report_preferences", (route) =>
    route.fulfill({ json: null }),
  );
  await page.route("**/bridge/report_snapshot", (route) => {
    const { reportKind } = route.request().postDataJSON();
    snapshots.push(reportKind);
    return route.fulfill({ json: preview(query) });
  });
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (job: { format?: string }) {
      if (job.format === "csv") {
        Object.assign(window, {
          releaseTestCsv: () => original.call(this, job),
        });
      } else original.call(this, job);
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Preparar informe" }).click();
  const dialog = page.getByRole("dialog");
  const data = dialog.getByRole("button", { name: "Exportar datos" });
  async function startCsv() {
    await data.click();
    await page.getByRole("menuitem", { name: "Exportar CSV" }).click();
    await expect(
      dialog.getByRole("button", { name: "Cancelar exportación" }),
    ).toBeVisible();
  }
  await startCsv();
  await dialog.getByRole("button", { name: "Cancelar exportación" }).click();
  await expect(data).toBeEnabled();
  const downloadPromise = page.waitForEvent("download", (download) =>
    download.suggestedFilename().endsWith(".csv"),
  );
  await startCsv();

  const kind = dialog.getByRole("combobox", { name: "Tipo de informe" });
  for (const label of ["Resumen diario", "Resumen mensual"]) {
    await kind.click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await dialog.locator("form").dispatchEvent("submit");
  }
  expect(snapshots).toEqual(["detailed"]);
  await page.evaluate(() => {
    (window as unknown as { releaseTestCsv: () => void }).releaseTestCsv();
  });
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^Nexora-detailed-.*\.csv$/);
  await expect.poll(() => snapshots).toEqual(["detailed", "monthly"]);
  await expect(
    dialog.getByRole("button", { name: "Cancelar exportación" }),
  ).toHaveCount(0);
});

test("una restauración confirmada conserva el resultado si falla la recarga", async ({
  page,
}) => {
  let restores = 0;
  let failRead = false;
  await page.route("**/bridge/get_book", (route) => {
    if (failRead) {
      failRead = false;
      return route.fulfill({
        status: 500,
        json: { error: "Lectura temporalmente fallida" },
      });
    }
    const fixture = preview(query);
    if (restores) fixture.settings!.business = "Libro restaurado";
    return route.fulfill({ json: fixture });
  });
  await page.route("**/bridge/inspect_backup", (route) =>
    route.fulfill({
      json: {
        path: "/tmp/recuperable.sqlite",
        token: "copia",
        business: "Libro restaurado",
        entries: 0,
        created_at: "2026-11-01T00:00:00Z",
        opening_date: "2026-11-01",
      },
    }),
  );
  await page.route("**/bridge/restore_backup", (route) => {
    expect(route.request().postDataJSON()).toEqual({ token: "copia" });
    restores++;
    failRead = true;
    return route.fulfill({ json: null });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("heading", { name: "Ajustes" }) });
  await settings.getByRole("button", { name: "Copias de seguridad" }).click();
  await settings.getByLabel("Ruta de copia").fill("/tmp/recuperable.sqlite");
  await settings.getByRole("button", { name: "Comprobar copia" }).click();
  await settings.getByRole("button", { name: "Restaurar copia" }).click();
  await expect(
    page.getByRole("heading", { name: "¿Restaurar esta copia?" }),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .last()
    .getByRole("button", { name: "Restaurar copia" })
    .click();
  await expect(settings.locator(".success")).toContainText("Copia restaurada.");
  await settings.getByRole("button", { name: "Actualizar libro" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".business")).toHaveText("Libro restaurado");
  expect(restores).toBe(1);
});
