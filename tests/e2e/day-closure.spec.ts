import { expect } from "@playwright/test";
import { test } from "./isolated-book";
import { today } from "../../src/money";

test.beforeEach(async ({ page, request, isolatedBridge }) => {
  const post = (name: string, data: unknown = {}) =>
    request.post(`${isolatedBridge}/${name}`, { data });
  const dir = await (await post("default_backup_dir")).json();
  const day = today();
  const initialized = await post("mutate", {
    action: {
      type: "initialize",
      settings: {
        business: "Jornadas de prueba",
        opening_date: day,
        opening_cents: "50000",
        backup_dir: dir,
        retention: 2,
        check_updates: false,
      },
      boxes: [1, 2, 3, 10, 11].map((id) => ({
        id: String(id),
        name: "Caja " + id,
        active: true,
      })),
      confirm_zero: false,
    },
  });
  expect(initialized.ok(), await initialized.text()).toBe(true);
  await page.exposeFunction(
    "dayFixtureCommand",
    async (name: string, args: unknown) => {
      const response = await post(name, args);
      return { ok: response.ok(), body: await response.json() };
    },
  );
  await page.addInitScript(() => {
    const hooks = window as unknown as {
      dayFixtureCommand(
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
          if (name === "plugin:app|version") return "1.7.2";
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
          const { ok, body } = await hooks.dayFixtureCommand(name, args);
          if (!ok) throw body.error;
          return body;
        },
      },
    });
  });
});

test("el cierre comparte cabecera con la fecha y plegar los filtros conserva la consulta", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("radio", { name: "Vista por día" }).click();
  const header = page.locator("nx-day-view header");
  const close = header.getByRole("button", { name: "Cerrar jornada" });
  await expect(close).toBeEnabled();
  const calendar = header.getByRole("button", { name: "Elegir fecha" });
  // Measure both buttons in the same frame while the day header slides in.
  const buttons = close.or(calendar);
  await expect(buttons).toHaveCount(2);
  const offset = await buttons.evaluateAll(([first, second]) =>
    Math.abs(
      first.getBoundingClientRect().top - second.getBoundingClientRect().top,
    ),
  );
  expect(offset).toBeLessThan(3);

  const filters = page.getByRole("button", { name: "Filtros", exact: true });
  await filters.click();
  const panel = page.getByRole("region", { name: "Filtros de movimientos" });
  await expect(
    panel.getByRole("button", { name: "Rango de fechas" }),
  ).toHaveCount(0);
  const box = panel.getByRole("checkbox", { name: "Caja 1", exact: true });
  await box.check();
  await expect(
    page.getByText("Limpiar filtros", { exact: true }),
  ).toBeVisible();
  await expect(filters).toHaveAccessibleDescription("1 filtro aplicado");
  await panel.getByRole("button", { name: "Ocultar filtros" }).press("Enter");
  await expect(filters).toBeFocused();
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await filters.press("Enter");
  await expect(box).toBeChecked();
  for (const width of [1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 760 });
    for (const area of [
      header,
      panel,
      page.locator(".query-toolbar"),
      page.locator(".view-switch"),
    ]) {
      await expect
        .poll(() => area.evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1);
    }
    await expect(close).toBeVisible();
  }
  await close.click();
  await expect(
    page.getByRole("dialog", { name: "Cierre de jornada" }),
  ).toBeVisible();
});

