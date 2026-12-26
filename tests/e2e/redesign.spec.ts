import { test, expect } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange, today } from "../../src/money";
import type { Query, EntryView } from "../../src/types";

test("libro extenso: jornadas, legibilidad, foco y selección en ventanas adaptadas", async ({
  page,
}, info) => {
  const query: Query = {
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
  const book = preview(query);
  book.settings!.business = "Osorio · Muestra de diseño";
  const older = query.from;
  const recent = today() === older ? query.to : today();
  book.settings!.opening_date = older;
  book.entries = Array.from({ length: 1000 }, (_, i): EntryView => ({
    id: "visual-" + i,
    date: i < 500 ? older : recent,
    position: i % 500,
    kind: i % 3 === 0 ? "expense" : "other_income",
    concept:
      i % 7 === 0
        ? "Compra de material para mantenimiento y reposición de suministros del establecimiento con un concepto extenso"
        : "Movimiento de muestra " + (i + 1),
    cents: "12550",
    category: i % 3 === 0 ? "Suministros" : "",
    notes: "",
    boxes: [],
    allocations: [],
    allocated: false,
    voided: false,
    version: 1,
    created_at: "",
    updated_at: "",
    balance_cents: String(45000 + (i + 1) * 12550),
    query_cents: "12550",
    pending: false,
  }));
  let balance = 45000n;
  book.days = [older, recent].map((date) => {
    const opening = balance;
    let income = 0n;
    let outgoing = 0n;
    for (const e of book.entries.filter((e) => e.date === date)) {
      if (e.kind === "expense") outgoing += BigInt(e.cents);
      else income += BigInt(e.cents);
      balance += BigInt(e.cents) * (e.kind === "expense" ? -1n : 1n);
      e.balance_cents = balance.toString();
    }
    return {
      date,
      opening_cents: opening.toString(),
      closing_cents: balance.toString(),
      income_cents: income.toString(),
      outgoing_cents: outgoing.toString(),
      adjustment_cents: "0",
      count: 500,
    };
  });
  book.totals.opening_cents = "45000";
  book.totals.closing_cents = balance.toString();
  book.totals.income_cents = book.days
    .reduce((sum, d) => sum + BigInt(d.income_cents), 0n)
    .toString();
  book.totals.outgoing_cents = book.days
    .reduce((sum, d) => sum + BigInt(d.outgoing_cents), 0n)
    .toString();
  // Match the native API, which returns days newest first.
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: { ...book, days: [...book.days].reverse() } }),
  );
  let editedId: string | null = null;
  await page.route("**/bridge/mutate_and_get_book", (route) => {
    const { action, query: appliedQuery } = route.request().postDataJSON();
    expect(action.type).toBe("save_entry");
    expect(action.entry.date).toBe(older);
    editedId = action.entry.id;
    book.entries = book.entries
      .map((entry) =>
        entry.id === editedId
          ? { ...entry, ...action.entry, position: 500 }
          : entry,
      )
      .sort((a, b) => a.date.localeCompare(b.date) || a.position - b.position);
    for (const day of book.days)
      day.count = book.entries.filter(
        (entry) => entry.date === day.date,
      ).length;
    return route.fulfill({
      json: {
        ...book,
        query: appliedQuery,
        saved_id: editedId,
        days: [...book.days].reverse(),
      },
    });
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  await expect
    .poll(() => page.locator(".movement-row").count())
    .toBeGreaterThan(0);
  await expect
    .poll(() => page.locator(".movement-row").count())
    .toBeLessThan(150);
  const dayActions = page.getByRole("button", { name: /^Acciones del día / });
  const order = page.getByRole("button", { name: /Invertir orden de días/ });
  await expect(dayActions.first()).toHaveAccessibleName(
    `Acciones del día ${recent}`,
  );
  await expect(page.locator(".movement-row").first()).toHaveAttribute(
    "id",
    "entry-visual-500",
  );
  const initialBalance = await page
    .getByTestId("closing-balance")
    .textContent();
  await page.locator(".movement-row").first().getByRole("checkbox").check();
  await order.click();
  await expect(page.getByTestId("closing-balance")).toHaveText(initialBalance!);
  await expect(
    page.getByRole("button", { name: "Quitar selección" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Quitar selección" }).click();
  await page.reload();
  await expect(order).toContainText("Más antiguos");
  await expect(dayActions.first()).toHaveAccessibleName(
    `Acciones del día ${older}`,
  );
  await expect(dayActions.last()).toHaveAccessibleName(
    `Acciones del día ${recent}`,
  );
  const movements = page.getByRole("radio", {
    name: "Movimientos",
    exact: true,
  });
  const summary = page.getByRole("radio", {
    name: "Resumen diario",
    exact: true,
  });
  await movements.press("ArrowRight");
  await expect(summary).toBeFocused();
  await expect(summary).toBeChecked();
  await expect(page.locator(".movement-row")).toHaveCount(0);
  await expect(dayActions.first()).toHaveAccessibleName(
    `Acciones del día ${older}`,
  );
  await expect(dayActions.last()).toHaveAccessibleName(
    `Acciones del día ${recent}`,
  );
  await summary.press("ArrowLeft");
  await expect(movements).toBeFocused();
  await expect(movements).toBeChecked();
  await expect
    .poll(() => page.locator(".movement-row").count())
    .toBeGreaterThan(0);
  await expect
    .poll(() => page.locator(".movement-row").count())
    .toBeLessThan(150);
  const visible = await page.locator(".movement-row").evaluateAll(
    (rows) =>
      rows.filter((row) => {
        const r = row.getBoundingClientRect(),
          p = row.closest(".ledger-scroll")!.getBoundingClientRect();
        return r.top >= p.top && r.bottom <= p.bottom;
      }).length,
  );
  await page.screenshot({ path: info.outputPath("layout.png") });
  expect(visible).toBeGreaterThanOrEqual(5);
  await page.screenshot({ path: info.outputPath("libro-1366.png") });
  const firstRowTop = (await page
    .locator(".movement-row")
    .first()
    .boundingBox())!.y;
  await page.locator(".movement-row").first().getByRole("checkbox").check();
  await expect(
    page.getByRole("button", { name: "Revisar selección", exact: true }),
  ).toBeVisible();
  expect((await page.locator(".movement-row").first().boundingBox())!.y).toBe(
    firstRowTop,
  );
  await page.screenshot({ path: info.outputPath("seleccion.png") });
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await page
    .locator(".movement-row")
    .first()
    .locator(".concept-button")
    .focus();
  await page.screenshot({ path: info.outputPath("alto-contraste.png") });
  await page.emulateMedia({ forcedColors: "none" });
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Nueva entrada" });
  await expect(dialog.getByLabel("Fecha", { exact: true })).toBeFocused();
  await page.setViewportSize({ width: 900, height: 640 });
  await expect(
    dialog.getByRole("button", { name: "Guardar", exact: true }),
  ).toBeInViewport();
  await page.screenshot({ path: info.outputPath("panel-estrecho.png") });
  await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();

  await page.setViewportSize({ width: 720, height: 480 });
  await expect(page.locator(".movement-row").nth(1)).toBeInViewport({
    ratio: 0.98,
  });
  await page.screenshot({ path: info.outputPath("libro-720.png") });

  await page.setViewportSize({ width: 390, height: 600 });
  const ledger = page.locator(".ledger-scroll");
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 600 });
    expect(
      await ledger.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    const first = page.locator(".movement-row").first();
    await expect(first.locator(".mobile-source")).toBeVisible();
    await expect(first.locator(".balance")).toBeVisible();
    await first.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("jornada-" + width + ".png"),
    });
    await page.getByRole("button", { name: "Ver desglose" }).click();
    await expect(page.locator("#period-breakdown")).toBeVisible();
    await page.getByRole("button", { name: "Ocultar desglose" }).click();
  }

  await page.setViewportSize({ width: 800, height: 600 });
  await expect(
    page.getByRole("columnheader", { name: "Procedencia" }),
  ).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Orden" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("columnheader", { name: "Debe, salidas" }),
  ).toBeInViewport();
  await expect(
    page.getByRole("columnheader", { name: "Haber, entradas" }),
  ).toBeInViewport();
  await expect(
    page.getByRole("columnheader", { name: "Saldo" }),
  ).toBeInViewport();
  await page
    .getByRole("button", { name: "Quitar selección", exact: true })
    .click();
  await page.locator(".movement-row").first().locator(".row-menu").click();
  await page.getByRole("menuitem", { name: "Ver detalle" }).click();
  const details = page.getByRole("dialog", { name: "Detalle del movimiento" });
  await expect(details).toContainText("Procedencia");
  await expect(details).toContainText("Posición en la jornada");
  await expect(details).toContainText("Sin observaciones");
  await details.getByRole("button", { name: "Volver al libro" }).click();

  await dayActions.first().click();
  await page
    .getByRole("menuitem", { name: "Usar esta fecha para registrar" })
    .click();
  await expect(page.locator(".recording-day")).toHaveText("Fecha de registro");
  await page
    .getByRole("radio", { name: "Resumen diario", exact: true })
    .click();
  const jump = page.getByRole("button", { name: "Ir al último movimiento" });
  await jump.focus();
  await page.keyboard.press("Enter");
  const last = page.locator(".movement-row").last();
  await expect(last.locator(".concept-button")).toBeFocused();
  await expect(last).toBeInViewport({ ratio: 0.98 });
  await expect(jump).toHaveCount(0);
  await expect(page.locator(".reading-date")).toContainText("Leyendo");
  await expect(page.locator(".entry-date-context")).toBeVisible();
  await page.locator("#entry-visual-999 .concept-button").press("Enter");
  const edit = page.getByRole("dialog", { name: "Editar movimiento" });
  await edit.getByLabel("Fecha", { exact: true }).fill(older);
  await edit.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(edit).toHaveCount(0);
  expect(editedId).toBe("visual-999");
  const focusedMovement = page.locator(".movement-row .concept-button:focus");
  await expect(focusedMovement).toBeInViewport({ ratio: 0.95 });
  await expect(page.locator("#entry-visual-999")).toHaveCount(0);
});
