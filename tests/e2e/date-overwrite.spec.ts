import { expect, test } from "@playwright/test";

test("las fechas se sobrescriben con números, conservan el año y mantienen la validación", async ({ page }) => {
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  const date = entry.getByLabel("Fecha", { exact: true });
  await date.fill("16/12/2026");
  await expect(date).toHaveValue("16/12/2026");
  await date.press("Tab");
  await date.focus();
  await date.dispatchEvent("keydown", { key: "2", code: "Numpad2", location: 3, bubbles: true, cancelable: true });
  await expect(date).toHaveValue("26/12/2026");
  await date.press("5");
  await date.press("0");
  await date.press("3");
  await expect(date).toHaveValue("25/03/2026");
  await date.press("Tab");
  await expect(date).not.toBeFocused();
  await date.focus();
  await date.press("Home");
  for (const key of ["3", "1", "0", "2"]) await date.press(key);
  await expect(date).toHaveValue("31/02/2026");
  await date.press("Tab");
  await expect(date).toHaveAttribute("aria-invalid", "true");
  await expect(entry.getByRole("button", { name: "Guardar", exact: true })).toBeVisible();

  await date.fill("");
  for (const key of "29022024") await date.press(key);
  await expect(date).toHaveValue("29/02/2024");
  await date.press("Tab");
});

test("los campos de un intervalo admiten la escritura numérica y conservan las barras", async ({ page }) => {
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.getByRole("button", { name: "Rango de fechas", exact: true }).click();
  const from = page.getByLabel("Desde", { exact: true });
  const to = page.getByLabel("Hasta", { exact: true });
  await from.fill("");
  for (const key of "01032026") await from.press(key);
  await expect(from).toHaveValue("01/03/2026");
  await to.fill("31/03/2026");
  await expect(to).toHaveValue("31/03/2026");
  await to.press("Home");
  await to.press("2");
  await to.press("5");
  await expect(to).toHaveValue("25/03/2026");
  await to.press("Tab");
  await expect(to).not.toBeFocused();
});
