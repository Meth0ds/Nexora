import { expect, test } from "@playwright/test";
import { preview } from "../../src/preview";

test("20 altas mixtas con teclado conservan importe y foco sin duplicar operaciones", async ({
  page,
}) => {
  const writes: { kind: string; cents: string; date: string }[] = [];
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/mutate_and_get_book", (route) => {
    const { action, query } = route.request().postDataJSON();
    writes.push(action.entry);
    return route.fulfill({ json: preview(query) });
  });
  await page.goto("/");
  await expect(page.locator(".entry-date-context")).toBeVisible();
  const mod = await page.evaluate(() =>
    /mac/i.test(navigator.platform) ? "Meta" : "Control",
  );
  const dialog = page.getByRole("dialog");
  for (const name of ["Salida", "Entrada"]) {
    await page.keyboard.press(mod + "+k");
    const search = dialog.getByLabel("¿Qué quieres hacer?");
    await search.fill(name);
    await search.press("Enter");
    const amount = dialog.getByLabel("Importe", { exact: true });
    for (let i = 1; i <= 10; i++) {
      if (name === "Entrada") {
        const box = dialog.getByRole("checkbox", {
          name: "Caja 1",
          exact: true,
        });
        if (!(await box.isChecked())) await box.press("Space");
      }
      await amount.fill(String(i));
      if (name === "Salida") {
        await dialog
          .getByRole("combobox", { name: "Concepto", exact: true })
          .fill("Material " + i);
        await amount.focus();
      }
      await amount.press(mod + (i === 10 ? "+Enter" : "+Shift+Enter"));
      if (i < 10) {
        await expect(amount).toHaveValue("");
        await expect(amount).toBeFocused();
      } else await expect(dialog).toHaveCount(0);
    }
  }
  expect(writes.map((row) => row.cents)).toEqual(
    Array.from({ length: 20 }, (_, i) => String(((i % 10) + 1) * 100)),
  );
  expect(writes.filter((row) => row.kind === "expense")).toHaveLength(10);
  expect(new Set(writes.map((row) => row.date)).size).toBe(1);
});

for (const entryDate of ["current", "today", "last"]) {
  test(
    "fecha explícita y saldo largo al 150 % con preferencia " + entryDate,
    async ({ page }) => {
      await page.setViewportSize({ width: 900, height: 640 });
      await page.clock.setFixedTime(new Date("2026-12-19T12:00:00"));
      await page.addInitScript((preference) => {
        localStorage.setItem(
          "nexora.device.v1",
          JSON.stringify({
            entryDate: preference,
            scale: 150,
            width: "narrow",
          }),
        );
        localStorage.setItem("nexora.date.demo", "2026-12-16");
      }, entryDate);
      await page.route("**/bridge/get_book", (route) => {
        const book = preview(route.request().postDataJSON().query);
        const date = "2026-12-17";
        book.book_id = "demo";
        book.settings!.opening_date = "2026-12-01";
        book.days = [
          {
            date,
            opening_cents: "123456789012",
            closing_cents: "123456785512",
            income_cents: "0",
            outgoing_cents: "3500",
            adjustment_cents: "0",
            count: 1,
          },
        ];
        Object.assign(book.totals, book.days[0]);
        book.entries = [
          {
            id: "sample",
            date,
            position: 0,
            kind: "expense",
            concept: "Material",
            cents: "3500",
            category: "",
            notes: "",
            boxes: [],
            allocations: [],
            allocated: false,
            voided: false,
            version: 1,
            created_at: "",
            updated_at: "",
            query_cents: "3500",
            balance_cents: "123456785512",
            pending: false,
          },
        ];
        return route.fulfill({ json: book });
      });
      await page.goto("/");
      const balance = page.locator(".movement-row .balance");
      await expect(balance).toContainText("1.234.567.855,12");
      expect(
        await balance.evaluate((cell) => {
          const range = document.createRange();
          // The amount alone, without the line drawn beside it.
          range.selectNodeContents(cell.lastChild!);
          return (
            cell.scrollWidth <= cell.clientWidth + 1 &&
            new Set(
              [...range.getClientRects()]
                .filter((r) => r.width)
                .map((r) => Math.round(r.y)),
            ).size === 1
          );
        }),
      ).toBe(true);
      await page.getByLabel("Acciones del día 2026-12-17").click();
      await page
        .getByRole("menuitem", { name: "Usar esta fecha para registrar" })
        .click();
      await expect(page.locator(".entry-date-context strong")).toContainText(
        "17 dic",
      );
      await page.getByRole("button", { name: "Salida", exact: true }).click();
      await expect(
        page.getByRole("dialog").getByLabel("Fecha", { exact: true }),
      ).toHaveValue("17/12/2026");
    },
  );
}

test("la repetición de cajas y concepto solo afecta a la serie en curso", async ({
  page,
}) => {
  const writes: string[] = [];
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/mutate_and_get_book", (route) => {
    const { action, query } = route.request().postDataJSON();
    writes.push(action.entry.cents);
    return route.fulfill({ json: preview(query) });
  });
  await page.goto("/");
  const open = page.getByRole("button", { name: "Entrada", exact: true });
  await open.click();
  const panel = page.getByRole("dialog");
  const box = panel.getByRole("checkbox", { name: "Caja 1", exact: true });
  const amount = panel.getByLabel("Importe", { exact: true });
  const concept = panel.getByRole("combobox", {
    name: "Concepto",
    exact: true,
  });
  await box.check();
  await amount.fill("13,25");
  await concept.fill("Impresiones");
  await panel
    .getByRole("button", { name: "Qué conservar al añadir otra", exact: true })
    .click();
  await panel.getByRole("checkbox", { name: "Conservar cajas" }).check();
  await panel.getByRole("checkbox", { name: "Conservar concepto" }).check();
  await panel.getByRole("button", { name: "Guardar y añadir otra" }).click();
  await expect(amount).toHaveValue("");
  await expect(box).toBeChecked();
  await expect(concept).toHaveValue("Impresiones");
  await expect(panel.locator(".series-summary")).toContainText("13,25 €");
  await panel.getByRole("button", { name: "Cancelar" }).click();
  await expect(panel).toHaveCount(0);
  await open.click();
  await expect(box).not.toBeChecked();
  await expect(concept).toHaveValue("");
  expect(writes).toEqual(["1325"]);
});
