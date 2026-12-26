import { expect, test, type Page } from "@playwright/test";
import { monthRange, today } from "../../src/money";
import { emptyQueryFields, movement } from "./reveal-fixture";
import { preview } from "../../src/preview";
import type { EntryView, LedgerPage, Query } from "../../src/types";

const settled = () => ({ timeout: 3000 });

async function mockBook(page: Page, count: number) {
  const date = today();
  const book = preview({ ...monthRange(), ...emptyQueryFields });
  const entries = Array.from({ length: count }, (_, i) =>
    movement(date, i + 1),
  );
  const read = (query: Query) => {
    const visible = entries.filter(
      (row) => !query.text || row.concept.includes(query.text),
    );
    return {
      ...book,
      query,
      entries: visible,
      days: [
        {
          date,
          count: visible.length,
          opening_cents: "0",
          closing_cents: String(entries.length * 100),
          income_cents: String(entries.length * 100),
          outgoing_cents: "0",
          adjustment_cents: "0",
        },
      ],
    };
  };
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: read(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/mutate_and_get_book", (route) => {
    const { action, query } = route.request().postDataJSON();
    const saved = {
      ...movement(date, entries.length + 1),
      ...action.entry,
      id: `saved-${entries.length + 1}`,
    };
    entries.push(saved);
    return route.fulfill({ json: { ...read(query), saved_id: saved.id } });
  });
}

async function fill(page: Page, concept: string) {
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Importe", exact: true })
    .fill("5,00");
  await dialog
    .getByRole("combobox", { name: "Concepto", exact: true })
    .fill(concept);
  return dialog;
}

const openExpense = async (page: Page) => {
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  await page.keyboard.press(mac ? "Meta+Shift+s" : "Alt+s");
};
const scrollTop = (page: Page) =>
  page.locator(".ledger-scroll").evaluate((el) => el.scrollTop);

// 60 rows render directly; 400 use the virtual window, where the new row is not mounted.
for (const count of [60, 400]) {
  test(`al guardar, la lista de ${count} movimientos se desplaza hasta el nuevo`, async ({
    page,
  }) => {
    await mockBook(page, count);
    await page.goto("/");
    await expect(page.locator("#entry-row-1")).toBeInViewport();
    await openExpense(page);
    const dialog = await fill(page, "Movimiento recién guardado");
    await dialog.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(`#entry-saved-${count + 1}`)).toBeInViewport({
      ratio: 0.98,
      ...settled(),
    });
  });
}

test("Guardar y añadir otra muestra cada movimiento sin quitar el foco del formulario ni volver atrás al cerrar", async ({
  page,
}) => {
  await mockBook(page, 60);
  await page.goto("/");
  await expect(page.locator("#entry-row-1")).toBeInViewport();
  await openExpense(page);
  const dialog = await fill(page, "Primero");
  await dialog.getByRole("button", { name: "Guardar y añadir otra" }).click();
  const saved = page.locator("#entry-saved-61");
  await expect(saved).toBeInViewport({ ratio: 0.98, ...settled() });
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await dialog
    .getByRole("button", { name: "Cerrar", exact: false })
    .first()
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(saved).toBeInViewport({ ratio: 0.98 });
});

test("guardar fuera de la consulta conserva la posición de lectura", async ({
  page,
}) => {
  await mockBook(page, 60);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Buscar movimientos" }).fill("Fila");
  await expect(page.locator(".movement-row")).toHaveCount(60);
  await page.locator(".ledger-scroll").evaluate((el) => (el.scrollTop = 400));
  const before = await scrollTop(page);
  await openExpense(page);
  const dialog = await fill(page, "No coincide");
  await dialog.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Ver movimiento" }),
  ).toBeVisible();
  expect(Math.abs((await scrollTop(page)) - before)).toBeLessThan(3);
});

test("en el registro paginado abre el bloque del movimiento guardado", async ({
  page,
}) => {
  const date = today();
  const view = "924fa117-3958-4b54-a502-47c678d2dddc";
  let total = 400;
  const block = (index: number): LedgerPage => {
    const size = Math.min(200, total - index * 200);
    const entries: EntryView[] = Array.from({ length: size }, (_, i) =>
      movement(date, index * 200 + i + 1),
    );
    return {
      cursor: { view, page: index },
      start: index * 200,
      entries,
      has_previous: index > 0,
      has_next: (index + 1) * 200 < total,
    };
  };
  const open = (query: Query) => {
    const summary = preview(query);
    summary.entries = [];
    summary.days = [
      {
        date,
        count: total,
        opening_cents: "0",
        closing_cents: String(total * 100),
        income_cents: String(total * 100),
        outgoing_cents: "0",
        adjustment_cents: "0",
      },
    ];
    return { view, summary, page: block(0), movement_count: total };
  };
  await page.route("**/bridge/open_ledger", (route) =>
    route.fulfill({ json: open(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/mutate_and_open_ledger", (route) => {
    total = 401;
    const result = open(route.request().postDataJSON().query);
    return route.fulfill({
      json: { ...result, summary: { ...result.summary, saved_id: "row-401" } },
    });
  });
  await page.route("**/bridge/ledger_page", (route) =>
    route.fulfill({ json: { ...block(2), focus_id: "row-401" } }),
  );
  await page.goto("/?ledger=paged");
  await expect(page.locator("#entry-row-1")).toBeVisible();
  await openExpense(page);
  const dialog = await fill(page, "Último");
  await dialog.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("#entry-row-401")).toBeInViewport({
    ratio: 0.98,
    ...settled(),
  });
  await expect(
    page.getByRole("button", { name: "Ver movimiento" }),
  ).toHaveCount(0);
});
