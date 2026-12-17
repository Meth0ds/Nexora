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
  commercial = false,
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
    ({ mock, code, pendingTransfer, controlStartup, approval, dated, waitForSeat, commercial }) => {
      const hooks = window as unknown as {
        checkLicenseStartup: () => Promise<boolean>;
        recordLicenseRecovery: () => Promise<void>;
      };
      const status = {
        required: true,
        commercial,
        state: pendingTransfer ? "transfer_pending" : "inactive",
        canWrite: false,
        device: "Equipo-de-prueba",
        licenseId: commercial ? "07e3c2b9-98d2-485e-a447-9cdba751b242" : null as string | null,
        protection: "hardware",
        expires: null as number | null,
        licenseExpiresAt: null as number | null,
        canRefresh: pendingTransfer,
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
        expires: commercial ? Math.floor(Date.now()/1000) + 72*3600 : dated ? deadline : deadline + 20 * 86400,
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
        scheduleReduction: () => {
          Object.assign(status, {seatUsage:{total:5, occupied:3, target:2, reductionAt:deadline}});
          if (licenseListener !== undefined) callbacks.get(licenseListener)?.({
            event: "nexora:license", id: licenseListener, payload: null,
          });
        },
        adminChange: (state: "revoked" | "suspended") => {
          Object.assign(status,{state,canWrite:false,canRefresh:state==="suspended",expires:null});
          if(licenseListener!==undefined) callbacks.get(licenseListener)?.({
            event:"nexora:license",id:licenseListener,payload:null,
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
                  transferAvailable: !commercial,
                  reservedUntil: commercial ? status.expires : null,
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
    { mock, code, pendingTransfer, controlStartup, approval, dated, waitForSeat, commercial },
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

test("licencia comercial distingue edición, permiso local y plazas en dos tamaños", async ({
  page,
}, testInfo) => {
  await fixture(page, { commercial: true });
  await page.goto(origin);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await expect(page.getByRole("menuitem", { name: "Historial del libro" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Actualizaciones" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Gestionar licencia" }).click();
  const view = page.locator("nx-license");
  await expect(view.getByText("Solo consulta")).toBeVisible();
  await expect(view.getByText(/invitación es de un solo uso/)).toBeVisible();
  await view.screenshot({ path: testInfo.outputPath("activation.png") });
  await view.getByLabel("Código de activación", { exact: true }).fill(code);
  await view.getByRole("button", { name: "Activar equipo" }).click();
  await expect(view.getByText("Edición habilitada")).toBeVisible();
  await expect(
    view.getByRole("progressbar", { name: "Ocupación de plazas" }),
  ).toHaveAttribute("aria-valuenow", /^66|^67/);
  await expect(
    view.getByRole("button", { name: "Retirar este equipo" }),
  ).toBeVisible();
  await expect(view.getByText(/Tiempo restante/)).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1280 });
    await expect
      .poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await view.screenshot({
      path: testInfo.outputPath("license-" + width + ".png"),
    });
    await view.locator("summary").click();
    const support = view.getByText("Clave protegida por hardware");
    await support.scrollIntoViewIfNeeded();
    await expect(support).toBeInViewport();
    await expect(
      view.getByRole("button", { name: "Copiar licencia" }),
    ).toBeVisible();
    await view.locator("summary").click();
  }
  const transition = (state: "suspended" | "revoked") =>
    page.evaluate(
      (value) =>
        (
          window as unknown as { adminChange: (state: string) => void }
        ).adminChange(value),
      state,
    );
  await transition("suspended");
  await expect(
    view.getByRole("heading", { name: "Licencia suspendida" }),
  ).toBeVisible();
  await expect(
    view.getByRole("button", { name: "Actualizar autorización" }),
  ).toBeEnabled();
  await transition("revoked");
  await expect(
    view.getByRole("heading", { name: "Licencia revocada" }),
  ).toBeVisible();
  await expect(
    view.getByRole("button", { name: "Retirar este equipo" }),
  ).toHaveCount(0);
  await expect(
    view.getByLabel("Código de activación", { exact: true }),
  ).toBeVisible();
});

test("cancelar la sustitución conserva la solicitud y limpia el código", async ({
  page,
}) => {
  await fixture(page, { empty: true, commercial: true, approval: true });
  await page.goto(origin);
  const input = page.getByLabel("Código de activación", { exact: true });
  await input.fill(code);
  await input.press("Enter");
  const change = page.getByRole("button", { name: "Usar otro código" });
  await change.click();
  await input.fill("prueba");
  await page.getByRole("button", { name: "Cancelar cambio" }).click();
  await expect(change).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Comprobar aprobación" }),
  ).toBeEnabled();
  await change.click();
  await expect(input).toHaveValue("");
});

test("una reducción programada bloquea altas y la devolución indica el fin de reserva", async ({
  page,
}) => {
  await fixture(page, { commercial: true });
  await page.goto(origin);
  await page.getByRole("button", { name: "Gestionar licencia" }).click();
  const view = page.locator("nx-license");
  await view.getByLabel("Código de activación", { exact: true }).fill(code);
  await view.getByRole("button", { name: "Activar equipo" }).click();
  await expect(view.getByText("Edición habilitada")).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { scheduleReduction: () => void }
    ).scheduleReduction(),
  );
  await expect(view.getByText("3 de 5")).toBeVisible();
  await expect(view.getByText(/0 plazas disponibles/)).toBeVisible();
  await expect(
    view.getByText(/Nuevo límite · 2 plazas desde el/),
  ).toBeVisible();
  await view.getByRole("button", { name: "Retirar este equipo" }).click();
  await expect(page.getByText("Vencimiento del permiso local")).toBeVisible();
  await page
    .getByRole("button", { name: "Desactivar equipo", exact: true })
    .click();
  await expect(view.getByText(/Fin de la reserva de esta plaza/)).toBeVisible();
  await expect(view.getByLabel("Código de traslado")).toHaveCount(0);
  await expect(
    view.getByLabel("Código de activación", { exact: true }),
  ).toBeVisible();
});
