import { test, expect } from "@playwright/test";
test("estilos Material y paneles diferidos funcionan en producción con CSP y nonce", async ({
  page,
}) => {
  const violations: string[] = [];
  await page.exposeFunction("cspViolation", (value: string) =>
    violations.push(value),
  );
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) => {
      void (
        window as unknown as { cspViolation: (v: string) => Promise<void> }
      ).cspViolation(e.violatedDirective + ": " + e.blockedURI);
    }),
  );
  await page.goto("http://127.0.0.1:1422");
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Nueva entrada" });
  await expect(dialog).toBeVisible();
  const styles = await dialog
    .getByRole("button", { name: "Guardar movimiento" })
    .evaluate((e) => ({
      radius: getComputedStyle(e).borderRadius,
      height: parseFloat(getComputedStyle(e).height),
    }));
  expect(styles.radius).toBe("12px");
  expect(styles.height).toBe(42);
  await expect(dialog.getByLabel("Importe", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Aplicación", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: "Buscar actualizaciones", exact: true }),
  ).toBeVisible();
  expect(violations).toEqual([]);
});
