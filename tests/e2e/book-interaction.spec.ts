import { expect, test } from "@playwright/test";
import { preview } from "../../src/preview";
import type { Query } from "../../src/types";

test("los importes inválidos no quedan ocultos y se puede recuperar la búsqueda", async ({
  page,
}) => {
  const reads: Query[] = [];
  await page.route("**/bridge/get_book", (route) => {
    const { query } = route.request().postDataJSON();
    reads.push(query);
    return route.fulfill({ json: preview(query) });
  });
  await page.goto("/");
  const search = page.getByRole("textbox", { name: "Buscar movimientos" });
  const filters = page.getByRole("button", { name: "Filtros", exact: true });
  const min = page.getByLabel("Importe mínimo");
  const max = page.getByLabel("Importe máximo");
  await filters.click();
  await min.fill("12");
  await min.press("Enter");
  await expect.poll(() => reads.at(-1)?.min_cents).toBe("1200");
  await max.fill("3");
  await expect(
    page.getByRole("button", { name: "Restaurar importes" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Ocultar filtros" }).click();
  await expect(max).toBeFocused();
  await expect(
    page.getByText("El máximo debe ser igual o mayor que el mínimo."),
  ).toBeVisible();
  await expect(filters).toHaveAttribute("aria-expanded", "true");
  await search.fill("leche");
  await page.getByRole("button", { name: "Restaurar importes" }).click();
  await expect(min).toBeFocused();
  await expect(max).toHaveValue("");
  await expect
    .poll(() => reads.at(-1))
    .toMatchObject({ text: "leche", min_cents: "1200", max_cents: "" });
  await min.press("Escape");
  await expect(filters).toBeFocused();
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Borrar búsqueda" }).click();
  await expect(search).toBeFocused();
  await search.fill("pan");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await expect
    .poll(() => reads.at(-1))
    .toMatchObject({ text: "", min_cents: "1200" });
  expect(reads.some((query) => query.max_cents === "300")).toBe(false);
  await expect(page.locator(".query-summary")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Invertir orden de días/ }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Limpiar filtros", exact: true })
    .click();
  await expect(filters).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Tu libro está preparado" }),
  ).toBeVisible();
});

test("el registro vacío permite empezar con una salida y el desglose enfoca la caja pendiente", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.goto("/");
  const first = page.getByRole("button", {
    name: "Registrar salida",
    exact: true,
  });
  await first.press("Enter");
  const expense = page.getByRole("dialog", { name: "Nueva salida" });
  await expect(expense).toBeVisible();
  await expense.getByRole("button", { name: "Cancelar" }).click();
  await expect(first).toBeFocused();
  await page.getByRole("button", { name: "Registrar entrada" }).click();
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  const save = entry.getByRole("button", { name: "Guardar", exact: true });
  const box = entry.getByRole("checkbox", { name: "Caja 1", exact: true });
  await save.click();
  await expect(box).toBeFocused();
  await box.check();
  await entry.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
  await entry.getByLabel("Importe Caja 1").fill("3");
  await save.click();
  const amount = entry.getByLabel("Importe Caja 2");
  await expect(amount).toBeFocused();
  await expect(amount).toHaveAccessibleDescription(/Caja 2/);
  await amount.fill("5");
  await expect(entry.locator(".allocation-total")).toContainText("8,00 €");
  await expect(entry.locator(".allocation-invalid")).toHaveCount(0);
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "¿Descartar los cambios?" });
  await expect(confirm.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue("5,00");
});

test("el selector de archivos distingue cancelación, fallo y duplicado sin perder el borrador", async ({
  page,
}) => {
  await page.addInitScript(
    (book) => {
      let pick = 0;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (name: string, args: { query: Query }) => {
            switch (name) {
              case "plugin:event|listen":
                return 1;
              case "plugin:event|unlisten":
                return;
              case "plugin:app|version":
                return "1.7.6";
              case "security_status":
                return {
                  phase: "plain",
                  protected: false,
                  session: "test",
                  revision: 1,
                };
              case "license_status":
                return { required: false, state: "disabled", canWrite: true };
              case "update_configured":
                return false;
              case "get_book":
                return { ...book, query: args.query };
              case "open_ledger":
                return {
                  view: "demo",
                  summary: { ...book, query: args.query },
                  movement_count: 0,
                  page: {
                    cursor: { view: "demo", page: 0 },
                    entries: [],
                    start: 0,
                    has_next: false,
                    has_previous: false,
                  },
                };
              case "plugin:dialog|open":
                pick++;
                if (pick === 1) throw Error("Fallo de prueba");
                if (pick === 2) return null;
                return "/tmp/recibo.pdf";
              case "recurrences":
              case "movement_templates":
                return [];
              default:
                throw Error(name);
            }
          },
        },
      });
    },
    preview({} as Query),
  );
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Nueva salida" });
  const amount = form.getByLabel("Importe", { exact: true });
  await amount.fill("19");
  const add = form.getByRole("button", { name: "Adjuntar PDF o imagen" });
  await add.press("Enter");
  await expect(form.getByRole("alert")).toContainText("No se pudo adjuntar");
  await expect(form.locator("[data-save-error]")).toHaveCount(0);
  await add.press("Enter");
  await expect(form.getByRole("alert")).toHaveCount(0);
  await add.press("Enter");
  await expect(form.getByText("recibo.pdf", { exact: true })).toBeVisible();
  await add.press("Enter");
  await expect(form.getByRole("alert")).toContainText("ya está adjunto");
  await expect(form.locator(".draft-receipt")).toHaveCount(1);
  await form.getByRole("button", { name: "Quitar recibo.pdf" }).click();
  await expect(form.getByRole("alert")).toHaveCount(0);
  await expect(amount).toHaveValue("19,00");
});

test("Escape cierra primero las sugerencias y después permite descartar el borrador", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({
      json: {
        ...preview(route.request().postDataJSON().query),
        concepts: ["Mensajería urgente"],
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const entry = page.getByRole("dialog", { name: "Nueva salida" });
  const concept = entry.getByRole("combobox", { name: "Concepto" });
  await concept.fill("Mensajería");
  await expect(
    page.getByRole("option", { name: "Mensajería urgente" }),
  ).toBeVisible();
  await entry.getByRole("button", { name: "Guardar", exact: true }).hover();
  await concept.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(concept).toBeFocused();
  await expect(concept).toHaveValue("Mensajería");
  await concept.press("Escape");
  const discard = page.getByRole("dialog", { name: "¿Descartar los cambios?" });
  await expect(discard.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(concept).toBeFocused();
  await expect(concept).toHaveValue("Mensajería");
});
