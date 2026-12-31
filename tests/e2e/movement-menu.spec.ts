import { expect, test, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import { today } from "../../src/money";
import type { Action, EntryView } from "../../src/types";

async function ledger(
  page: Page,
  options: {
    closed?: boolean;
    privacy?: boolean;
    voided?: boolean;
    concept?: string;
  } = {},
) {
  const date = today();
  const writes: Action[] = [];
  const entries: EntryView[] = [
    "Panadería",
    options.concept ?? "Material",
    "Reparto",
  ].map((concept, index) => ({
    id: String(index + 1),
    date,
    kind: "expense",
    concept,
    cents: "1560",
    query_cents: "1560",
    category: "",
    notes: "",
    allocations: [],
    boxes: [],
    version: 1,
    position: index + 1,
    voided: !!options.voided && index === 1,
    allocated: false,
    pending: false,
    created_at: date,
    updated_at: date,
    balance_cents: String(10000 - (index + 1) * 1560),
  }));
  await page.addInitScript((privacy) => {
    localStorage.setItem("nexora.device.v1", JSON.stringify({ privacy }));
  }, !!options.privacy);
  await page.route(/\/bridge\/(get_book|mutate_and_get_book)$/, (route) => {
    const { query, action } = route.request().postDataJSON();
    if (action) writes.push(action);
    const book = preview(query);
    book.days = [
      {
        date,
        count: 3,
        opening_cents: "10000",
        closing_cents: "5320",
        income_cents: "0",
        outgoing_cents: "4680",
        adjustment_cents: "0",
      },
    ];
    book.entries = entries;
    if (options.closed) book.closed_days = { [date]: "closed" };
    return route.fulfill({ json: book });
  });
  await page.route("**/bridge/correction_links", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.goto("/");
  return writes;
}

test("el submenú sigue la fila, respeta los límites y devuelve el foco con el teclado", async ({
  page,
}) => {
  const writes = await ledger(page);
  const trigger = page.getByRole("button", { name: "Acciones Panadería" });
  const item = (name: string) =>
    page.getByRole("menuitem", { name, exact: true });
  await trigger.press("Enter");
  await expect(item("Ver detalle")).toBeFocused();
  await item("Insertar o mover").press("ArrowRight");
  await expect(item("Insertar antes")).toBeFocused();
  await expect(item("Subir")).toBeDisabled();
  await expect(item("Bajar")).toBeEnabled();
  await page.keyboard.press("ArrowLeft");
  await expect(item("Insertar o mover")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "Acciones Reparto" }).click();
  await expect(page.getByRole("menu")).toContainText("Reparto");
  await item("Insertar o mover").click();
  await expect(item("Bajar")).toBeDisabled();
  await item("Subir").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({
    type: "move_entry",
    id: "3",
    before_id: "2",
    after_id: null,
  });
});

test("en ventana estrecha se inserta sin superponer menús y se respeta la posición elegida", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 560 });
  const writes = await ledger(page);
  await page.getByRole("button", { name: "Acciones Material" }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toHaveCount(1);
  await expect(menu.getByText("Insertar o mover")).toHaveCount(0);
  expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await menu.getByRole("menuitem", { name: "Insertar después" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Después de Material");
  expect(writes).toEqual([]);
});

test("el menú, el detalle y la confirmación respetan los importes ocultos", async ({
  page,
}) => {
  const writes = await ledger(page, { privacy: true });
  const trigger = page.getByRole("button", { name: "Acciones Material" });
  for (const name of ["Ver detalle", "Anular movimiento"]) {
    await trigger.click();
    await expect(page.getByRole("menu")).toContainText("••••");
    await expect(page.getByRole("menu")).not.toContainText("€");
    await page.getByRole("menuitem", { name }).click();
    // The detail opens next to the list; the confirmation, on top.
    const dialog =
      name === "Ver detalle"
        ? page.getByRole("complementary", { name: "Detalle del movimiento" })
        : page.getByRole("dialog");
    await expect(dialog).toContainText("••••");
    await expect(dialog).not.toContainText("€");
    if (name === "Anular movimiento") {
      await expect(dialog).toContainText("El saldo aumentará");
      await expect(
        dialog.getByRole("button", { name: "Cancelar" }),
      ).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
  expect(writes).toEqual([]);
});

test("recuperar una salida anulada requiere confirmar cómo afecta al saldo", async ({
  page,
}) => {
  const writes = await ledger(page, { voided: true });
  const trigger = page.getByRole("button", { name: "Acciones Material" });
  const dialog = page.getByRole("dialog");
  for (const confirm of [false, true]) {
    await trigger.click();
    await expect(
      page.getByRole("menuitem", { name: "Editar movimiento" }),
    ).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Recuperar movimiento" }).click();
    await expect(dialog).toContainText("El saldo disminuirá");
    expect(writes).toEqual([]);
    await dialog
      .getByRole("button", {
        name: confirm ? "Recuperar movimiento" : "Cancelar",
      })
      .click();
    await expect(dialog).toHaveCount(0);
  }
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({
    type: "void_entry",
    id: "2",
    voided: false,
  });
});

test("en jornada cerrada se evita editar, mover y anular y se ofrece corregir", async ({
  page,
}) => {
  const writes = await ledger(page, { closed: true });
  await expect(
    page.getByRole("button", { name: "Reordenar Material" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Acciones Material" }).click();
  await expect(page.getByRole("menu")).toContainText("Jornada cerrada");
  await expect(
    page.getByRole("menuitem", { name: /Editar|Anular|Insertar/ }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Revisar corrección" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Corregir importe",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog.getByLabel("Importe correcto")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Detalle del movimiento" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Corregir importe" }),
  ).toBeFocused();
  expect(writes).toEqual([]);
});

test("una consulta filtrada permite insertar y explica por qué no se puede mover", async ({
  page,
}) => {
  await ledger(page);
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await search.fill("Material");
  await search.press("Enter");
  await expect(
    page.getByRole("button", { name: "Reordenar Material" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Acciones Material" }).click();
  await page.getByRole("menuitem", { name: "Insertar o mover" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Insertar antes" }),
  ).toBeEnabled();
  await expect(page.getByRole("menuitem", { name: "Subir" })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: "Bajar" })).toBeDisabled();
  await expect(
    page.getByText("Quita los filtros para cambiar el orden."),
  ).toBeVisible();
});

test("si falla la consulta de compensaciones se exige reintentar antes de corregir", async ({
  page,
}) => {
  const writes = await ledger(page, { closed: true });
  await page.route(
    "**/bridge/correction_links",
    (route) => route.fulfill({ status: 503, json: { error: "Sin conexión" } }),
    { times: 1 },
  );
  await page.getByRole("button", { name: "Acciones Material" }).click();
  await page.getByRole("menuitem", { name: "Revisar corrección" }).click();
  const detail = page.getByRole("dialog", { name: "Detalle del movimiento" });
  const correct = detail.getByRole("button", { name: "Corregir importe" });
  await expect(correct).toBeDisabled();
  await detail.getByRole("button", { name: "Reintentar", exact: true }).click();
  await expect(correct).toBeEnabled();
  expect(writes).toEqual([]);
});

test("un fallo al anular explica el error sin ofrecer deshacer ni repetir la operación", async ({
  page,
}) => {
  await ledger(page);
  let attempts = 0;
  await page.route("**/bridge/mutate_and_get_book", (route) => {
    attempts++;
    return route.fulfill({
      status: 409,
      json: { error: "El movimiento ha cambiado. Actualiza el libro." },
    });
  });
  await page.getByRole("button", { name: "Acciones Material" }).click();
  await page.getByRole("menuitem", { name: "Anular movimiento" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Anular movimiento" })
    .click();
  const message = page.locator("mat-snack-bar-container");
  await expect(message).toContainText("No se pudo anular el movimiento.");
  await expect(message).toContainText("Actualiza el libro.");
  await expect(message.getByRole("button", { name: "Deshacer" })).toHaveCount(
    0,
  );
  await message.getByRole("button", { name: "Cerrar" }).click();
  expect(attempts).toEqual(1);
});

test("un concepto largo deja visible el efecto en el saldo y se puede leer completo con teclado", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const writes = await ledger(page, {
    voided: true,
    concept: "Material de oficina ".repeat(24),
  });
  await page.getByRole("button", { name: /^Acciones Material/ }).click();
  await page.getByRole("menuitem", { name: "Recuperar movimiento" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await expect(dialog.getByText("El saldo disminuirá.")).toBeInViewport({
    ratio: 1,
  });
  await dialog
    .getByRole("button", { name: "Ver concepto completo" })
    .press("Enter");
  await expect(
    dialog.getByRole("button", { name: "Mostrar menos" }),
  ).toHaveAttribute("aria-expanded", "true");
  const region = dialog.getByRole("region", {
    name: "Movimiento y efecto en el saldo",
  });
  await region.press("End");
  await expect(dialog.getByText("El saldo disminuirá.")).toBeInViewport({
    ratio: 1,
  });
  await expect(
    dialog.getByRole("button", { name: "Recuperar movimiento" }),
  ).toBeInViewport({ ratio: 1 });
  expect(writes).toEqual([]);
});

const canceled = {
  id: "2",
  kind: "expense",
  concept: "Material",
  category: "Tienda",
  date: today(),
  closed: false,
  voided: true,
  cents: "1560",
  version: 3,
};
async function openVoided(page: Page) {
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Movimientos anulados" }).click();
  const dialog = page.getByRole("dialog", { name: "Movimientos anulados" });
  await expect(dialog.getByRole("textbox")).toBeFocused();
  return dialog;
}

test("los anulados se recuperan desde la fila y el detalle sin edición", async ({
  page,
}) => {
  const writes = await ledger(page, { voided: true });
  await page.getByRole("button", { name: "Recuperar Material" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("El saldo disminuirá");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Material", exact: true }).click();
  const detail = page.getByRole("complementary", {
    name: "Detalle del movimiento",
  });
  await detail.getByRole("button", { name: "Recuperar movimiento" }).click();
  await expect(dialog).toContainText("El saldo disminuirá");
  expect(writes).toEqual([]);
});

test("anulados mantiene privacidad, devuelve el foco y no permite recuperar una jornada cerrada", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const writes = await ledger(page, { privacy: true, voided: true });
  await page.route("**/bridge/voided_movements", (route) =>
    route.fulfill({
      json: {
        entries: [
          canceled,
          { ...canceled, id: "3", concept: "Reparto", closed: true },
        ],
        total: 2,
        offset: 0,
      },
    }),
  );
  const dialog = await openVoided(page);
  await expect(dialog).toContainText("Reabre la jornada");
  await expect(
    dialog.getByRole("button", { name: "Recuperar Reparto" }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Ver en el libro Reparto" }),
  ).toBeVisible();
  const button = dialog.getByRole("button", { name: "Recuperar Material" });
  await button.press("Enter");
  await expect(dialog.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await expect(dialog).toContainText("••••");
  await expect(dialog).not.toContainText("15,60");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("la búsqueda de anulados descarta respuestas antiguas, permite paginar y reintentar", async ({
  page,
}) => {
  await ledger(page);
  let count = 0;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/bridge/voided_movements", async (route) => {
    const { text, offset } = route.request().postDataJSON();
    if (++count === 1)
      return route.fulfill({
        status: 500,
        json: { error: "Sin acceso al libro" },
      });
    if (text === "viejo") await wait;
    return route.fulfill({
      json: {
        entries: [{ ...canceled, concept: text || "Página " + offset }],
        total: 21,
        offset,
      },
    });
  });
  const dialog = await openVoided(page);
  await dialog.getByRole("button", { name: "Reintentar" }).click();
  await expect(dialog).toContainText("Página 0");
  await dialog.getByRole("button", { name: "Página siguiente" }).click();
  await expect(dialog).toContainText("Página 20");
  const input = dialog.getByRole("textbox");
  await input.fill("viejo");
  await expect.poll(() => count).toBe(4);
  await input.fill("nuevo");
  await expect(dialog).toContainText("nuevo");
  const finished = page.waitForResponse((r) =>
    r.url().endsWith("/voided_movements"),
  );
  release();
  await finished;
  await expect(dialog).toContainText("nuevo");
  await expect(dialog).not.toContainText("viejo");
  await dialog.getByRole("button", { name: "Borrar búsqueda" }).click();
  await expect(dialog).toContainText("Página 0");
});

test("un conflicto obliga a revisar la versión vigente y no repite la escritura", async ({
  page,
}) => {
  await ledger(page);
  const versions: number[] = [];
  await page.route("**/bridge/voided_movements", (route) =>
    route.fulfill({
      json: {
        entries: [{ ...canceled, version: 3 + versions.length }],
        total: 1,
        offset: 0,
      },
    }),
  );
  await page.route("**/bridge/mutate_and_get_book", (route) => {
    versions.push(route.request().postDataJSON().action.version);
    return route.fulfill({
      status: 409,
      json: {
        error: { code: "CONFLICT", message: "El movimiento ha cambiado." },
      },
    });
  });
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.getByRole("button", { name: "Recuperar anulados" }).click();
  const dialog = page.getByRole("dialog");
  for (const version of [3, 4]) {
    await dialog.getByRole("button", { name: "Recuperar Material" }).click();
    await dialog.getByRole("button", { name: "Recuperar movimiento" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Recuperar movimiento" }),
    ).toHaveCount(0);
    expect(versions.at(-1)).toBe(version);
  }
  expect(versions).toEqual([3, 4]);
});

test("devolver desde el buscador de acciones bloquea un segundo intento tras un guardado confirmado", async ({
  page,
}) => {
  await ledger(page);
  let attempts = 0;
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/bridge/voided_movements", (route) =>
    route.fulfill({
      json: {
        entries: [{ ...canceled, kind: "other_income" }],
        total: 1,
        offset: 0,
      },
    }),
  );
  await page.route("**/bridge/mutate_and_get_book", async (route) => {
    ++attempts;
    await wait;
    return route.fulfill({
      status: 400,
      json: {
        error: {
          code: "WRITE_COMMITTED",
          message: "Fallo al volver a leer",
          committed: true,
        },
      },
    });
  });
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: /Todas las acciones/ }).click();
  const search = page.getByRole("textbox", { name: "¿Qué quieres hacer?" });
  await search.fill("devolver movimientos");
  await search.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Movimientos anulados" });
  await dialog.getByRole("button", { name: "Recuperar Material" }).click();
  await expect(dialog).toContainText("El saldo aumentará");
  await dialog
    .getByRole("button", { name: "Recuperar movimiento", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Recuperando…" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  finish();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Actualizar libro" }).click();
  await expect(
    page.getByRole("button", { name: "Actualizar libro" }),
  ).toHaveCount(0);
  expect(attempts).toBe(1);
});
