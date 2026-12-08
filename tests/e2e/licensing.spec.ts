import { expect, test, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";

const origin = "http://127.0.0.1:1422";
const code = "NX1.050edb4e-9030-4b2a-aa80-65a0e61e4713." + "A".repeat(43);

async function fixture(page: Page, {
  empty = false,
  pendingTransfer = false,
  controlStartup = false,
  approval = false,
  dated = false,
  waitForSeat = false,
  storageUnavailable = false,
} = {}) {
  const mock = preview({
    ...monthRange(),
    text: "",
    boxes: [],
    kind: "",
    category: "",
    min_cents: "",
    max_cents: "",
    include_voided: false,
    show_empty: false,
  });
  if (empty) mock.settings = null;
  await page.addInitScript(
    ({ mock, code, pendingTransfer, controlStartup, approval, dated, waitForSeat, storageUnavailable }) => {
      const hooks = window as unknown as {
        checkLicenseStartup: () => Promise<boolean>;
        recordLicenseRecovery: () => Promise<void>;
      };
      const status = {
        required: true,
        state: storageUnavailable ? "storage_error" : pendingTransfer ? "transfer_pending" : "inactive",
        canWrite: false,
        device: "Equipo-de-prueba",
        licenseId: null as string | null,
        protection: "hardware",
        expires: null as number | null,
        licenseExpiresAt: null as number | null,
        canRefresh: pendingTransfer || storageUnavailable,
        transferAvailable: false,
        seatUsage: null as { total: number; occupied: number } | null,
      };
      const callbacks = new Map<number, (event: unknown) => void>();
      let nextCallback = 0;
      let licenseListener: number | undefined;
      let seatReleased = false;
      const deadline = Math.floor(Date.now() / 1000) + 10 * 86400;
      const enable = () => Object.assign(status, {
        state: "active",
        canWrite: true,
        canRefresh: true,
        transferAvailable: false,
        expires: dated ? deadline : deadline + 20 * 86400,
        licenseExpiresAt: dated ? deadline : null,
        seatUsage: { total: 3, occupied: 2 },
      });
      Object.assign(window, {
        isTauri: true,
        releaseSeatFixture: () => { seatReleased = true; },
        approveFixture: () => {
          enable();
          if (licenseListener !== undefined) callbacks.get(licenseListener)?.({
            event: "nexora:license", id: 1, payload: null,
          });
        },
        expireLicenseFixture: () => {
          Object.assign(status, {
            state: "license_expired",
            canWrite: false,
            canRefresh: true,
            expires: null,
            licenseExpiresAt: Math.floor(Date.now() / 1000) - 60,
          });
          if (licenseListener !== undefined) callbacks.get(licenseListener)?.({
            event: "nexora:license", id: 1, payload: null,
          });
        },
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: "main" } },
          transformCallback: (callback: (event: unknown) => void) => {
            callbacks.set(++nextCallback, callback);
            return nextCallback;
          },
          invoke: async (command: string, input: { code?: string; event?: string; handler?: number } = {}) => {
            switch (command) {
              case "plugin:event|listen":
                if (input.event === "nexora:license") licenseListener = input.handler;
                return 1;
              case "plugin:event|unlisten":
                return;
              case "security_status":
                return {
                  phase: "plain",
                  protected: false,
                  revision: 1,
                  session: "licensing-qa",
                  metadataAvailable: true,
                };
              case "get_book":
                return mock;
              case "update_configured":
                return false;
              case "plugin:app|version":
                return "1.6.0";
              case "license_status":
                if (controlStartup && !(await hooks.checkLicenseStartup()))
                  throw new Error("Estado de licencia temporalmente inaccesible");
                return { ...status };
              case "plugin:dialog|open":
                await hooks.recordLicenseRecovery();
                return null;
              case "license_activate":
                if (input.code !== code)
                  throw {
                    code: "LICENSE_CODE",
                    message: "Comprueba el código de activación.",
                  };
                if (waitForSeat && !seatReleased)
                  Object.assign(status, { state: "pending_seat", canRefresh: true });
                else if (approval) Object.assign(status, { state: "pending_approval", canRefresh: true });
                else enable();
                return { ...status };
              case "license_refresh":
                if (status.state === "storage_error") {
                  enable();
                  return { ...status };
                }
                if (status.state === "pending_seat") {
                  if (seatReleased) status.state = "pending_approval";
                  return { ...status };
                }
                throw {
                  code: "LICENSE_NETWORK",
                  message: "No se pudo contactar con el servicio de licencias.",
                };
              case "license_deactivate":
                if (status.state === "transfer_pending") {
                  Object.assign(status, { state: "inactive", canRefresh: false });
                  throw {
                    code: "LICENSE_UNLINKED",
                    message: "El equipo ya no figura en esta licencia.",
                  };
                }
                Object.assign(status, {
                  state: "transferred",
                  canWrite: false,
                  canRefresh: false,
                  expires: null,
                  transferAvailable: true,
                  seatUsage: null,
                });
                return { ...status };
              case "license_transfer_code":
                return code;
              default:
                throw new Error("Comando inesperado: " + command);
            }
          },
        },
      });
    },
    { mock, code, pendingTransfer, controlStartup, approval, dated, waitForSeat, storageUnavailable },
  );
}

