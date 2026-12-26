import { expect } from "@playwright/test";
import { test } from "./isolated-book";

test("el motor crea un libro con solo dos cajas y su saldo inicial", async ({
  page,
  isolatedBridge,
}) => {
  await page.route("**/bridge/**", async (route) => {
    const command = new URL(route.request().url()).pathname.split("/").at(-1);
    const response = await route.fetch({ url: isolatedBridge + "/" + command });
    await route.fulfill({ response });
  });
  await page.goto("/");
  const next = page.getByRole("button", { name: "Continuar", exact: true });
  await page.getByLabel("Nombre del negocio o del libro").fill("La Plaza");
  await page.getByLabel("Efectivo inicial (€)").fill("1.450,50");
  await next.click();
  for (const name of ["Caja 2", "Caja 3", "Caja 10"])
    await page
      .getByRole("button", { name: `Quitar ${name}`, exact: true })
      .click();
  await page.getByRole("textbox", { name: "(1 de 2)" }).fill("Barra");
  await next.click();
  await next.click();
  await page.getByRole("button", { name: "Crear libro", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
  await expect(page.getByText("1.450,50 €").first()).toBeVisible();
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const boxes = page
    .getByRole("dialog", { name: "Nueva entrada" })
    .getByRole("checkbox", { name: /Barra|Caja/ });
  await expect(boxes).toHaveCount(2);
  await expect(boxes.first()).toHaveAccessibleName("Barra");
});
