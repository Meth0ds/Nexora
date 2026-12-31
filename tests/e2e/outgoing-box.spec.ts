import { expect, type Page } from "@playwright/test";
import { today } from "../../src/money";
import type { Entry } from "../../src/types";
import { test } from "./isolated-book";

const APP = "http://127.0.0.1:1422";
const day = today();
let entries: () => Promise<Entry[]>;
let post: (name: string, data?: unknown) => Promise<unknown>;

const seed = (kind: string, concept: string, cents: string, box = "") => ({
  type: "save_entry",
  entry: {
    id: "",
    date: day,
    kind,
    concept,
    cents,
    category: "",
    notes: "",
    boxes: box ? [box] : [],
    allocations: box && kind === "collection" ? [{ box_id: box, cents }] : [],
    allocated: kind === "collection",
    version: 0,
  },
  before_id: null,
  after_id: null,
});

test.beforeEach(async ({ page, request, isolatedBridge }) => {
  post = async (name, data = {}) => {
    const response = await request.post(`${isolatedBridge}/${name}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  entries = async () =>
    (
      (await post("get_book", {
        query: { from: "", to: "", text: "", boxes: [], kind: "" },
      })) as { entries: Entry[] }
    ).entries;
  await post("mutate", {
    action: {
      type: "initialize",
      settings: {
        business: "Tienda de prueba",
        opening_date: day,
        opening_cents: "50000",
        backup_dir: await post("default_backup_dir"),
        retention: 2,
        check_updates: false,
      },
      boxes: [1, 2, 3].map((id) => ({
        id: String(id),
        name: "Caja " + id,
        active: true,
      })),
      confirm_zero: false,
    },
  });
  await page.exposeFunction(
    "boxFixtureCommand",
    async (name: string, data: unknown) => {
      const response = await request.post(`${isolatedBridge}/${name}`, {
        data,
      });
      return { ok: response.ok(), body: await response.json() };
    },
  );
  await page.addInitScript(() => {
    const hooks = window as unknown as {
      boxFixtureCommand(
        name: string,
        args: unknown,
      ): Promise<{ ok: boolean; body: { error?: unknown } }>;
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (name: string, args: unknown = {}) => {
          if (name === "plugin:event|listen") return 1;
          if (name === "plugin:event|unlisten") return;
          if (name === "plugin:app|version") return "1.8.0";
          if (name === "license_status")
            return { required: false, state: "disabled", canWrite: true };
          if (name === "security_status")
            return {
              phase: "plain",
              protected: false,
              session: "test",
              revision: 1,
            };
          if (name === "update_configured") return false;
          const { ok, body } = await hooks.boxFixtureCommand(name, args);
          if (!ok) throw body.error;
          return body;
        },
      },
    });
  });
});

const origin = (page: Page) =>
  page
    .getByRole("dialog")
    .getByRole("combobox", { name: "¿De qué caja sale?", exact: true });
const choose = async (page: Page, name: string) => {
  await origin(page).click();
  await page.getByRole("option", { name, exact: true }).click();
};

test("una salida dice de qué caja sale sin cambiar el saldo, se corrige, se duplica y se encadena", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto(APP);
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Nueva salida" });
  await expect(origin(page)).toContainText("Sin indicar");
  await choose(page, "Caja 2");
  await editor.getByRole("combobox", { name: "Concepto" }).fill("Pan");
  await editor.getByLabel("Importe", { exact: true }).fill("12");
  await editor.getByText("Qué conservar al añadir otra").click();
  await editor.getByRole("checkbox", { name: "Conservar caja" }).check();
  await editor.getByRole("button", { name: /Guardar y añadir otra/ }).click();
  await expect(editor.getByText(/Último registro/)).toBeVisible();
  await expect(origin(page)).toContainText("Caja 2");
  await choose(page, "Sin indicar");
  await editor.getByRole("combobox", { name: "Concepto" }).fill("Luz");
  await editor.getByLabel("Importe", { exact: true }).fill("30");
  await editor.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(editor).toHaveCount(0);

  const bread = page.getByRole("row").filter({ hasText: "Pan" });
  const light = page.getByRole("row").filter({ hasText: "Luz" });
  await expect(bread.locator(".source-cell")).toHaveText("Gasto · Caja 2");
  await expect(light.locator(".source-cell")).toHaveText("Gasto");
  let saved = await entries();
  expect(saved.map((e) => [e.boxes, e.allocated, e.allocations])).toEqual([
    [["2"], false, []],
    [[], false, []],
  ]);
  expect(saved.at(-1)).toMatchObject({ balance_cents: "45800" });

  await bread.getByRole("button", { name: "Acciones Pan" }).click();
  await page.getByRole("menuitem", { name: /Ver detalle/ }).click();
  const details = page.getByRole("complementary", {
    name: "Detalle del movimiento",
  });
  await expect(details.locator(".detail-facts")).toContainText(
    /Sale de\s*Caja 2/,
  );
  await expect(details).not.toContainText("Sin desglose");
  await details.getByRole("button", { name: "Duplicar movimiento" }).click();
  await expect(origin(page)).toContainText("Caja 2");
  await page.getByRole("button", { name: "Cerrar ventana" }).click();

  await bread.getByRole("button", { name: "Pan", exact: true }).click();
  await choose(page, "Sin indicar");
  await page
    .getByRole("dialog", { name: "Editar movimiento" })
    .getByRole("button", { name: "Guardar", exact: true })
    .click();
  await expect(bread.locator(".source-cell")).toHaveText("Gasto");
  saved = await entries();
  expect(saved[0].boxes).toEqual([]);
  expect(saved.at(-1)).toMatchObject({ balance_cents: "45800" });
});

test("filtrar por caja reúne sus recaudaciones y salidas sin presentar un saldo, también en el móvil", async ({
  page,
}) => {
  for (const action of [
    seed("collection", "Ventas dos", "7000", "2"),
    seed("collection", "Ventas una", "5000", "1"),
    seed("expense", "Pan", "1200", "2"),
    seed("other_outgoing", "Luz", "3000"),
  ])
    await post("mutate", { action });
  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto(APP);
  const rows = page.locator(".source-cell");
  await expect(rows).toHaveCount(4);
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page.getByRole("checkbox", { name: "Caja 2", exact: true }).check();
  await expect(rows).toHaveText(["Caja 2", "Gasto · Caja 2"]);
  const summary = page.locator(".query-summary");
  await expect(summary).toContainText("Movimientos de la caja seleccionada");
  await expect(summary).toContainText(/Entradas:\s*70,00/);
  await expect(summary).toContainText(/Salidas:\s*12,00/);
  await expect(summary).toContainText("No es el saldo de la caja.");
  await expect(summary).not.toContainText(/neto/i);

  // On a tablet and a phone the column gives way to a line under the concept.
  for (const size of [
    { width: 820, height: 1180 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await expect(
      page.locator(".mobile-source").filter({ hasText: "Gasto · Caja 2" }),
    ).toBeVisible();
  }
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
});

test("una plantilla recuerda la caja de la salida y sigue sirviendo cuando la caja se retira", async ({
  page,
}) => {
  await post("mutate", {
    action: {
      type: "save_movement_template",
      id: null,
      version: null,
      draft: {
        name: "Alquiler",
        kind: "expense",
        concept: "Local",
        category: "",
        notes: "",
        boxes: ["2"],
        allocations: [],
        split: false,
        fixed_cents: "90000",
      },
    },
  });
  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto(APP);
  const use = async (note: string) => {
    await page.getByRole("button", { name: "Salida", exact: true }).click();
    await page.getByRole("button", { name: "Usar plantilla" }).click();
    const card = page.locator(".template-card");
    await expect(card).toContainText(note);
    await card.getByRole("button", { name: /Usar/ }).click();
  };
  await use("Sale de Caja 2");
  await expect(origin(page)).toContainText("Caja 2");
  await post("mutate", {
    action: {
      type: "save_box",
      cash_box: { id: "2", name: "Caja 2", active: false },
    },
  });
  await page.reload();
  await use("Su caja está inactiva: se registrará sin indicar");
  await expect(origin(page)).toContainText("Sin indicar");
  await expect(page.getByText("La plantilla usa cajas inactivas.")).toHaveCount(
    0,
  );
  await page
    .getByRole("dialog", { name: "Nueva salida" })
    .getByRole("button", { name: "Guardar", exact: true })
    .click();
  await expect(page.locator(".source-cell")).toHaveText("Gasto");
});
