import { expect, test } from "@playwright/test";

test("las fechas se sobrescriben con números, conservan el año y mantienen la validación", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  const date = entry.getByLabel("Fecha", { exact: true });
  await date.fill("16/12/2026");
  await expect(date).toHaveValue("16/12/2026");
  await date.press("Tab");
  await date.focus();
  await date.dispatchEvent("keydown", {
    key: "2",
    code: "Numpad2",
    location: 3,
    bubbles: true,
    cancelable: true,
  });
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
  await expect(
    entry.getByRole("button", { name: "Guardar", exact: true }),
  ).toBeVisible();

  await date.fill("");
  for (const key of "29022024") await date.press(key);
  await expect(date).toHaveValue("29/02/2024");
  await date.press("Tab");
});

test("la primera cifra respeta el mes seleccionado al enfocar una fecha", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const date = page
    .getByRole("dialog", { name: "Nueva entrada" })
    .getByLabel("Fecha", { exact: true });
  await date.fill("15/12/2026");
  await date.press("Tab");
  await expect(date).not.toBeFocused();
  await date.evaluate((field: HTMLInputElement) => {
    field.focus();
    field.setSelectionRange(3, 5);
  });
  await page.keyboard.press("0");
  await expect(date).toHaveValue("15/0_/2026");
  await page.keyboard.press("3");
  await expect(date).toHaveValue("15/03/2026");
});

test("los campos de un intervalo admiten la escritura numérica y conservan las barras", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page
    .getByRole("button", { name: "Rango de fechas", exact: true })
    .click();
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

for (const movement of ["Entrada", "Salida"] as const) {
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`${movement}: la fecha queda lista para escribir el día sin pulsar el campo (${reducedMotion})`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto("http://127.0.0.1:1422");
      await page.getByRole("button", { name: movement, exact: true }).click();
      const dialog = page.getByRole("dialog", {
        name: `Nueva ${movement.toLowerCase()}`,
      });
      const date = dialog.getByLabel("Fecha", { exact: true });
      await expect(date).toBeFocused();
      const initial = await date.inputValue();
      expect(initial).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
      await expect
        .poll(() =>
          date.evaluate((field: HTMLInputElement) => [
            field.selectionStart,
            field.selectionEnd,
          ]),
        )
        .toEqual([0, 0]);

      const day = initial.startsWith("15/") ? "16" : "15";
      // Send keys to the currently focused element, rather than focusing it via the locator.
      for (const digit of day) await page.keyboard.press(digit);
      await expect(date).toHaveValue(day + initial.slice(2));
      await page.keyboard.press("Tab");
      await expect(date).not.toBeFocused();
      await expect(date).toHaveValue(day + initial.slice(2));
    });
  }
}
