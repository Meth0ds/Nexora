import { expect, test, type Page } from "@playwright/test";

const production = "http://127.0.0.1:1422";

async function interruptImport(page: Page, component: string, failures = 1) {
  let requests = 0;
  await page.route(/\/chunk-[^/]+\.js$/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    // Hit the public component export, not another chunk that uses its selector.
    if (body.includes(" as " + component) && ++requests <= failures) {
      await route.abort();
      return;
    }
    await route.fulfill({ response, body });
  });
  return () => requests;
}

test("el calendario mensual se recupera tras dos fallos sin perder la consulta", async ({
  page,
}) => {
  const requests = await interruptImport(page, "MonthFieldComponent", 2);
  await page.goto(production);
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  await search.fill("Turno de tarde");
  await search.press("Enter");
  await expect(page.locator(".active-filters")).toContainText("Turno de tarde");
  expect(requests()).toBe(0);
  await page.getByRole("combobox", { name: "Periodo", exact: true }).click();
  await page.getByRole("option", { name: "Mes concreto" }).click();
  const panel = page.locator(".period-details");
  const retry = panel.getByRole("button", { name: "Reintentar" });
  await expect(panel.getByRole("alert")).toContainText("el calendario mensual");
  await expect(retry).toBeFocused();
  await retry.click();
  await expect(panel.getByRole("alert")).toContainText("guarda tus cambios");
  await expect(retry).toBeFocused();
  await retry.press("Enter");
  const month = page.getByRole("dialog", { name: "Mes", exact: true });
  await expect(month).toBeVisible();
  await expect(month.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("Turno de tarde");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(requests()).toBe(3);
});

test("el rango de fechas recupera el foco y admite cerrar el error antes de reabrir", async ({
  page,
}) => {
  const requests = await interruptImport(page, "DateRangeComponent", 2);
  await page.goto(production);
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  const range = page.getByRole("button", {
    name: "Rango de fechas",
    exact: true,
  });
  await range.click();
  const panel = page.locator("#book-date-range");
  const retry = panel.getByRole("button", { name: "Reintentar" });
  await expect(retry).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(range).toBeFocused();
  await range.press("Enter");
  await expect(retry).toBeFocused();
  await retry.press("Enter");
  await expect(panel.getByLabel("Desde", { exact: true })).toBeFocused();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(requests()).toBe(3);
});

test("un fallo en la precarga del día solo se muestra al entrar en la jornada", async ({
  page,
}) => {
  const requests = await interruptImport(page, "DayViewComponent");
  await page.goto(production);
  await expect.poll(requests).toBe(1);
  const panel = page.locator('nx-deferred-load[feature="day"]');
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await page.getByRole("radio", { name: "Vista por día" }).press("Space");
  await expect(panel.getByRole("alert")).toContainText("la vista del día");
  const retry = panel.getByRole("button", { name: "Reintentar" });
  await expect(retry).toBeFocused();
  await retry.press("Enter");
  await expect(page.locator("#book-day-title")).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(requests()).toBe(2);
});
