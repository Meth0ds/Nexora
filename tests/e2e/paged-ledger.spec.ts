import { expect, test } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";
import type { EntryView, LedgerPage, Query } from "../../src/types";

test("el registro paginado salta a la última fila sin perder las selecciones de otros bloques", async ({
  page,
}) => {
  const view = "924fa117-3958-4b54-a502-47c678d2dddc";
  const { from } = monthRange();
  const total = 500_000;
  const entry = (index: number): EntryView => ({
    id: `paged-${index}`,
    date: from,
    position: index,
    kind: "other_income",
    concept: `Movimiento ${index}`,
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
    balance_cents: String(index * 100),
    query_cents: "100",
    pending: false,
  });
  const resultPage = (index: number): LedgerPage => ({
    cursor: { view, page: index },
    start: index * 200,
    entries: Array.from({ length: 200 }, (_, row) =>
      entry(index * 200 + row + 1),
    ),
    has_previous: index > 0,
    has_next: index < 2499,
  });

  await page.route("**/bridge/open_ledger", (route) => {
    const { query } = route.request().postDataJSON() as { query: Query };
    const summary = preview(query);
    summary.entries = [];
    summary.days = [
      {
        date: from,
        count: total,
        opening_cents: "0",
        closing_cents: "50000000",
        income_cents: "50000000",
        outgoing_cents: "0",
        adjustment_cents: "0",
      },
    ];
    return route.fulfill({
      json: { view, summary, page: resultPage(0), movement_count: total },
    });
  });
  const targets: string[] = [];
  await page.route("**/bridge/ledger_page", (route) => {
    const { target } = route.request().postDataJSON();
    targets.push(target.type);
    return route.fulfill({
      json: resultPage(target.type === "last" ? 2499 : target.cursor.page + 1),
    });
  });
  let selected = false;
  await page.route("**/bridge/update_ledger_selection", (route) => {
    const { change, pageIds } = route.request().postDataJSON();
    if (change.type === "toggle") selected = !selected;
    return route.fulfill({
      json: {
        version: view,
        total: selected ? 1 : 0,
        outside: 0,
        marked: selected && pageIds.includes("paged-1") ? ["paged-1"] : [],
        by_day: selected ? { [from]: 1 } : {},
        totals: null,
      },
    });
  });
  await page.route("**/bridge/ledger_entry", (route) =>
    route.fulfill({
      json: { ...entry(500_000), notes: "Nota completa recuperada del libro" },
    }),
  );

  await page.goto("/?ledger=paged");
  await expect(page.locator("#entry-paged-1")).toBeVisible();
  await expect(page.locator(".ledger-pages-range")).toHaveText(
    "1–200 de 500000",
  );
  await page.locator("#entry-paged-1").getByRole("checkbox").check();
  await page.getByRole("button", { name: "Siguiente", exact: true }).click();
  await expect(page.locator("#entry-paged-201 .concept-button")).toBeFocused();
  await expect(page.locator(".selection-info")).toContainText("1 seleccionado");
  await page.getByRole("button", { name: "Ir al último movimiento" }).click();
  const last = page.locator("#entry-paged-500000 .concept-button");
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
  expect(await page.locator(".movement-row").count()).toBeLessThan(120);
  expect(
    await page
      .locator(".ledger-scroll")
      .evaluate((element) => element.scrollHeight),
  ).toBeLessThan(30_000);
  await last.click();
  const dialogue = page.getByRole("dialog", { name: "Editar movimiento" });
  await expect(dialogue.getByLabel("Observaciones")).toHaveValue(
    "Nota completa recuperada del libro",
  );
  expect(targets).toEqual(["next", "last"]);
});

test("Mayús + clic marca el tramo en una petición y un fallo no lo deja a medias", async ({
  page,
}) => {
  const view = "924fa117-3958-4b54-a502-47c678d2dddc";
  const { from } = monthRange();
  const entries = Array.from({ length: 12 }, (_, index): EntryView => ({
    id: `run-${index + 1}`,
    date: from,
    position: index + 1,
    kind: "other_income",
    concept: `Movimiento ${index + 1}`,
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
    balance_cents: String((index + 1) * 100),
    query_cents: "100",
    pending: false,
  }));
  await page.route("**/bridge/open_ledger", (route) => {
    const { query } = route.request().postDataJSON() as { query: Query };
    const summary = preview(query);
    summary.entries = [];
    summary.days = [
      {
        date: from,
        count: entries.length,
        opening_cents: "0",
        closing_cents: "1200",
        income_cents: "1200",
        outgoing_cents: "0",
        adjustment_cents: "0",
      },
    ];
    return route.fulfill({
      json: {
        view,
        summary,
        page: {
          cursor: { view, page: 0 },
          start: 0,
          entries,
          has_previous: false,
          has_next: false,
        } satisfies LedgerPage,
        movement_count: entries.length,
      },
    });
  });
  const marked = new Set<string>();
  const changes: string[] = [];
  let fail = false;
  await page.route("**/bridge/update_ledger_selection", (route) => {
    const { change } = route.request().postDataJSON();
    if (change.type !== "inspect") changes.push(change.type);
    if (fail && change.type === "run")
      return route.fulfill({ status: 400, body: "Fallo de prueba" });
    if (change.type === "toggle" && !marked.delete(change.id))
      marked.add(change.id);
    if (change.type === "run")
      for (const id of change.ids)
        if (change.selected) marked.add(id);
        else marked.delete(id);
    return route.fulfill({
      json: {
        version: view,
        total: marked.size,
        outside: 0,
        marked: [...marked],
        by_day: marked.size ? { [from]: marked.size } : {},
        totals: null,
      },
    });
  });

  await page.goto("/?ledger=paged");
  const box = (row: number) =>
    page.locator(`#entry-run-${row}`).getByRole("checkbox");
  await box(2).click();
  await expect(box(2)).toBeChecked();
  await box(6).click({ modifiers: ["Shift"] });
  await expect(page.locator(".selection-info")).toContainText(
    "5 seleccionados",
  );
  for (const row of [2, 3, 4, 5, 6]) await expect(box(row)).toBeChecked();
  await expect(box(7)).not.toBeChecked();
  expect(changes).toEqual(["toggle", "run"]);

  fail = true;
  await box(9).click({ modifiers: ["Shift"] });
  await expect.poll(() => changes.length).toBe(3);
  for (const row of [7, 8, 9]) await expect(box(row)).not.toBeChecked();
  await expect(page.locator(".selection-info")).toContainText(
    "5 seleccionados",
  );

  // The failed click does not become the start of the next run.
  fail = false;
  await box(8).click({ modifiers: ["Shift"] });
  for (const row of [6, 7, 8]) await expect(box(row)).toBeChecked();
  await expect(box(9)).not.toBeChecked();
});
