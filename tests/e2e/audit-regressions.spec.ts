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
  const confirmation = page.getByRole("dialog", {
    name: "¿Descartar los cambios?",
  });
  await expect(
    confirmation.getByRole("button", { name: "Cancelar" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(confirmation).toHaveCount(0);
  await expect(
    page.getByLabel("Nombre del negocio", { exact: true }),
  ).toHaveValue("Borrador");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Descartar", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("copiar detalles anuncia el resultado y permite reintentar", async ({
  page,
}) => {
  const diagnostic = "SQLITE_TEST: fallo simulado al comprobar la copia";
  const clipboard: string[] = [];
  await page.exposeFunction("writeDiagnostic", (value: string) => {
    clipboard.push(value);
    if (clipboard.length === 1) throw Error("Portapapeles bloqueado");
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (
          window as unknown as {
            writeDiagnostic: (value: string) => Promise<void>;
          }
        ).writeDiagnostic,
      },
    });
  });
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/inspect_backup", (route) =>
    route.fulfill({
      status: 400,
      json: { error: { code: "OPERATION_FAILED", message: diagnostic } },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await settings.getByRole("button", { name: "Copias de seguridad" }).click();
  await settings.getByLabel("Ruta de copia").fill("/tmp/copia.sqlite");
  await settings.getByRole("button", { name: "Comprobar copia" }).click();
  const alert = settings.getByRole("alert");
  await alert.getByText("Detalles del error", { exact: true }).click();
  const copy = alert.getByRole("button", { name: "Copiar detalles" });
  await copy.press("Enter");
  await expect(alert.getByRole("status")).toContainText(
    "No se pudieron copiar los detalles",
  );
  await expect(copy).toBeFocused();
  await copy.press("Enter");
  await expect(alert.getByRole("status")).toHaveText("Detalles copiados.");
  expect(clipboard).toEqual([diagnostic, diagnostic]);
});