test("activar, conservar acceso con una caída de red y trasladar una plaza con teclado", async ({
  page,
}) => {
  await fixture(page);
  await page.setViewportSize({ width: 390, height: 650 });
  await page.goto(origin);

  const bookEntry = page.getByRole("button", { name: "Entrada", exact: true });
  await expect(bookEntry).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Preparar informe" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Gestionar licencia" }).press("Enter");
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  const activation = settings.getByLabel("Código de activación", {
    exact: true,
  });

  await activation.fill("inválido");
  await settings.getByRole("button", { name: "Activar equipo" }).press("Enter");
  await expect(settings.getByRole("alert")).toContainText(
    "Comprueba el código",
  );
  await activation.fill(code);
  await settings.getByRole("button", { name: "Activar equipo" }).press("Enter");
  await expect(
    settings.getByRole("heading", { name: "Licencia activa" }),
  ).toBeVisible();
  const details = settings.locator("dl").filter({
    hasText: "Caducidad del permiso sin conexión",
  });
  await expect(details.getByText("2 de 3", { exact: true })).toBeVisible();
  await expect(details).toContainText("1 plaza disponible según la última consulta.");
  await expect(details).toContainText("Sin caducidad");

  await settings
    .getByRole("button", { name: "Actualizar autorización" })
    .press("Enter");
  await expect(settings.getByRole("alert")).toContainText(
    "No se pudo contactar",
  );
  await expect(
    settings.getByRole("heading", { name: "Licencia activa" }),
  ).toBeVisible();
  await expect(details.getByText("2 de 3", { exact: true })).toBeVisible();

  await settings
    .getByRole("button", { name: "Desactivar y trasladar" })
    .press("Enter");
  const confirm = page
    .getByRole("dialog")
    .filter({ hasText: "Desactivar este equipo" });
  await confirm
    .getByRole("button", { name: "Desactivar equipo", exact: true })
    .press("Enter");
  const transfer = settings.getByLabel("Código de traslado", { exact: true });
  await expect(details).toHaveCount(0);
  await expect(transfer).toBeFocused();
  await expect(transfer).toHaveValue(code);
  await settings
    .getByRole("button", { name: "Ocultar código", exact: true })
    .press("Enter");
  await expect(transfer).toHaveCount(0);
  await settings
    .getByRole("button", { name: "Cerrar ventana", exact: true })
    .press("Enter");
  await expect(bookEntry).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Preparar informe" }),
  ).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("el piloto pide activación para abrir un libro nuevo y ofrece recuperar una copia", async ({
  page,
}) => {
  await fixture(page, { empty: true });
  await page.goto(origin);
  await expect(
    page.getByRole("heading", { name: "Licencia de Nexora" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Recuperar libro" }),
  ).toBeEnabled();
  await page.getByLabel("Código de activación", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Activar equipo" }).click();
  await expect(
    page.getByRole("heading", { name: "Empecemos por tu negocio" }),
  ).toBeVisible();
});

test("la vigencia aparece en el libro y tras caducar se mantiene la consulta", async ({ page }) => {
  await fixture(page, { dated: true });
  await page.goto(origin);
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  const licenseNotice = page.locator(".license-notice");
  await expect(licenseNotice).toContainText("La licencia caduca el");
  await expect(page.getByRole("button", { name: "Entrada", exact: true })).toBeEnabled();
  await page.evaluate(() => (window as unknown as { expireLicenseFixture(): void }).expireLicenseFixture());
  await expect(licenseNotice).toContainText("La licencia caducó el");
  await expect(page.getByRole("button", { name: "Entrada", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Preparar informe" })).toBeEnabled();
  await page.getByRole("button", { name: "Gestionar licencia" }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await expect(settings.getByRole("heading", { name: "Licencia caducada" })).toBeVisible();
  const detail = settings.locator("dl").filter({ hasText: "Vigencia de la licencia" });
  await expect(detail).toBeVisible();
  await expect(detail).not.toContainText("Caducidad del permiso sin conexión");
  await expect(settings.getByRole("button", { name: "Actualizar autorización" })).toBeEnabled();
});

test("un equipo sin plaza conserva su código y vuelve a comprobar al liberar una", async ({ page }) => {
  await fixture(page, { empty: true, waitForSeat: true });
  await page.goto(origin);
  const activation = page.getByLabel("Código de activación", { exact: true });
  await activation.fill(code);
  await page.getByRole("button", { name: "Activar equipo", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Todas las plazas están ocupadas" })).toBeVisible();
  await expect(activation).toHaveCount(0);
  const retry = page.getByRole("button", { name: "Comprobar plazas" });
  await retry.click();
  await expect(retry).toBeEnabled();
  await page.evaluate(() => (window as unknown as { releaseSeatFixture(): void }).releaseSeatFixture());
  await retry.click();
  await expect(page.getByRole("heading", { name: "Activación pendiente de aprobación" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await expect(page.getByRole("heading", { name: "Empecemos por tu negocio" })).toBeVisible();
});

test("una lectura lenta o fallida de licencia conserva la recuperación durante el arranque", async ({
  page,
}) => {
  let releaseRead!: (value: boolean) => void;
  const firstRead = new Promise<boolean>((resolve) => (releaseRead = resolve));
  let permitRetry = false;
  let recoveries = 0;
  await page.exposeFunction("checkLicenseStartup", () => permitRetry || firstRead);
  await page.exposeFunction("recordLicenseRecovery", () => recoveries++);
  await fixture(page, { empty: true, controlStartup: true });
  await page.setViewportSize({ width: 390, height: 620 });
  await page.goto(origin);

  const setup = page.getByRole("heading", { name: "Empecemos por tu negocio" });
  const recovery = page.getByRole("button", { name: "Recuperar libro" });
  await expect(page.getByRole("status")).toHaveText("Comprobando la licencia…");
  await expect(setup).toHaveCount(0);
  await recovery.click();
  await expect.poll(() => recoveries).toBe(1);

  releaseRead(false);
  await expect(page.getByRole("alert")).toContainText(
    "No se pudo comprobar la licencia",
  );
  await expect(setup).toHaveCount(0);
  await expect(recovery).toBeEnabled();
  permitRetry = true;
  await page.getByRole("button", { name: "Volver a intentar" }).press("Enter");
  const activation = page.getByLabel("Código de activación", { exact: true });
  await expect(activation).toBeFocused();
  await activation.fill(code);
  await page.getByRole("button", { name: "Activar equipo" }).click();
  await expect(setup).toBeVisible();
});

test("un traslado retirado vuelve a permitir activar el equipo sin habilitar la escritura", async ({
  page,
}) => {
  await fixture(page, { pendingTransfer: true });
  await page.goto(origin);
  const entry = page.getByRole("button", { name: "Entrada", exact: true });
  await expect(entry).toBeDisabled();
  await page.getByRole("button", { name: "Gestionar licencia" }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await settings.getByRole("button", { name: "Completar traslado" }).click();
  await expect(settings.getByRole("alert")).toContainText("El equipo ya no figura");
  const input = settings.getByLabel("Código de activación", { exact: true });
  await expect(input).toBeFocused();
  await settings.getByRole("button", { name: "Cerrar ventana", exact: true }).click();
  await expect(entry).toBeDisabled();
  await page.getByRole("button", { name: "Gestionar licencia" }).click();
  await input.fill(code);
  await settings.getByRole("button", { name: "Activar equipo" }).click();
  await expect(settings.getByRole("heading", { name: "Licencia activa" })).toBeVisible();
  await settings.getByRole("button", { name: "Cerrar ventana", exact: true }).click();
  await expect(entry).toBeEnabled();
});

test("una solicitud pendiente se activa en segundo plano sin volver a pegar el código", async ({ page }) => {
  await fixture(page, { empty: true, approval: true });
  await page.goto(origin);
  const activation = page.getByLabel("Código de activación", { exact: true });
  await activation.fill(code);
  await page.getByRole("button", { name: "Activar equipo", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Activación pendiente de aprobación" })).toBeVisible();
  await expect(activation).toHaveCount(0);
  const setup = page.getByRole("heading", { name: "Empecemos por tu negocio" });
  await expect(setup).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { approveFixture: () => void }).approveFixture());
  await expect(setup).toBeVisible();
});


test("recupera un permiso del Llavero sin pedir otro código", async ({ page }) => {
  await fixture(page, { storageUnavailable: true });
  await page.goto(origin);
  const entry = page.getByRole("button", { name: "Entrada", exact: true });
  await expect(entry).toBeDisabled();
  await page.getByRole("button", { name: "Gestionar licencia" }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await expect(settings.getByRole("heading", { name: "Almacenamiento de licencia no disponible" })).toBeVisible();
  await expect(settings.getByLabel("Código de activación", { exact: true })).toHaveCount(0);
  await settings.getByRole("button", { name: "Reintentar acceso" }).click();
  await expect(settings.getByRole("heading", { name: "Licencia activa" })).toBeVisible();
  await settings.getByRole("button", { name: "Cerrar ventana", exact: true }).click();
  await expect(entry).toBeEnabled();
});
