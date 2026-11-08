import { test, expect } from "@playwright/test";
import { monthRange, today } from "../../src/money";

test("una escritura confirmada con lectura fallida nunca se repite al recuperar la vista", async ({
  page,
  request,
}) => {
  const query = {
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
  const initial = await (
    await request.post("http://127.0.0.1:1431/get_book", { data: { query } })
  ).json();
  if (!initial.settings) {
    const directory = await (
      await request.post("http://127.0.0.1:1431/default_backup_dir", {
        data: {},
      })
    ).json();
    const setup = await request.post("http://127.0.0.1:1431/mutate", {
      data: {
        action: {
          type: "initialize",
          settings: {
            business: "Recuperación de lectura",
            opening_date: query.from,
            opening_cents: "0",
            backup_dir: directory,
            retention: 30,
            check_updates: false,
          },
          boxes: [1, 2, 3, 10, 11].map((n) => ({
            id: String(n),
            name: "Caja " + n,
            active: true,
          })),
          confirm_zero: true,
        },
      },
    });
    expect(setup.ok(), await setup.text()).toBe(true);
  }
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Nueva salida" });
  await form
    .getByLabel("Concepto", { exact: true })
    .fill("Guardado confirmado con recuperación de lectura");
  await form.getByLabel("Importe", { exact: true }).fill("1,00");
  let writes = 0;
  await page.route("**/bridge/mutate_and_get_book", async (route) => {
    writes++;
    const result = await route.fetch();
    expect(result.ok()).toBe(true);
    await route.fulfill({
      status: 400,
      json: {
        error:
          "NEXORA_WRITE_COMMITTED:Error de lectura simulado después de guardar",
      },
    });
  });
  await form.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText(
    "El cambio se ha guardado",
  );
  await expect(
    form.getByRole("button", { name: "Guardar", exact: true }),
  ).toBeDisabled();
  await form
    .getByRole("button", { name: "Actualizar libro", exact: true })
    .click();
  await expect(form).not.toBeVisible();
  await expect(
    page
      .locator(".movement-row")
      .filter({
        has: page.getByRole("button", {
          name: "Guardado confirmado con recuperación de lectura",
          exact: true,
        }),
      }),
  ).toHaveCount(1);
  expect(writes).toBe(1);
});
