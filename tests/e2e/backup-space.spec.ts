import { expect, test } from "@playwright/test";
import { preview } from "../../src/preview";

test("Ajustes muestra el espacio de las copias recientes y avisa si queda poco disco", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) => {
    const book = preview(route.request().postDataJSON().query);
    book.backup_health = {
      revision: null,
      local_at: null,
      external_at: null,
      local_current: true,
      external_current: true,
      blocked: false,
      local_error: null,
      external_error: null,
      local_bytes: 734_500_000,
      low_space: true,
    };
    return route.fulfill({ json: book });
  });
  await page.goto("/");
  const notice = page.getByText("Queda poco espacio en el disco del libro.");
  await expect(notice).toBeVisible();
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog");
  await settings
    .getByRole("button", { name: /Copias/ })
    .first()
    .click();
  await expect(settings.getByText("734,5 MB")).toBeVisible();
  await expect(
    settings.getByText("Queda poco espacio en el disco del libro."),
  ).toBeVisible();
});