test("cierra con clave y desglose parcial y reabre con motivo en el libro real", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Navegación", exact: true }).click();
  await page.getByRole("tab", { name: "Herramientas" }).click();
  await page
    .getByRole("button", { name: "Cierre de jornada", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Cierre de jornada" });
  await dialog
    .getByRole("textbox", { name: "Efectivo contado", exact: true })
    .fill("500");
  await dialog
    .getByText("Desglose por caja · opcional", { exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Caja 1", exact: true })
    .fill("250");
  await expect(dialog.getByText("Sin asignar en el desglose")).toBeVisible();
  await dialog.getByRole("switch", { name: "Proteger con clave" }).click();
  await dialog
    .getByRole("button", { name: "Revisar cierre", exact: true })
    .click();

  const key = "clave ficticia de la jornada";
  await dialog.getByLabel("Nueva clave de jornada", { exact: true }).fill(key);
  const repeat = dialog.getByLabel("Repite la clave de jornada", {
    exact: true,
  });
  await expect(
    dialog.getByText("Si olvidas la clave, no podrás reabrir la jornada."),
  ).toBeVisible();
  await expect(dialog.getByText(/clave de recuperación/i)).toHaveCount(0);
  await repeat.fill(key + "x");
  await expect(
    dialog.getByRole("button", { name: "Cerrar y proteger" }),
  ).toBeDisabled();
  await repeat.fill(key);
  await dialog.getByRole("button", { name: "Cerrar y proteger" }).click();
  await expect(
    dialog.getByText("Cierre guardado", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText("Protegida con clave", { exact: true }),
  ).toBeVisible();

  await dialog
    .getByRole("button", { name: "Reabrir jornada", exact: true })
    .click();
  await expect(dialog.getByText(/Restablecer clave/i)).toHaveCount(0);
  const reopen = dialog.getByRole("button", { name: "Confirmar reapertura" });
  await expect(reopen).toBeDisabled();
  await dialog
    .getByLabel("Motivo de reapertura")
    .fill("Revisar un apunte del turno");
  await expect(reopen).toBeDisabled();
  await dialog
    .getByLabel("Clave de esta jornada", { exact: true })
    .fill("clave de prueba equivocada");
  await reopen.click();
  await expect(dialog.getByRole("alert")).toContainText("no es correcta");
  await dialog.getByLabel("Clave de esta jornada", { exact: true }).fill(key);
  await reopen.click();
  await expect(
    dialog.getByRole("status").filter({ hasText: "Jornada reabierta" }),
  ).toBeVisible();

  await dialog
    .getByRole("button", { name: "Ver historial de la jornada", exact: true })
    .click();
  await expect(
    dialog.getByText("Revisar un apunte del turno", { exact: true }),
  ).toBeVisible();
  const closedEvent = dialog.locator(".day-events > li").filter({
    hasText: "Jornada cerrada",
  });
  await closedEvent.getByText("Jornada cerrada", { exact: true }).click();
  await expect(closedEvent.getByText("Caja 1", { exact: true })).toBeVisible();
  await expect(
    closedEvent.getByText("250,00 €", { exact: true }).first(),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 760 });
  expect(
    await dialog.evaluate((element) => element.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page
    .getByRole("menuitem", { name: "Historial del libro", exact: true })
    .click();
  const bookHistory = page.getByRole("dialog", { name: "Historial del libro" });
  await bookHistory.getByRole("button", { name: /Jornada reabierta/ }).click();
  await bookHistory
    .getByRole("button", { name: "Ver historial de la jornada", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "Cierre de jornada" })
      .getByText("Revisar un apunte del turno", { exact: true }),
  ).toBeVisible();
});

test("cierra sin clave ni motivo y permite revisar el ajuste antes de reabrir", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("radio", { name: "Vista por día" }).click();
  await page
    .locator("nx-day-view header")
    .getByRole("button", { name: "Cerrar jornada" })
    .press("Enter");
  const dialog = page.getByRole("dialog", { name: "Cierre de jornada" });
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  await expect(button("Revisar cierre")).toBeDisabled();
  await dialog.getByText("Billetes y monedas", { exact: true }).click();
  const units = dialog.getByLabel("Cantidad de 5,00 €", { exact: true });
  await units.fill("1,2");
  await expect(button("Revisar cierre")).toBeDisabled();
  await units.fill("99");
  await expect(dialog.getByRole("status")).toContainText("Faltan 5,00 €");
  await dialog
    .getByText("Desglose por caja · opcional", { exact: true })
    .click();
  await dialog.getByLabel("Caja 1", { exact: true }).fill("496");
  await expect(dialog.getByRole("alert")).toContainText("supera el efectivo");
  await expect(button("Revisar cierre")).toBeDisabled();
  await button("Quitar desglose").click();
  await expect(button("Revisar cierre")).toBeEnabled();
  await button("Revisar cierre").press("Enter");
  await expect(
    dialog.getByRole("heading", { name: "Revisar el cierre" }),
  ).toBeFocused();
  const balance = dialog.locator(".receipt .figure");
  await expect(balance).toContainText("500,00 €");
  await expect(dialog.getByText("Sin ajuste", { exact: true })).toBeVisible();
  await button("Volver al recuento").click();
  await expect(units).toHaveValue("99");
  await dialog
    .getByRole("checkbox", { name: "Registrar un ajuste por la diferencia" })
    .check();
  await button("Revisar cierre").click();
  await expect(balance).toContainText("495,00 €");
  await expect(
    dialog.getByText("Cierre sin clave", { exact: true }),
  ).toBeVisible();
  await button("Confirmar cierre").click();
  await expect(
    dialog.getByText("Cierre guardado", { exact: true }),
  ).toBeVisible();
  await expect(balance).toContainText("495,00 €");
  await expect(dialog.getByText("Ajuste registrado")).toBeVisible();
  await button("Reabrir jornada").click();
  const reason = dialog.getByLabel("Motivo de reapertura");
  await expect(reason).toBeFocused();
  await reason.fill("  ");
  await expect(button("Confirmar reapertura")).toBeDisabled();
  await reason.fill("Borrador");
  await button("Cancelar reapertura").click();
  await expect(button("Reabrir jornada")).toBeFocused();
  await button("Reabrir jornada").click();
  await expect(reason).toBeEmpty();
  await reason.fill("Corregir un gasto duplicado");
  await button("Confirmar reapertura").click();
  await expect(
    dialog.getByText("Jornada reabierta", { exact: true }),
  ).toBeVisible();
  await button("Ver historial de la jornada").click();
  await expect(dialog.getByText("Corregir un gasto duplicado")).toBeVisible();
  await expect(dialog.getByText("Borrador")).toHaveCount(0);
  await button("Volver al cierre").click();
  await expect(button("Ver historial de la jornada")).toBeFocused();
});