test("el aviso de copia abre su sección y el reintento de consulta conserva el foco", async ({
  page,
}) => {
  let queries = 0;
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route("**/bridge/get_book", async (route) => {
    const { query: requested } = route.request().postDataJSON();
    const book = preview(requested);
    if (++queries === 1)
      book.backup_error = "La carpeta de copias no está disponible.";
    if (queries === 2)
      return route.fulfill({
        status: 400,
        json: { error: "Lectura de prueba fallida" },
      });
    if (queries === 3) await pending;
    await route.fulfill({ json: book });
  });
  await page.setViewportSize({ width: 720, height: 480 });
  await page.goto("/");
  await page.getByRole("button", { name: "Revisar copias" }).press("Enter");
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await expect(
    settings.getByRole("heading", { name: "Copias de seguridad" }),
  ).toBeVisible();
  await settings.getByRole("button", { name: "Cerrar ventana" }).click();
  const period = page.getByRole("combobox", { name: "Periodo", exact: true });
  await period.click();
  await page.getByRole("option", { name: "Hoy", exact: true }).click();
  await page
    .getByRole("button", { name: "Reintentar consulta" })
    .press("Enter");
  const retrying = page.getByRole("button", {
    name: "Actualizando…",
    exact: true,
  });
  await expect(retrying).toBeDisabled();
  await expect(retrying).toBeFocused();
  resume();
  await expect(page.locator("#ledger-toolbar")).toBeFocused();
  await expect(period).toHaveText("Hoy");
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
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto("/");
  const business = page.getByLabel("Nombre del negocio o del libro");
  await business.fill("   ");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await expect(business).toBeFocused();
  await expect(business).toHaveAccessibleDescription(
    "Escribe el nombre de tu negocio.",
  );
  await expect(
    page.getByRole("button", { name: "Continuar", exact: true }),
  ).toBeInViewport({ ratio: 0.98 });
  await business.fill("Prueba aislada");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Tus cajas de venta" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  const amount = page.getByLabel("Efectivo inicial (€)");
  const date = page.getByLabel("Fecha de apertura");
  const originalDate = await date.inputValue();
  await date.fill("1899-12-31");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await expect(date).toBeFocused();
  await expect(date).toHaveAccessibleDescription(
    "Elige una fecha entre 1900 y 9999.",
  );
  await date.fill(originalDate);
  await amount.fill("inválido");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await expect(amount).toBeFocused();
  await expect(amount).toHaveAttribute("aria-invalid", "true");
  await amount.fill("1,00");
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

test("el intervalo conserva la consulta aplicada mientras una fecha está fuera de rango", async ({
  page,
}) => {
  const reads: string[] = [];
  await page.route("**/bridge/get_book", (route) => {
    const { query: requested } = route.request().postDataJSON();
    reads.push(requested.from);
    return route.fulfill({ json: preview(requested) });
  });
  await page.goto("/");
  const period = page.getByRole("combobox", { name: "Periodo", exact: true });
  const appliedRange = (await page.locator("#applied-period").innerText()).trim();
  await expect(period).toHaveAccessibleDescription(appliedRange);
  await expect(page.getByText(appliedRange, { exact: true })).toHaveCount(1);
  await period.click();
  await page.getByRole("option", { name: "Intervalo", exact: true }).click();
  const from = page.getByLabel("Desde", { exact: true });
  const to = page.getByLabel("Hasta", { exact: true });
  await from.fill("1899-12-31");
  await expect(from).toHaveAccessibleDescription(
    "Elige fechas entre 1900 y 9999.",
  );
  expect(reads).not.toContain("1899-12-31");
  await expect(period).toHaveAccessibleDescription(appliedRange);
  await from.fill("1900-01-01");
  await expect.poll(() => reads.includes("1900-01-01")).toBe(true);
  await expect(period).toHaveAccessibleDescription(/1900/);
  await expect(to).not.toHaveAccessibleDescription(
    "Elige fechas entre 1900 y 9999.",
  );
});

test("Ajustes muestra la validación de apertura junto al campo y no escribe datos inválidos", async ({
  page,
}) => {
  const book = preview(query);
  book.settings!.backup_dir = "/tmp/copias";
  let writes = 0;
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: book }),
  );
  await page.route("**/bridge/mutate", (route) => {
    writes++;
    return route.fulfill({ json: "settings" });
  });
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Ajustes", exact: true })
    .press("Enter");
  const dialog = page.getByRole("dialog", { name: "Ajustes" });
  await dialog.getByRole("button", {name: "Negocio y apertura"}).click();
  const amount = dialog.getByLabel("Efectivo inicial (€)");
  await amount.fill("inválido");
  await dialog.getByRole("button", { name: "Guardar negocio y apertura" }).click();
  await expect(amount).toBeFocused();
  await expect(amount).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.locator("mat-error")).toBeVisible();
  expect(writes).toBe(0);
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
  const selection = page.getByRole("dialog", { name: "Revisar selección" });
  await selection
    .getByRole("checkbox", { name: "Quitar de la selección Registro anulado" })
    .press("Space");
  await expect(
    selection.getByRole("button", { name: "Volver al libro" }),
  ).toBeFocused();
  await selection
    .getByRole("button", { name: "Volver al libro" })
    .press("Enter");
  await expect(page.locator("#ledger-toolbar")).toBeFocused();
});

