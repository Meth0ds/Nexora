import { expect, test } from "@playwright/test";
import { preview } from "../../src/preview";
import type { Query } from "../../src/types";

test("el concepto es obligatorio en entradas manuales y ajustes, y automático en recaudaciones", async ({
  page,
}) => {
  let writes = 0;
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/mutate_and_get_book", (route) => {
    writes++;
    return route.fulfill({
      json: preview(route.request().postDataJSON().query),
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Nueva entrada" });
  const concept = editor.getByRole("combobox", {
    name: "Concepto",
    exact: true,
  });
  const kind = editor.getByRole("combobox", { name: "Clase", exact: true });
  const save = editor.getByRole("button", { name: "Guardar", exact: true });
  await expect(concept).not.toHaveAttribute("aria-required", "true");
  await concept.fill("Aportación pendiente");
  await kind.click();
  await page.getByRole("option", { name: "Otra entrada", exact: true }).click();
  await expect(concept).toHaveAttribute("aria-required", "true");
  await expect(concept).toHaveValue("Aportación pendiente");
  const amount = editor.getByLabel("Importe", { exact: true });
  await amount.fill("5,00");
  await concept.fill("   ");
  await save.click();
  await expect(
    editor.getByText("Escribe un concepto para este movimiento."),
  ).toBeVisible();
  await expect(concept).toBeFocused();
  await expect(amount).toHaveValue("5,00");
  expect(writes).toBe(0);
  await concept.fill("  Aportación confirmada  ");
  const manual = page.waitForRequest("**/bridge/mutate_and_get_book");
  await save.click();
  expect((await manual).postDataJSON().action.entry).toMatchObject({
    kind: "other_income",
    concept: "Aportación confirmada",
  });
  await expect(editor).toHaveCount(0);

  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  await editor.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await editor.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
  await editor.getByLabel("Importe Caja 1").fill("3");
  await editor.getByLabel("Importe Caja 2").fill("2");
  const collection = page.waitForRequest("**/bridge/mutate_and_get_book");
  await save.click();
  expect((await collection).postDataJSON().action.entry).toMatchObject({
    kind: "collection",
    concept: "Caja 1 + Caja 2",
  });
  await expect(editor).toHaveCount(0);

  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Ajustar el fondo" }).click();
  const adjustment = page.getByRole("dialog", { name: "Ajustar el fondo" });
  const adjustmentConcept = adjustment.getByRole("combobox", {
    name: "Concepto",
  });
  await expect(adjustmentConcept).toHaveAttribute("aria-required", "true");
  await adjustment.getByLabel("Importe", { exact: true }).fill("1,00");
  await adjustment
    .getByRole("button", { name: "Guardar", exact: true })
    .click();
  await expect(adjustmentConcept).toBeFocused();
  await expect(
    adjustment.getByText("Escribe un concepto para este movimiento."),
  ).toBeVisible();
  expect(writes).toBe(2);
});

test("al reducir un reparto conserva el importe de la caja y permite situarlo en un día fuera de la vista", async ({
  page,
}) => {
  const target = "2025-01-09";
  await page.route("**/bridge/get_book", (route) => {
    const q: Query = route.request().postDataJSON().query;
    const book = preview(q);
    book.settings!.opening_date = "2025-01-01";
    if (q.from === target && q.to === target && !q.boxes.length) {
      book.entries = [
        {
          id: "anchor",
          date: target,
          position: 1,
          kind: "expense",
          concept: "Compra anterior",
          cents: "100",
          balance_cents: "-100",
          query_cents: "100",
          boxes: [],
          allocations: [],
          voided: false,
          pending: false,
          allocated: false,
          version: 1,
          created_at: "",
          updated_at: "",
          notes: "",
          category: "",
        },
      ];
    }
    return route.fulfill({ json: book });
  });
  await page.route("**/bridge/mutate_and_get_book", (route) => {
    const { query } = route.request().postDataJSON();
    return route.fulfill({
      json: {
        ...preview(query),
        saved_id: "sale",
        saved_balance_cents: "3000",
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page
    .locator(".filter-boxes")
    .getByText("Caja 2", { exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Quitar filtro Caja 2" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Nueva entrada" });
  await editor.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await editor.getByLabel("Importe", { exact: true }).fill("100");
  await editor.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
  await editor.getByLabel("Importe Caja 1").fill("30");
  await editor.getByLabel("Importe Caja 2").fill("70");
  await editor.getByRole("checkbox", { name: "Caja 2", exact: true }).uncheck();
  await expect(editor.getByLabel("Importe", { exact: true })).toHaveValue(
    /^30(?:,00)?$/,
  );
  await editor.getByLabel("Fecha", { exact: true }).fill(target);
  await editor
    .getByRole("button", { name: "Categoría, notas y posición" })
    .click();
  await editor.getByRole("combobox", { name: "Posición", exact: true }).click();
  await page.getByRole("option", { name: "Antes de Compra anterior" }).click();
  const saved = page.waitForRequest("**/bridge/mutate_and_get_book");
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  expect((await saved).postDataJSON().action).toMatchObject({
    before_id: "anchor",
    entry: {
      cents: "3000",
      boxes: ["1"],
      allocations: [{ box_id: "1", cents: "3000" }],
    },
  });
});

test("quitar dos filtros con una lectura pendiente conserva ambas retiradas", async ({
  page,
}) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delay = false;
  await page.route("**/bridge/get_book", async (route) => {
    const query: Query = route.request().postDataJSON().query;
    if (delay && query.boxes.length === 1) await pending;
    await route.fulfill({ json: preview(query) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  for (const name of ["Caja 1", "Caja 2"]) {
    await page
      .locator(".filter-boxes")
      .getByText(name, { exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Quitar filtro " + name }),
    ).toBeVisible();
  }
  delay = true;
  try {
    await page.getByRole("button", { name: "Quitar filtro Caja 1" }).click();
    await page.getByRole("button", { name: "Quitar filtro Caja 2" }).click();
  } finally {
    release();
  }
  await expect(
    page.getByRole("button", { name: /Quitar filtro Caja/ }),
  ).toHaveCount(0);
});
