import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { test } from "./isolated-book";
import { monthRange, today } from "../../src/money";
import type { Entry } from "../../src/types";

test("el historial encuentra el concepto anterior y recupera solo el importe tras una lectura fallida", async ({
  page,
  request,
  isolatedBridge,
}, info) => {
  const command = async (name: string, data: unknown) => {
    const response = await request.post(`${isolatedBridge}/${name}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const date = today();
  const backupDir = await command("default_backup_dir", {});
  await command("mutate", {
    action: {
      type: "initialize",
      settings: {
        business: "Historial de prueba",
        opening_date: date,
        opening_cents: "10000",
        backup_dir: backupDir,
        retention: 2,
        check_updates: false,
      },
      boxes: [1, 2, 3, 10, 11].map((number) => ({
        id: String(number),
        name: "Caja " + number,
        active: true,
      })),
      confirm_zero: false,
    },
  });
  const save = (entry: Entry) =>
    command("mutate", {
      action: { type: "save_entry", entry, before_id: null, after_id: null },
    });
  const entry: Entry = {
    id: "",
    date,
    kind: "expense",
    concept: "Comisión inicial",
    cents: "1000",
    category: "",
    notes: "",
    boxes: [],
    allocations: [],
    allocated: false,
    version: 0,
    voided: false,
    position: 0,
    created_at: "",
    updated_at: "",
  };
  const id = await save(entry);
  await save({
    ...entry,
    id,
    version: 1,
    concept: "Comisión revisada",
    cents: "2500",
    notes: "Conservar la nota",
  });
  let writes = 0;
  let failPreview = true;
  let failRefresh = false;
  await page.route("**/bridge/**", async (route) => {
    const command = new URL(route.request().url()).pathname.split("/").at(-1);
    if (command === "preview_history_recovery" && failPreview) {
      failPreview = false;
      await route.fulfill({
        status: 400,
        json: { error: "No se pudo preparar la revisión." },
      });
      return;
    }
    if (command === "get_book" && failRefresh) {
      failRefresh = false;
      await route.fulfill({
        status: 503,
        json: { error: "Lectura temporalmente no disponible." },
      });
      return;
    }
    const response = await route.fetch({ url: isolatedBridge + "/" + command });
    if (command === "mutate_and_get_book" && response.ok()) {
      writes++;
      failRefresh = true;
      await route.fulfill({
        status: 400,
        json: {
          error: {
            code: "WRITE_COMMITTED",
            message: "Fallo temporal de lectura",
            committed: true,
          },
        },
      });
    } else await route.fulfill({ response });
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
  const search = dialog.getByLabel("Buscar por concepto");
  await search.fill("comision inicial");
  await dialog.getByRole("combobox", { name: "Tipo de cambio" }).click();
  await page.getByRole("option", { name: "Edición", exact: true }).click();
  await expect(dialog.locator("article")).toHaveCount(1);
  await dialog
    .getByRole("button", { name: /Movimiento editado/ })
    .press("Enter");
  await dialog
    .getByRole("button", { name: "Historial del movimiento" })
    .press("Enter");
  await expect(
    dialog.getByRole("heading", { name: "Historial del movimiento" }),
  ).toBeFocused();
  await dialog
    .getByRole("button", { name: /Recuperar valores anteriores/ })
    .press("Enter");
  await expect(
    dialog.getByRole("region", { name: "Versión elegida" }),
  ).toContainText("Versión anterior al cambio");
  const amount = dialog.getByRole("checkbox", { name: "Importe", exact: true });
  const amountChoice = dialog.locator(".audit-field").filter({
    has: page.getByRole("checkbox", { name: "Importe", exact: true }),
  });
  await expect(amountChoice).toContainText("Valor actual");
  await expect(amountChoice).toContainText("25,00 €");
  await expect(amountChoice).toContainText("Versión elegida");
  await expect(amountChoice).toContainText("10,00 €");
  await expect(amount).toHaveAccessibleDescription(
    /Valor actual\s*25,00 €.*Versión elegida\s*10,00 €/s,
  );
  const inspect = dialog.getByRole("button", { name: "Revisar recuperación" });
  await expect(inspect).toBeDisabled();
  const concept = dialog.getByRole("checkbox", {
    name: "Concepto",
    exact: true,
  });
  await concept.press("Space");
  await inspect.press("Enter");
  await expect(dialog.locator("#audit-recovery-error")).toBeFocused();
  await expect(dialog.getByRole("alert")).toContainText(
    "No se pudo preparar la revisión",
  );
  await expect(concept).toBeChecked();
  await inspect.press("Enter");
  await expect(
    dialog.getByText("El saldo se mantiene", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(concept).toBeFocused();
  await expect(concept).toBeChecked();
  await concept.press("Space");
  await amount.press("Space");
  await expect(inspect).toBeInViewport({ ratio: 0.98 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog.screenshot({
    path: info.outputPath("recuperar-valores-1440.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 620 });
  await inspect.press("Enter");
  await expect(
    dialog.getByRole("heading", { name: "Así quedará el movimiento" }),
  ).toBeFocused();
  await expect(dialog.getByText("15,00 €", { exact: true })).toBeVisible();
  await dialog
    .getByRole("button", { name: "Confirmar recuperación" })
    .press("Enter");
  const refresh = dialog.getByRole("button", { name: "Actualizar libro" });
  await expect(refresh).toBeFocused();
  await refresh.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("Vuelve a intentarlo.");
  await expect(refresh).toBeFocused({ timeout: 3000 });
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByText(
      "Valores recuperados. El cambio está registrado en el historial.",
    ),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /Valores recuperados/ }),
  ).toBeVisible();
  expect(writes).toBe(1);
  const history = await command("history", { query: { entry_id: id } });
  expect(history.current).toMatchObject({
    cents: "1000",
    concept: "Comisión revisada",
    notes: "Conservar la nota",
  });
  await dialog
    .getByRole("button", { name: "Volver al historial del libro" })
    .press("Enter");
  await expect(search).toHaveValue("comision inicial");
  await expect(
    dialog.getByRole("button", { name: "Historial del movimiento" }),
  ).toBeFocused();
  await dialog
    .getByRole("button", { name: "Historial del movimiento" })
    .press("Enter");
  await dialog.getByRole("button", { name: "Ver en el libro" }).press("Enter");
  await expect(page.locator(`#entry-${id} .concept-button`)).toBeFocused();
});

test("el registro paginado muestra los días vacíos y el historial conserva la consulta al saltar de bloque", async ({
  page,
  request,
  isolatedBridge,
}) => {
  const command = async (name: string, data: unknown) => {
    const response = await request.post(`${isolatedBridge}/${name}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const opening = "2024-01-01";
  await command("mutate", {
    action: {
      type: "initialize",
      settings: {
        business: "Libro paginado",
        opening_date: opening,
        opening_cents: "10000",
        backup_dir: await command("default_backup_dir", {}),
        retention: 2,
        check_updates: false,
      },
      boxes: [1, 2, 3, 10, 11].map((number) => ({
        id: String(number),
        name: "Caja " + number,
        active: true,
      })),
      confirm_zero: false,
    },
  });
  const save = (date: string, concept: string) =>
    command("mutate", {
      action: {
        type: "save_entry",
        before_id: null,
        after_id: null,
        entry: {
          id: "",
          date,
          concept,
          kind: "expense",
          cents: "100",
          category: "",
          notes: "",
          boxes: [],
          allocations: [],
          allocated: false,
          voided: false,
          version: 0,
          position: 0,
          created_at: "",
          updated_at: "",
        },
      },
    });
  const first = await save("2024-01-03", "Taller del primer trimestre");
  const last = await save("2024-08-03", "Taller de agosto");
  const excluded = await save("2024-08-04", "Proveedor de agosto");
  const openings: unknown[] = [];
  await page.route("**/bridge/**", async (route) => {
    const command = new URL(route.request().url()).pathname.split("/").at(-1);
    if (command === "open_ledger")
      openings.push(route.request().postDataJSON().query);
    await route.fulfill({
      response: await route.fetch({ url: isolatedBridge + "/" + command }),
    });
  });
  await page.goto("/?ledger=paged");
  const period = page.getByRole("combobox", { name: "Periodo", exact: true });
  await period.click();
  await page.getByRole("option", { name: "Todo el historial" }).click();
  // The newest block opens first. Start the forward navigation in January.
  await expect(page.locator(`#entry-${excluded}`)).toBeVisible();
  await page
    .getByRole("button", { name: /Más recientes primero.*Invertir orden/ })
    .click();
  await expect(page.locator(`#entry-${first}`)).toBeVisible();
  await page.getByRole("button", { name: "Opciones de visualización" }).click();
  await page
    .getByRole("menuitem", { name: "Mostrar días sin actividad" })
    .click();
  const pages = page.getByRole("navigation", {
    name: "Navegar por el histórico",
  });
  await expect(page.locator("[data-day='2024-01-01']")).toBeVisible();
  await pages.getByRole("button", { name: "Siguiente", exact: true }).click();
  await expect(page.locator(`#entry-${first}`)).toBeVisible();
  await pages.getByRole("button", { name: "Siguiente", exact: true }).click();
  await expect(pages).toContainText("Sin movimientos en estas fechas");
  await expect(page.locator("[data-day='2024-02-01']")).toHaveCount(1);
  await pages.getByRole("button", { name: "Ir a fecha", exact: true }).click();
  const jumpDate = page.getByRole("textbox", { name: "Fecha del movimiento" });
  await expect(jumpDate).toBeFocused();
  await jumpDate.fill("03/08/2024");
  await page
    .getByRole("button", { name: "Ir a la fecha", exact: true })
    .click();
  await expect(page.locator(`#entry-${last} .concept-button`)).toBeFocused();
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  const filtered = page.waitForResponse(
    (response) =>
      response.url().endsWith("/open_ledger") &&
      response.request().postDataJSON().query.text === "Taller",
  );
  await search.fill("Taller");
  await filtered;
  await expect(page.locator("[data-day='2024-01-01']")).toBeVisible();
  const reveal = async (concept: string) => {
    await page.getByRole("button", { name: "Más acciones del libro" }).click();
    await page.getByRole("menuitem", { name: "Historial del libro" }).click();
    const history = page.getByRole("dialog");
    const event = history.locator("article").filter({ hasText: concept });
    await event.getByRole("button").click();
    await history
      .getByRole("button", { name: "Historial del movimiento" })
      .click();
    await history.getByRole("button", { name: "Ver en el libro" }).click();
  };
  const before = openings.length;
  await reveal("Taller de agosto");
  await expect(page.locator(`#entry-${last} .concept-button`)).toBeFocused();
  await expect(search).toHaveValue("Taller");
  await expect(period).toContainText("Todo el historial");
  expect(openings).toHaveLength(before);
  await reveal("Proveedor de agosto");
  await expect(
    page.locator(`#entry-${excluded} .concept-button`),
  ).toBeFocused();
  expect(openings.at(-1)).toMatchObject({
    from: "2024-08-04",
    to: "2024-08-04",
    text: "",
  });
});

test("una escritura confirmada con lectura fallida nunca se repite al recuperar la vista", async ({
  page,
  request,
  isolatedBridge,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  const concept =
    "Guardado confirmado con recuperación de lectura " + randomUUID();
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
  const initial = await (
    await request.post(isolatedBridge + "/get_book", { data: { query } })
  ).json();
  if (!initial.settings) {
    const directory = await (
      await request.post(isolatedBridge + "/default_backup_dir", {
        data: {},
      })
    ).json();
    const setup = await request.post(isolatedBridge + "/mutate", {
      data: {
        action: {
          type: "initialize",
          settings: {
            business: "Recuperación de lectura",
            opening_date: query.from,
            opening_cents: "0",
            backup_dir: directory,
            retention: 30,
            check_updates: false,
          },
          boxes: [1, 2, 3, 10, 11].map((n) => ({
            id: String(n),
            name: "Caja " + n,
            active: true,
          })),
          confirm_zero: true,
        },
      },
    });
    expect(setup.ok(), await setup.text()).toBe(true);
  }
  await page.route("**/bridge/**", async (route) => {
    const command = new URL(route.request().url()).pathname.split("/").at(-1);
    const response = await route.fetch({ url: isolatedBridge + "/" + command });
    await route.fulfill({ response });
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Nueva salida" });
  await form
    .getByRole("combobox", { name: "Concepto", exact: true })
    .fill(concept);
  await form.getByLabel("Importe", { exact: true }).fill("1,00");
  await form
    .getByRole("button", { name: "Categoría, notas y posición" })
    .click();
  const notes = form.getByLabel("Observaciones", { exact: true });
  await notes.fill("Nota al guardar");
  await notes.scrollIntoViewIfNeeded();
  let releaseWrite!: () => void;
  const pendingWrite = new Promise<void>((resolve) => (releaseWrite = resolve));
  let writes = 0;
  await page.route("**/bridge/mutate_and_get_book", async (route) => {
    writes++;
    const result = await route.fetch({
      url: isolatedBridge + "/mutate_and_get_book",
    });
    const responseBody = await result.text();
    if (!result.ok()) {
      const evidence = {
        action: route.request().postDataJSON(),
        status: result.status(),
        response: responseBody,
        initialSettings: initial.settings,
      };
      await testInfo.attach("write-failure", {
        body: JSON.stringify(evidence, null, 2),
        contentType: "application/json",
      });
    }
    expect(result.ok(), responseBody).toBe(true);
    await pendingWrite;
    await route.fulfill({
      status: 400,
      json: {
        error:
          "NEXORA_WRITE_COMMITTED:Error de lectura simulado después de guardar",
      },
    });
  });
  const writing = page.waitForRequest("**/bridge/mutate_and_get_book");
  await form.getByRole("button", { name: "Guardar", exact: true }).click();
  try {
    await writing;
    await expect(form.locator(".entry-fields")).toHaveAttribute("inert", "");
    const acceptsFocusWhileSaving = await notes.evaluate((field) => {
      (field as HTMLElement).focus();
      return document.activeElement === field;
    });
    expect(acceptsFocusWhileSaving).toBe(false);
  } finally {
    releaseWrite();
  }
  await expect(form.getByRole("alert")).toContainText(
    "El cambio se ha guardado",
  );
  const refresh = form.getByRole("button", {
    name: "Actualizar libro",
    exact: true,
  });
  await expect(refresh).toBeFocused({ timeout: 3000 });
  await expect(refresh).toBeInViewport({ ratio: 0.98 });
  await expect(
    form.getByRole("button", { name: "Guardar", exact: true }),
  ).toBeDisabled();
  await page.route(
    "**/bridge/get_book",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: "Lectura temporalmente no disponible" },
      }),
    { times: 1 },
  );
  await refresh.press("Enter");
  await expect(form.getByRole("alert")).toContainText("vuelve a intentarlo");
  await expect(refresh).toBeFocused();
  await refresh.press("Enter");
  await expect(form).not.toBeVisible();
  await expect(
    page.locator(".movement-row").filter({
      has: page.getByRole("button", {
        name: concept,
        exact: true,
      }),
    }),
  ).toHaveCount(1);
  expect(writes).toBe(1);
});

test("registra diez salidas seguidas con teclado y conserva fecha, foco y saldo", async ({
  page,
  isolatedBridge,
}) => {
  await page.route("**/bridge/**", async (route) => {
    const command = new URL(route.request().url()).pathname.split("/").at(-1);
    const response = await route.fetch({ url: isolatedBridge + "/" + command });
    await route.fulfill({ response });
  });
  await page.goto("/");
  await page.getByLabel("Nombre del negocio").fill("Caja de prueba");
  await page.getByRole("button", { name: "Continuar" }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Tus cajas de venta" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Continuar" }).press("Enter");
  await page.getByLabel("Efectivo inicial (€)").fill("100");
  await page.getByRole("button", { name: "Continuar" }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Protege tu información" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Abrir mi libro" }).press("Enter");
  await page
    .getByRole("button", { name: "Salida", exact: true })
    .press("Enter");
  const editor = page.getByRole("dialog", { name: "Nueva salida" });
  const amount = editor.getByLabel("Importe", { exact: true });
  const concept = editor.getByRole("combobox", {
    name: "Concepto",
    exact: true,
  });
  const save = editor.getByRole("button", { name: "Guardar", exact: true });
  const saveAnother = editor.getByRole("button", {
    name: "Guardar y añadir otra",
    exact: true,
  });
  const conceptError = editor.getByText(
    "Escribe un concepto para este movimiento.",
  );
  await expect(concept).toHaveAttribute("aria-required", "true");
  for (let i = 1; i <= 10; i++) {
    await expect(editor.getByLabel("Fecha", { exact: true })).toHaveValue(
      today().split("-").reverse().join("/"),
    );
    await amount.fill("1,25");
    if (i <= 2) {
      if (i === 2) {
        await editor
          .getByRole("combobox", { name: "Clase", exact: true })
          .click();
        await page
          .getByRole("option", { name: "Otra salida", exact: true })
          .click();
        await concept.fill("   ");
      }
      await (i === 1 ? save : saveAnother).press("Enter");
      await expect(conceptError).toBeVisible();
      await expect(concept).toBeFocused();
      await expect(amount).toHaveValue("1,25");
    }
    await concept.fill("Salida diaria " + i);
    await (i === 10 ? save : saveAnother).press("Enter");
    if (i < 10) {
      await expect(amount).toHaveValue("");
      await expect(amount).toBeFocused();
      await expect(concept).toHaveValue("");
      if (i === 1) {
        await concept.focus();
        await amount.focus();
      }
      await expect(conceptError).not.toBeVisible();
    }
  }
  await expect(editor).toHaveCount(0);
  await expect(page.locator(".movement-row")).toHaveCount(10);
  await expect(page.getByTestId("closing-balance")).toHaveText("87,50 €");

  await page
    .getByRole("button", { name: "Salida diaria 10", exact: true })
    .click();
  const edit = page.getByRole("dialog", { name: "Editar movimiento" });
  const editedConcept = edit.getByRole("combobox", {
    name: "Concepto",
    exact: true,
  });
  await expect(editedConcept).toHaveAttribute("aria-required", "true");
  await editedConcept.fill("");
  await edit.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(
    edit.getByText("Escribe un concepto para este movimiento."),
  ).toBeVisible();
  await expect(editedConcept).toBeFocused();
  await editedConcept.fill("Salida corregida");
  await edit.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(edit).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Salida corregida", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("closing-balance")).toHaveText("87,50 €");
});