test("el historial conserva el foco tras paginar y al volver al menú del libro", async ({
  page,
}) => {
  const items = Array.from({ length: 51 }, (_, index) => ({
    id: 51 - index,
    entry_id: null,
    occurred_at: "2026-11-10T12:00:00Z",
    action: "edición",
    before_json: null,
    after_json: null,
    affected_count: 1,
  }));
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/history", async (route) => {
    const { before } = route.request().postDataJSON().query;
    if (before !== null) await pending;
    await route.fulfill({
      json: {
        items: before === null ? items.slice(0, 50) : items.slice(50),
        next_before: before === null ? 2 : null,
        current: null,
      },
    });
  });
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Más acciones del libro" });
  await trigger.press("Enter");
  await page
    .getByRole("menuitem", { name: "Historial del libro" })
    .press("Enter");
  const dialog = page.getByRole("dialog", { name: "Historial del libro" });
  await dialog
    .getByRole("button", { name: "Ver cambios anteriores" })
    .press("Enter");
  const busy = dialog.getByRole("button", { name: "Cargando cambios…" });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  release();
  await expect(dialog.locator("article")).toHaveCount(51);
  await expect(
    dialog.getByRole("button", { name: "No hay más cambios" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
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
  await page.goto("/");
  for (let i = 0; i < 5; i++) {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => (release = resolve));
    const path = "**/bridge/report_snapshot";
    await page.route(path, async (route) => {
      await pending;
      await route.fulfill({ json: preview(query) }).catch(() => {});
    }, { times: 1 });
    const started = page.waitForRequest(path);
    try {
      await page
        .getByRole("button", { name: "Preparar informe", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Preparar informe" });
      await expect(dialog.getByRole("heading", { name: "Preparar informe" })).toBeFocused();
      await dialog.getByRole("button", { name: "Cerrar ventana" }).hover();
      await started;
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    } finally {
      release();
    }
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
  await expect(
    dialog.getByRole("combobox", { name: "Concepto", exact: true }),
  ).toHaveValue("");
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
  await expect(settings.getByText("Comprobando anterior.sqlite…", { exact: true })).toBeVisible();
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
  const data = dialog.getByRole("button", { name: "Exportar CSV" });
  async function startCsv() {
    await data.click();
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
    await expect(page.getByRole("listbox", { includeHidden: true })).toHaveCount(0);
    await expect(kind).toHaveText(label);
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
  await expect(page.getByText("Copia restaurada.", { exact: true })).toBeVisible();
  expect(restores).toBe(1);
});

test("Ajustes guarda por sección y aplica la densidad sin escribir en el libro", async ({
  page,
}) => {
  const fixture = preview(query);
  fixture.settings!.backup_dir = "/tmp/Nexora copias";
  const original = { ...fixture.settings! };
  const writes: unknown[] = [];
  const destinations: string[] = [];
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: fixture }),
  );
  await page.route("**/bridge/mutate", (route) => {
    const { action } = route.request().postDataJSON();
    writes.push(action);
    fixture.settings = action.settings;
    return route.fulfill({ json: "settings" });
  });
  await page.route("**/bridge/create_backup", (route) => {
    const { directory } = route.request().postDataJSON();
    destinations.push(directory);
    return route.fulfill({
      json: {
        path: directory + "/nexora.sqlite",
        business: original.business,
        created_at: "2026-11-18T11:00:00Z",
        entries: 0,
        opening_date: original.opening_date,
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ajustes" });
  const business = dialog.getByLabel("Nombre del negocio", { exact: true });
  await business.fill("Nombre del negocio pendiente");
  await dialog
    .getByRole("button", { name: "Copias de seguridad", exact: true })
    .click();
  await expect(
    dialog.getByRole("heading", { name: "Copias de seguridad", exact: true }),
  ).toBeFocused();
  const selectedCopy = dialog.getByLabel("Ruta de copia", { exact: true });
  await selectedCopy.fill("/tmp/restauracion-pendiente.sqlite");
  const destination = dialog.getByLabel("Carpeta de copias automáticas");
  const newDestination = original.backup_dir + "/Nuevo destino";
  await destination.fill(newDestination);
  await dialog
    .getByRole("button", { name: "Crear copia ahora", exact: true })
    .click();
  await expect.poll(() => destinations).toEqual([original.backup_dir]);
  await expect(selectedCopy).toHaveValue("/tmp/restauracion-pendiente.sqlite");
  await expect(
    dialog.getByText("Copia de seguridad creada y comprobada."),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Guardar ajustes de copias" }).click();
  await expect(dialog.getByText("Ajustes guardados.")).toBeVisible();
  expect(writes).toEqual([
    {
      type: "save_settings",
      settings: { ...original, backup_dir: newDestination },
    },
  ]);
  await dialog
    .getByRole("button", { name: "Crear copia ahora", exact: true })
    .click();
  await expect
    .poll(() => destinations)
    .toEqual([original.backup_dir, newDestination]);

  await dialog.getByRole("button", { name: "Aplicación", exact: true }).click();
  await dialog.getByRole("combobox", { name: "Densidad del libro" }).click();
  await page.getByRole("option", { name: "Compacta", exact: true }).click();
  await expect(page.locator(".app-shell")).not.toHaveClass(/compact/);
  await dialog.getByRole("button", { name: "Guardar preferencias" }).click();
  await expect(page.locator(".app-shell")).toHaveClass(/compact/);
  expect(writes).toHaveLength(1);

  await dialog
    .getByRole("button", { name: "Negocio y apertura", exact: true })
    .click();
  await expect(business).toHaveValue("Nombre del negocio pendiente");
  await expect(dialog.locator(".save-state")).toHaveText("Cambios sin guardar");
  await dialog.getByRole("button", { name: "Cerrar ventana" }).click();
  await page.getByRole("button", { name: "Descartar", exact: true }).click();
  await page.getByRole("button", { name: "Opciones de visualización" }).click();
  await expect(
    page.getByRole("menuitem", { name: /Densidad compacta/ }),
  ).toContainText("✓");
});
