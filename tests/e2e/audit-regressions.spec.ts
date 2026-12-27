import { test, expect } from "@playwright/test";
import { newCategory, type CategorySettings } from "../../src/category-model";
import { preview } from "../../src/preview";
import { monthRange, today } from "../../src/money";
import type { Query } from "../../src/types";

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

test("quitar dos filtros antes de la recarga deja el foco en el que sigue activo", async ({
  page,
}) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  let pauseReads = false;
  const path = "**/bridge/get_book";
  await page.route(path, async (route) => {
    const { query } = route.request().postDataJSON();
    if (pauseReads) await pending;
    await route.fulfill({ json: preview(query) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  for (const name of ["Caja 1", "Caja 2", "Caja 3"]) {
    await page.getByRole("checkbox", { name, exact: true }).check();
  }
  const remove = (box: string) =>
    page.getByRole("button", { name: `Quitar filtro ${box}`, exact: true });
  await expect(remove("Caja 3")).toBeVisible();
  pauseReads = true;
  try {
    await remove("Caja 2").press("Enter");
    await expect(remove("Caja 3")).toBeFocused();
    await page.keyboard.press("Enter");
  } finally {
    release();
  }
  await expect(remove("Caja 2")).toHaveCount(0);
  await expect(remove("Caja 3")).toHaveCount(0);
  await expect(remove("Caja 1")).toBeFocused();
});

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

test("un guardado rechazado muestra el error y permite seguir editando el borrador", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/mutate_and_get_book", (route) =>
    route.fulfill({
      status: 400,
      json: { error: "El guardado ha fallado temporalmente." },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Nueva salida" });
  await form.getByLabel("Importe", { exact: true }).fill("10,00");
  await form
    .getByRole("combobox", { name: "Concepto", exact: true })
    .fill("Compra a revisar");
  await form
    .getByRole("button", { name: "Categoría, notas y posición" })
    .click();
  const notes = form.getByLabel("Observaciones", { exact: true });
  await notes.fill("Borrador original");
  await notes.scrollIntoViewIfNeeded();
  await form
    .getByRole("button", { name: "Guardar", exact: true })
    .press("Enter");
  const alert = form.getByRole("alert");
  await expect(alert).toContainText("El guardado ha fallado temporalmente.");
  await expect(alert).toBeInViewport({ ratio: 0.98 });
  await expect(form.locator("nx-error")).toBeFocused();
  await expect(notes).toHaveValue("Borrador original");
  await notes.fill("Borrador corregido");
  await expect(notes).toHaveValue("Borrador corregido");
  await expect(
    form.getByRole("button", { name: "Guardar", exact: true }),
  ).toBeEnabled();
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
  await settings.getByRole("radio", { name: "Restaurar", exact: true }).click();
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
  const amount = page.getByLabel("Efectivo inicial (€)");
  const date = page.getByLabel("Fecha de apertura", { exact: true });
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
  await expect(
    page.getByRole("heading", { name: "Tus cajas de venta" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page.getByRole("button", { name: "Crear libro", exact: true }).click();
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
  const appliedRange = (
    await page.locator("#applied-period").innerText()
  ).trim();
  await expect(period).toHaveAccessibleDescription(appliedRange);
  await expect(page.getByText(appliedRange, { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page
    .getByRole("button", { name: "Rango de fechas", exact: true })
    .click();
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

test("el intervalo del historial admite una fecha vacía y vuelve a limpiar los campos", async ({
  page,
}) => {
  const reads: { from: string | null; until: string | null }[] = [];
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/history", (route) => {
    reads.push(route.request().postDataJSON().query);
    return route.fulfill({
      json: { items: [], next_before: null, current: null },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Historial del libro" }).click();
  const dialog = page.getByRole("dialog", { name: "Historial del libro" });
  await dialog
    .getByRole("button", { name: "Fecha del cambio", exact: true })
    .click();
  const from = dialog.getByLabel("Cambios desde", { exact: true });
  const to = dialog.getByLabel("Cambios hasta", { exact: true });
  await from.fill("29/02/2024");
  const midnight = await page.evaluate(() =>
    new Date("2024-02-29T00:00:00").toISOString(),
  );
  await expect
    .poll(() => reads.at(-1))
    .toMatchObject({ from: midnight, until: null });
  const count = reads.length;
  await to.fill("28/02/2024");
  await expect(dialog.locator("#audit-date-error")).toBeVisible();
  await dialog
    .getByRole("button", { name: "Limpiar filtros", exact: true })
    .click();
  await expect(from).toHaveValue("");
  await expect(to).toHaveValue("");
  await expect
    .poll(() => reads.slice(count))
    .toMatchObject([{ from: null, until: null }]);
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
  await dialog.getByRole("button", { name: "Negocio y apertura" }).click();
  const amount = dialog.getByLabel("Efectivo inicial (€)");
  await amount.fill("inválido");
  await dialog
    .getByRole("button", { name: "Guardar negocio y apertura" })
    .click();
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
  let firstPageAttempt = true;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/history", async (route) => {
    const { before } = route.request().postDataJSON().query;
    if (before !== null && firstPageAttempt) {
      firstPageAttempt = false;
      await route.fulfill({
        status: 503,
        json: { error: "No se pudo leer la página anterior." },
      });
      return;
    }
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
  const retry = dialog.getByRole("button", {
    name: "Reintentar historial",
    exact: true,
  });
  try {
    await expect(retry).toBeFocused();
    await expect(dialog.locator("article")).toHaveCount(50);
    await page.keyboard.press("Enter");
    const busy = dialog.getByRole("button", { name: "Cargando cambios…" });
    await expect(busy).toBeFocused();
    await expect(busy).toBeDisabled();
  } finally {
    release();
  }
  await expect(dialog.locator("article")).toHaveCount(51);
  await expect(
    dialog.getByRole("button", { name: "No hay más cambios" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("reintentar el historial conserva el foco durante la lectura y al mostrar los resultados", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  let requests = 0;
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/history", async (route) => {
    if (++requests === 1) {
      await route.fulfill({
        status: 503,
        json: { error: "Lectura temporalmente no disponible." },
      });
      return;
    }
    await pending;
    await route.fulfill({
      json: { items: [], next_before: null, current: null },
    });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Más acciones del libro" })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Historial del libro" })
    .press("Enter");
  const dialog = page.getByRole("dialog", { name: "Historial del libro" });
  const retry = dialog.getByRole("button", {
    name: "Reintentar historial",
    exact: true,
  });
  try {
    await retry.press("Enter");
    const loading = dialog.getByRole("button", {
      name: "Cargando cambios…",
      exact: true,
    });
    await expect(loading).toBeFocused({ timeout: 3000 });
    await expect(loading).toBeDisabled();
  } finally {
    release();
  }
  await expect(
    dialog.getByText("Todavía no hay cambios que mostrar."),
  ).toBeVisible();
  await expect(dialog.getByLabel("Buscar por concepto")).toBeFocused();
  expect(requests).toBe(2);
});

test("al volver del historial de un movimiento se aplica la búsqueda pendiente y se enfoca el buscador", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  const item = {
    id: 100,
    entry_id: "saldo-1",
    occurred_at: "2026-11-10T12:00:00Z",
    action: "edición",
    before_json: null,
    after_json: null,
    affected_count: 1,
  };
  let filtered = 0;
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/history", async (route) => {
    const { entry_id, text } = route.request().postDataJSON().query;
    if (text === "otra operación" && ++filtered === 1) await pending;
    await route.fulfill({
      json: {
        items: entry_id || text ? [] : [item],
        next_before: null,
        current: null,
      },
    });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Más acciones del libro" })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Historial del libro" })
    .press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: /Movimiento editado/ })
    .press("Enter");
  const search = dialog.getByLabel("Buscar por concepto");
  await page.keyboard.press("Control+f");
  await expect(search).toBeFocused();
  await search.fill("temporal");
  await dialog
    .getByRole("button", { name: "Borrar búsqueda de concepto" })
    .click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  const started = page.waitForRequest(
    (req) =>
      req.url().endsWith("/bridge/history") &&
      req.postDataJSON().query.text === "otra operación",
  );
  await search.fill("otra operación");
  await started;
  try {
    await dialog
      .getByRole("button", { name: "Historial del movimiento", exact: true })
      .press("Enter");
    await expect(
      dialog.getByRole("heading", {
        name: "Historial del movimiento",
        exact: true,
      }),
    ).toBeFocused();
    await dialog
      .getByRole("button", { name: "Volver al historial del libro" })
      .press("Enter");
    await expect(
      dialog.getByText("No hay cambios que coincidan con los filtros."),
    ).toBeVisible();
    await expect(search).toHaveValue("otra operación");
    await expect(search).toBeFocused({ timeout: 3000 });
  } finally {
    release();
  }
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
    await page.route(
      path,
      async (route) => {
        await pending;
        await route.fulfill({ json: preview(query) }).catch(() => {});
      },
      { times: 1 },
    );
    const started = page.waitForRequest(path);
    try {
      await page
        .getByRole("button", {
          name: "Informes de la vista actual",
          exact: true,
        })
        .click();
      const dialog = page.getByRole("dialog", { name: "Preparar informe" });
      await expect(
        dialog.getByRole("heading", { name: "Preparar informe" }),
      ).toBeFocused();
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
  await settings.getByRole("radio", { name: "Restaurar", exact: true }).click();
  const path = settings.getByLabel("Ruta de copia");
  const inspect = settings.getByRole("button", { name: "Comprobar copia" });
  await path.fill("/tmp/anterior.sqlite");
  const started = page.waitForRequest("**/bridge/inspect_backup");
  await inspect.click();
  await started;
  await path.fill("/tmp/correcta.sqlite");
  await expect(
    settings.getByText("Comprobando anterior.sqlite…", { exact: true }),
  ).toBeVisible();
  release();
  await expect(backups).toBeEnabled();
  await expect(settings.getByText("Negocio anterior")).toHaveCount(0);
  await expect(
    settings.getByRole("button", { name: "Restaurar copia" }),
  ).toHaveCount(0);
  await inspect.click();
  await expect(settings.getByText("Negocio correcto")).toBeVisible();
});

test("reintentar la comprobación de una copia conserva el foco hasta mostrar el resultado", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 620 });
  const path = "/tmp/nexora-prueba.sqlite";
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  let attempts = 0;
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/inspect_backup", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ path });
    if (++attempts === 1) {
      await route.fulfill({
        status: 503,
        json: { error: "La copia está temporalmente ocupada." },
      });
      return;
    }
    await pending;
    await route.fulfill({
      json: {
        path,
        token: "validada",
        business: "Negocio de prueba",
        entries: 0,
        created_at: "2026-11-01T00:00:00Z",
        opening_date: "2026-11-01",
      },
    });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Ajustes", exact: true })
    .press("Enter");
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await settings
    .getByRole("button", { name: "Copias de seguridad", exact: true })
    .press("Enter");
  await settings.getByRole("radio", { name: "Restaurar", exact: true }).click();
  await settings.getByLabel("Ruta de copia").fill(path);
  await settings
    .getByRole("button", { name: "Comprobar copia", exact: true })
    .press("Enter");
  await expect(settings.getByRole("alert")).toContainText(
    "La copia está temporalmente ocupada.",
  );
  const retry = settings.getByRole("button", {
    name: "Comprobar de nuevo",
    exact: true,
  });
  try {
    await expect(retry).toBeFocused({ timeout: 3000 });
    await page.keyboard.press("Enter");
    await expect(
      settings.getByText("Comprobando nexora-prueba.sqlite…"),
    ).toBeVisible();
    await expect(retry).toBeFocused();
    await expect(retry).toBeDisabled();
  } finally {
    release();
  }
  const review = settings.getByRole("heading", {
    name: "Copia comprobada",
    exact: true,
  });
  await expect(review).toBeFocused();
  await expect(review).toBeInViewport();
  expect(attempts).toBe(2);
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
  await page
    .getByRole("button", { name: "Informes de la vista actual" })
    .click();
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
    await expect(
      page.getByRole("listbox", { includeHidden: true }),
    ).toHaveCount(0);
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
  await page.setViewportSize({ width: 390, height: 620 });
  let restores = 0;
  let failedReads = 0;
  const queriesAfterRestore: Query[] = [];
  await page.route("**/bridge/get_book", (route) => {
    if (restores)
      queriesAfterRestore.push(route.request().postDataJSON().query as Query);
    if (failedReads > 0) {
      failedReads--;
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
    failedReads = 2;
    return route.fulfill({ json: null });
  });
  await page.goto("/");
  await page.getByRole("radio", { name: "Vista por día" }).press("Space");
  await expect(page.locator("#book-day-title time")).toHaveAttribute(
    "datetime",
    today(),
  );
  await page.getByRole("button", { name: "Día siguiente" }).press("Enter");
  await expect(page.locator("#book-day-title time")).not.toHaveAttribute(
    "datetime",
    today(),
  );
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("heading", { name: "Ajustes" }) });
  await settings
    .getByRole("button", { name: "Negocio y apertura", exact: true })
    .press("Enter");
  await settings
    .getByLabel("Nombre del negocio", { exact: true })
    .fill("Nombre pendiente");
  await settings
    .getByRole("button", { name: "Volver a Ajustes", exact: true })
    .press("Enter");
  await settings.getByRole("button", { name: "Copias de seguridad" }).click();
  await settings.getByRole("radio", { name: "Restaurar", exact: true }).click();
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
  await expect(
    settings.getByRole("heading", { name: "Copia restaurada", exact: true }),
  ).toBeVisible({ timeout: 3000 });
  await expect(
    settings.getByRole("button", { name: "Comprobar copia", exact: true }),
  ).toHaveCount(0);
  await expect(
    settings.getByText("Cambios sin guardar", { exact: true }),
  ).toHaveCount(0);
  const reload = settings.getByRole("button", {
    name: "Actualizar libro",
    exact: true,
  });
  await expect(reload).toBeFocused();
  await expect(reload).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(settings.getByRole("alert")).toContainText(
    "Lectura temporalmente fallida",
  );
  await expect(
    settings.getByRole("heading", { name: "Copia restaurada", exact: true }),
  ).toBeVisible();
  await expect(reload).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".business")).toHaveText("Libro restaurado");
  await expect(
    page.getByText("Copia restaurada.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("radio", { name: "Movimientos", exact: true }),
  ).toBeChecked();
  expect(queriesAfterRestore).toHaveLength(3);
  for (const restored of queriesAfterRestore)
    expect(restored).toMatchObject(monthRange());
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
  await dialog.getByRole("radio", { name: "Restaurar", exact: true }).click();
  const selectedCopy = dialog.getByLabel("Ruta de copia", { exact: true });
  await selectedCopy.fill("/tmp/restauracion-pendiente.sqlite");
  await dialog.getByRole("radio", { name: "Configurar", exact: true }).click();
  const destination = dialog.getByLabel("Carpeta de copias automáticas");
  const newDestination = original.backup_dir + "/Nuevo destino";
  await destination.fill(newDestination);
  await dialog.getByRole("radio", { name: "Copias", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Crear copia ahora", exact: true })
    .click();
  await expect.poll(() => destinations).toEqual([original.backup_dir]);
  await dialog.getByRole("radio", { name: "Restaurar", exact: true }).click();
  await expect(selectedCopy).toHaveValue("/tmp/restauracion-pendiente.sqlite");
  await expect(
    dialog.getByText("Copia de seguridad creada y comprobada."),
  ).toBeVisible();
  await dialog.getByRole("radio", { name: "Configurar", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Guardar ajustes de copias" })
    .click();
  await expect(dialog.getByText("Ajustes guardados.")).toBeVisible();
  expect(writes).toEqual([
    {
      type: "save_settings",
      settings: { ...original, backup_dir: newDestination },
    },
  ]);
  await dialog.getByRole("radio", { name: "Copias", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Crear copia ahora", exact: true })
    .click();
  await expect
    .poll(() => destinations)
    .toEqual([original.backup_dir, newDestination]);

  await dialog.getByRole("button", { name: "Apariencia", exact: true }).click();
  await dialog.getByRole("combobox", { name: "Densidad del libro" }).click();
  await page.getByRole("option", { name: "Compacta", exact: true }).click();
  await expect(page.locator(".app-shell")).toHaveClass(/compact/);
  await dialog.getByRole("button", { name: "Deshacer", exact: true }).click();
  await expect(page.locator(".app-shell")).not.toHaveClass(/compact/);
  await dialog.getByRole("combobox", { name: "Densidad del libro" }).click();
  await page.getByRole("option", { name: "Compacta", exact: true }).click();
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

test("el restablecimiento reintenta solo el libro y mantiene los cambios locales posteriores", async ({
  page,
}) => {
  let operation: string | undefined;
  let recovery: string | undefined;
  let attempts = 0;
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/mutate", async (route) => {
    const { action } = route.request().postDataJSON();
    if (action.type === "undo_preferences") {
      expect(action.reset).toBe(operation);
      if (!recovery) {
        recovery = action.operation;
        return route.abort("failed");
      }
      expect(action.operation).toBe(recovery);
      return route.fulfill({
        json: JSON.stringify({
          revision: 2,
          closing_time: "17:30",
          minimum: "1200",
        }),
      });
    }
    expect(action.type).toBe("reset_preferences");
    operation ??= action.operation;
    expect(action.operation).toBe(operation);
    attempts++;
    if (attempts === 1)
      await route.fulfill({
        status: 409,
        json: { error: "Error al escribir el libro" },
      });
    else
      await route.fulfill({
        json: JSON.stringify({
          check_updates: false,
          alerts: { revision: 0, closing_time: "17:30", minimum: "1200" },
        }),
      });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Ajustes", exact: true });
  const section = (name: string) =>
    panel.getByRole("button", { name, exact: true }).click();
  await section("Restablecer");
  await section("Restablecer preferencias");
  await page
    .getByRole("dialog", { name: "¿Restablecer preferencias?" })
    .getByRole("button", { name: "Restablecer preferencias" })
    .click();
  await expect(
    panel.getByText(/No se ha confirmado el restablecimiento/),
  ).toBeVisible();
  await section("Recuperar equipo");
  await expect(
    panel.getByText("Preferencias del equipo recuperadas."),
  ).toBeVisible();
  await section("Apariencia");
  await panel.getByRole("combobox", { name: "Densidad del libro" }).click();
  await page.getByRole("option", { name: "Compacta", exact: true }).click();
  await section("Restablecer");
  await section("Reintentar pendientes");
  await page
    .getByRole("dialog", { name: "¿Reintentar pendientes?" })
    .getByRole("button", { name: "Reintentar pendientes" })
    .click();
  await expect(panel.getByText("Preferencias restablecidas.")).toBeVisible();
  await expect(page.locator(".app-shell")).toHaveClass(/compact/);
  expect(attempts).toBe(2);
  await section("Deshacer restablecimiento");
  await expect(panel.getByRole("alert")).toBeVisible();
  await section("Deshacer restablecimiento");
  await expect(panel.getByText("Preferencias recuperadas.")).toBeVisible();
  await expect(page.locator(".app-shell")).toHaveClass(/compact/);
  await section("Avisos");
  await expect(panel.locator('input[type="time"]')).toHaveValue("17:30");
});

test("el centro de revisión separa la consulta del libro y conserva la advertencia de copias", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({
      json: {
        ...preview(route.request().postDataJSON().query),
        backup_error: "Carpeta no disponible",
      },
    }),
  );
  let resolved = false;
  await page.route("**/bridge/review_items", (route) => {
    const { query } = route.request().postDataJSON();
    const item = {
      id: "1",
      date: today(),
      label: "Cuota",
      reasons: ["Sin categoría"],
    };
    if (resolved && query.from)
      return route.fulfill({
        json: [{ ...item, id: "3", label: "Pendiente" }],
      });
    return route.fulfill({
      json: query.from
        ? [item]
        : [item, { ...item, id: "2", label: "Venta anterior" }],
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Centro de revisión" }).click();
  const panel = page.getByRole("dialog", { name: "Centro de revisión" });
  await expect(panel.getByText("Venta anterior")).toBeVisible();
  await panel.getByText("Consulta actual").click();
  await expect(panel.getByText("Venta anterior")).toHaveCount(0);
  await expect(panel.getByText("Cuota")).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Revisar copias" }),
  ).toBeVisible();
  resolved = true;
  await panel.getByRole("button", { name: "Ver movimiento" }).click();
  await page
    .getByRole("button", { name: "Volver al centro de revisión" })
    .click();
  await expect(panel.getByText("Pendiente", { exact: true })).toBeVisible();
  await expect(panel.locator('[data-issue="3"]')).toBeFocused();
});

test("el presupuesto conserva ambos gastos al guardar un límite desde la vista original", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/monthly_budget", (route) =>
    route.fulfill({
      json: {
        revision: 0,
        items: [{ category: "Compras", cents: "12000" }],
        spent: { Compras: "8000" },
        original_spent: { Compras: "10000" },
      },
    }),
  );
  await page.route("**/bridge/mutate", (route) => route.fulfill({ json: "1" }));
  await page.goto("/");
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await panel
    .getByRole("button", { name: "Presupuestos", exact: true })
    .click();
  const row = panel.locator(".budget-row").filter({ hasText: "Compras" });
  await expect(row).toContainText("Gasto 80,00");
  await panel.getByText("Original", { exact: true }).click();
  await expect(row).toContainText("Gasto 100,00");
  await row.locator("input").fill("150");
  await panel
    .getByRole("button", { name: "Guardar cambios", exact: true })
    .click();
  await expect(panel.getByText("Cambios sin guardar")).toHaveCount(0);
  await panel.getByText("Corregida", { exact: true }).click();
  await expect(row).toContainText("Gasto 80,00");
  await expect(row.locator(".remaining")).toContainText("70,00");
});

test("los presupuestos siguen las categorías y conservan el límite sin guardar", async ({
  page,
}) => {
  let settings: CategorySettings = {
    revision: 1,
    items: [newCategory("Compras")],
    rules: [],
    limit_cents: "",
  };
  const saved: { items: unknown; revision: number }[] = [];
  const category = () => settings.items[0].name;
  const book = (query: Query) => ({
    ...preview(query),
    category_settings: settings,
    categories: [],
  });
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: book(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/mutate_and_get_book", (route) => {
    const { action, query } = route.request().postDataJSON();
    settings = { ...action.settings, revision: 2 };
    return route.fulfill({ json: book(query) });
  });
  await page.route("**/bridge/monthly_budget", (route) =>
    route.fulfill({
      json: {
        revision: 4,
        items: [{ category: category(), cents: "12000" }],
        spent: { [category()]: "8000" },
        original_spent: { [category()]: "8000" },
      },
    }),
  );
  await page.route("**/bridge/mutate", (route) => {
    saved.push(route.request().postDataJSON().action);
    return route.fulfill({ json: "5" });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Ajustes", exact: true });
  const budgets = panel.getByRole("button", { name: /^Presupuestos/ });
  await budgets.click();
  const rows = panel.locator(".budget-row");
  await rows.filter({ hasText: "Compras" }).locator("input").fill("150");

  await panel.getByRole("button", { name: /^Categorías/ }).click();
  await panel.getByRole("button", { name: "Editar Compras" }).click();
  await panel.getByLabel("Nombre de categoría").fill("Suministros");
  await panel.getByRole("button", { name: "Aplicar al borrador" }).click();
  await panel.getByRole("button", { name: "Nueva categoría" }).click();
  await panel.getByLabel("Nombre de categoría").fill("Limpieza");
  await panel.getByRole("button", { name: "Aplicar al borrador" }).click();
  await panel
    .getByRole("button", { name: "Guardar categorías y reglas" })
    .click();
  await expect(panel.getByText("Categorías y reglas guardadas.")).toBeVisible();

  await budgets.click();
  await expect(rows.filter({ hasText: "Limpieza" })).toBeVisible();
  await expect(rows.filter({ hasText: "Compras" })).toHaveCount(0);
  await expect(
    rows.filter({ hasText: "Suministros" }).locator("input"),
  ).toHaveValue("150");
  await panel
    .getByRole("button", { name: "Guardar cambios", exact: true })
    .click();
  await expect(panel.getByText("Presupuesto mensual guardado.")).toBeVisible();
  expect(saved).toMatchObject([
    { revision: 4, items: [{ category: "Suministros", cents: "15000" }] },
  ]);
});

test("el historial muestra ambos cambios y abre una versión fuera de la primera página", async ({
  page,
}) => {
  const prior = {
    id: "referencia",
    concept: "Comisión inicial",
    date: "2026-11-09",
    cents: "1000",
    kind: "expense",
    boxes: [],
    allocations: [],
    voided: false,
  };
  const entry = {
    ...prior,
    concept: "Comisión revisada",
    date: "2026-11-10",
    cents: "2500",
  };
  const original = {
    id: 12,
    entry_id: entry.id,
    occurred_at: "2026-11-10T12:00:00Z",
    action: "edición",
    before_json: JSON.stringify(prior),
    after_json: JSON.stringify(entry),
    affected_count: 1,
  };
  const restored = {
    ...original,
    id: 90,
    action: "recuperación de valores",
    context: { restored_from: 12, restored_side: "before" },
  };
  const reads: (number | null)[] = [];
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(query) }),
  );
  await page.route("**/bridge/history", (route) => {
    const { entry_id, before } = route.request().postDataJSON().query;
    if (entry_id) reads.push(before);
    return route.fulfill({
      json: {
        items: entry_id ? [before === 13 ? original : restored] : [restored],
        next_before: entry_id && before === null ? 90 : null,
        current: entry_id ? entry : null,
      },
    });
  });
  await page.setViewportSize({ width: 390, height: 620 });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Más acciones del libro" })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Historial del libro" })
    .press("Enter");
  const dialog = page.getByRole("dialog");
  const row = dialog.locator("article button");
  await expect(row).toContainText(/Fecha contable.+Importe/);
  await row.press("Enter");
  await expect(dialog.locator("#audit-detail-title")).toBeFocused();
  await expect(dialog.locator(".audit-impact")).toContainText(/−?[-−]15,00/);
  await dialog
    .getByRole("button", { name: "Ver cambio de origen" })
    .press("Enter");
  await expect(dialog.locator("#audit-detail-title")).toBeVisible();
  await expect(dialog.locator(".audit-detail-meta")).toContainText(
    "Movimiento editado",
  );
  expect(reads).toEqual([null, 13]);
  await dialog
    .getByRole("button", { name: "Volver al historial del libro" })
    .press("Enter");
  await expect(
    dialog.getByRole("button", { name: "Ver cambio de origen" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  expect(
    await dialog.evaluate((element) => element.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("restablecer solo el libro o solo el equipo respeta el otro ámbito", async ({
  page,
}) => {
  const writes: string[] = [];
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/mutate", (route) => {
    writes.push(route.request().postDataJSON().action.type);
    return route.fulfill({
      json: JSON.stringify({
        check_updates: false,
        alerts: { revision: 0, closing_time: "17:30", minimum: "1200" },
      }),
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Ajustes", exact: true });
  const click = (name: string) =>
    panel.getByRole("button", { name, exact: true }).click();
  const reset = async (scope: string, name: string) => {
    await panel.getByRole("radio", { name: scope }).check();
    await click(name);
    await page
      .getByRole("dialog", { name: "¿" + name + "?" })
      .getByRole("button", { name })
      .click();
  };
  await click("Apariencia");
  await panel.getByRole("combobox", { name: "Densidad del libro" }).click();
  await page.getByRole("option", { name: "Compacta", exact: true }).click();
  const shell = page.locator(".app-shell");
  await expect(shell).toHaveClass(/compact/);
  await click("Restablecer");
  await reset("Solo este equipo", "Restablecer equipo");
  await expect(shell).not.toHaveClass(/compact/);
  await click("Recuperar equipo");
  await expect(shell).toHaveClass(/compact/);
  expect(writes).toEqual([]);
  await reset("Solo este libro", "Restablecer preferencias");
  await expect(panel.getByText("Preferencias restablecidas.")).toBeVisible();
  await expect(shell).toHaveClass(/compact/);
  expect(writes).toEqual(["reset_preferences"]);
});
