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
  listenerFailsOnce = false,
  expireOnRecovery = false,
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
  else if (mock.settings) mock.settings.backup_dir = "/tmp/nexora-licensing-fixture";
  await page.addInitScript(
    ({ mock, code, pendingTransfer, controlStartup, approval, dated, waitForSeat, storageUnavailable, listenerFailsOnce, expireOnRecovery }) => {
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
      let rejectLicenseListener = listenerFailsOnce;
      let seatReleased = false;
      let bookWrites = 0;
      let rejectRecovery = expireOnRecovery;
      const currentEntry = {
        id: "licensing-test-entry", date: mock.settings?.opening_date, kind: "expense",
        concept: "Comisión revisada", cents: "2500", category: "", notes: "",
        boxes: [], allocations: [], allocated: false, voided: false, version: 2,
        position: 1, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T11:00:00Z",
      };
      const priorEntry = { ...currentEntry, version: 1, concept: "Comisión inicial", cents: "1000" };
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
      const expire = () => Object.assign(status, {
        state: "license_expired",
        canWrite: false,
        canRefresh: true,
        expires: null,
        licenseExpiresAt: Math.floor(Date.now() / 1000) - 60,
      });
      Object.assign(window, {
        isTauri: true,
        licensingBookWrites: () => bookWrites,
        releaseSeatFixture: () => { seatReleased = true; },
        approveFixture: () => {
          enable();
          if (licenseListener !== undefined) callbacks.get(licenseListener)?.({
            event: "nexora:license", id: 1, payload: null,
          });
        },
        expireLicenseFixture: () => {
          expire();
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
          invoke: async (command: string, input: {
            code?: string;
            event?: string;
            handler?: number;
            action?: { type: string; settings: typeof mock.settings };
          } = {}) => {
            switch (command) {
              case "plugin:event|listen":
                if (input.event === "nexora:license") {
                  if (rejectLicenseListener) {
                    rejectLicenseListener = false;
                    throw new Error("Suscripción temporalmente inaccesible");
                  }
                  licenseListener = input.handler;
                }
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
              case "report_snapshot":
                return mock;
              case "report_preferences":
                return null;
              case "movement_templates":
                return [];
              case "cash_count_snapshot":
                return { id: "licensing-test-count", date: currentEntry.date, expected_cents: "10000" };
              case "history":
                return {
                  current: currentEntry, next_before: null,
                  items: [{
                    id: 1, entry_id: currentEntry.id, action: "edición", affected_count: 1,
                    occurred_at: currentEntry.updated_at,
                    before_json: JSON.stringify(priorEntry), after_json: JSON.stringify(currentEntry),
                  }],
                };
              case "preview_history_recovery":
                return { preview: "licensing-test-review", current: currentEntry, proposed: priorEntry, delta_cents: "1500" };
              case "mutate_and_get_book":
                bookWrites++;
                if (input.action?.type === "recover_history" && rejectRecovery) {
                  rejectRecovery = false;
                  expire();
                }
                if (!status.canWrite) throw { code: "LICENSE_EXPIRED", message: "La licencia ha caducado." };
                return mock;
              case "mutate":
                bookWrites++;
                if (!status.canWrite || input.action?.type !== "save_settings")
                  throw new Error("El libro requiere una autorización de escritura.");
                mock.settings = input.action.settings;
                return "saved";
              case "create_backup":
                return {
                  path: "/tmp/nexora-licensing-fixture/copia.sqlite",
                  business: mock.settings?.business,
                  created_at: "2026-12-01T10:00:00Z",
                  entries: mock.entries.length,
                  opening_date: mock.settings?.opening_date,
                };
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
    { mock, code, pendingTransfer, controlStartup, approval, dated, waitForSeat, storageUnavailable, listenerFailsOnce, expireOnRecovery },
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

test("la suscripción se recupera y lee los cambios ocurridos durante el fallo", async ({ page }) => {
  await page.clock.install();
  await fixture(page, { listenerFailsOnce: true });
  await page.goto(origin);
  const entry = page.getByRole("button", { name: "Entrada", exact: true });
  await expect(page.getByRole("button", { name: "Gestionar licencia" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await expect(entry).toBeDisabled();
  await page.clock.fastForward(15_000);
  await expect(entry).toBeEnabled();
  await page.evaluate(() => (window as unknown as { expireLicenseFixture(): void }).expireLicenseFixture());
  await expect(entry).toBeDisabled();
  await expect(page.getByRole("button", { name: "Preparar informe" })).toBeEnabled();
});

test("una lectura de licencia fallida durante el uso suspende la edición y se puede reintentar", async ({ page }) => {
  let canRead = true;
  await page.exposeFunction("checkLicenseStartup", () => canRead);
  await fixture(page, { controlStartup: true, dated: true });
  await page.goto(origin);
  const entry = page.getByRole("button", { name: "Entrada", exact: true });
  await expect(page.getByRole("button", { name: "Gestionar licencia" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await expect(entry).toBeEnabled();
  await page.getByRole("button", { name: "Gestionar licencia" }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await expect(settings.getByRole("heading", { name: "Licencia activa" })).toBeVisible();

  canRead = false;
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await expect(settings.getByRole("alert")).toContainText("No se pudo comprobar la licencia");
  await expect(settings.getByRole("button", { name: "Desactivar y trasladar" })).toHaveCount(0);
  await settings.getByRole("button", { name: "Cerrar ventana", exact: true }).click();
  await expect(entry).toBeDisabled();
  await expect(page.getByRole("button", { name: "Preparar informe" })).toBeEnabled();
  const retry = page.getByRole("button", { name: "Volver a intentar" });
  await retry.press("Enter");
  await expect(retry).toBeFocused();
  canRead = true;
  await retry.press("Enter");
  await expect(entry).toBeEnabled();
});

test("Ajustes conserva los borradores y permite respaldar el libro en solo lectura", async ({ page }) => {
  await fixture(page, { dated: true });
  await page.goto(origin);
  await expect(page.getByRole("button", { name: "Gestionar licencia" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await page.getByRole("button", { name: "Gestionar licencia" }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await expect(settings.getByRole("heading", { name: "Licencia activa" })).toBeVisible();
  await settings.getByRole("button", { name: "Aplicación", exact: true }).click();
  const searchUpdates = settings.getByRole("checkbox", { name: "Buscar actualizaciones al abrir" });
  const draft = !(await searchUpdates.isChecked());
  await searchUpdates.setChecked(draft);
  await page.evaluate(() => (window as unknown as { expireLicenseFixture(): void }).expireLicenseFixture());
  await expect(searchUpdates).toBeDisabled();
  await settings.getByRole("combobox", { name: "Densidad del libro" }).click();
  await page.getByRole("option", { name: "Compacta", exact: true }).click();
  await settings.getByRole("button", { name: "Guardar preferencias" }).click();
  await expect(page.locator(".app-shell")).toHaveClass(/\bcompact\b/);
  await expect(searchUpdates).toBeChecked({ checked: draft });
  const writes = () => page.evaluate(() => (window as unknown as { licensingBookWrites(): number }).licensingBookWrites());
  expect(await writes()).toBe(0);

  await settings.getByRole("button", { name: "Negocio y apertura", exact: true }).click();
  await expect(settings.getByRole("textbox", { name: /Nombre del negocio/ })).not.toBeEditable();
  await expect(settings.getByRole("button", { name: "Guardar negocio y apertura" })).toBeDisabled();
  await settings.getByRole("button", { name: "Cajas", exact: true }).click();
  await expect(settings.getByRole("textbox", { name: "Nueva caja" })).not.toBeEditable();
  await expect(settings.getByRole("button", { name: "Añadir caja" })).toBeDisabled();
  await settings.getByRole("button", { name: "Copias de seguridad", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Guardar ajustes de copias" })).toBeDisabled();
  await settings.getByRole("button", { name: "Crear copia ahora" }).click();
  await expect(settings.getByText("Copia de seguridad creada y comprobada.")).toBeVisible();

  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await settings.getByRole("button", { name: "Aplicación", exact: true }).click();
  await expect(searchUpdates).toBeEnabled();
  await expect(searchUpdates).toBeChecked({ checked: draft });
  await settings.getByRole("button", { name: "Guardar preferencias" }).click();
  await expect.poll(writes).toBe(1);
});

async function openLicensedBook(page: Page, options?: Parameters<typeof fixture>[1]) {
  await fixture(page, options);
  await page.goto(origin);
  await expect(page.getByRole("button", { name: "Gestionar licencia" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await expect(page.getByRole("button", { name: "Entrada", exact: true })).toBeEnabled();
}

const expireLicense = (page: Page) => page.evaluate(() => (window as unknown as { expireLicenseFixture(): void }).expireLicenseFixture());
const licenseWrites = (page: Page) => page.evaluate(() => (window as unknown as { licensingBookWrites(): number }).licensingBookWrites());

test("en solo lectura se puede preparar un informe sin intentar guardar sus preferencias", async ({ page }) => {
  await fixture(page);
  await page.goto(origin);
  await expect(page.getByRole("button", { name: "Entrada", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Preparar informe", exact: true }).click();
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  await report.getByRole("combobox", { name: "Tipo de informe" }).click();
  await page.getByRole("option", { name: "Resumen diario", exact: true }).click();
  await expect(report.getByRole("button", { name: "Exportar Excel" })).toBeEnabled();
  await report.getByRole("button", { name: "Cerrar ventana" }).click();
  await expect(report).toHaveCount(0);
  expect(await licenseWrites(page)).toBe(0);
  await expect(page.getByText("Las preferencias del informe no se guardaron. El libro está en solo lectura.")).toBeVisible();
});

async function reactivateInEditor(page: Page, editor: ReturnType<Page["getByRole"]>) {
  const manage = editor.getByRole("button", { name: "Gestionar licencia" });
  await manage.press("Enter");
  const license = page.getByRole("dialog", { name: "Licencia de Nexora", exact: true });
  await expect(license.getByRole("heading", { name: "Licencia caducada" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await expect(license.getByRole("heading", { name: "Licencia activa" })).toBeVisible();
  await license.getByRole("button", { name: "Volver", exact: true }).press("Enter");
  await expect(license).toHaveCount(0);
  await expect(manage).toHaveCount(0);
}

test("la salida conserva el borrador al renovar la licencia en el editor", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 650 });
  await openLicensedBook(page);
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Nueva salida" });
  const concept = editor.getByRole("combobox", { name: "Concepto", exact: true });
  await concept.fill("Compra pendiente de guardar");
  await editor.getByLabel("Importe", { exact: true }).fill("14,50");
  const save = editor.getByRole("button", { name: "Guardar", exact: true });
  await expireLicense(page);
  await expect(save).toBeDisabled();
  const manage = editor.getByRole("button", { name: "Gestionar licencia" });
  await manage.press("Enter");
  const license = page.getByRole("dialog", { name: "Licencia de Nexora", exact: true });
  await expect(license.getByRole("heading", { name: "Licencia de Nexora" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(manage).toBeFocused();
  expect(await licenseWrites(page)).toBe(0);
  await reactivateInEditor(page, editor);
  await expect(concept).toHaveValue("Compra pendiente de guardar");
  await expect(editor.getByLabel("Importe", { exact: true })).toHaveValue("14,50");
  await expect(save).toBeFocused();
  expect(await licenseWrites(page)).toBe(0);
  await save.press("Enter");
  await expect(editor).toHaveCount(0);
  expect(await licenseWrites(page)).toBe(1);
});

test("el arqueo conserva el motivo del ajuste al renovar la licencia", async ({ page }) => {
  await openLicensedBook(page);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Cuadrar efectivo" }).click();
  const count = page.getByRole("dialog", { name: "Cuadrar efectivo" });
  await count.getByLabel("Efectivo contado", { exact: true }).fill("90");
  await count.getByRole("button", { name: "Guardar y ajustar el fondo" }).click();
  const reason = count.getByLabel("Motivo del ajuste");
  const confirm = count.getByRole("button", { name: "Confirmar ajuste" });
  await reason.fill("Diferencia en el recuento");
  await expireLicense(page);
  await expect(confirm).toBeDisabled();
  await reactivateInEditor(page, count);
  await expect(confirm).toBeFocused();
  await expect(reason).toHaveValue("Diferencia en el recuento");
  expect(await licenseWrites(page)).toBe(0);
});

test("las plantillas conservan el borrador al renovar la licencia", async ({ page }) => {
  await openLicensedBook(page);
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Plantillas de movimientos" }).click();
  await page.getByRole("dialog", { name: "Plantillas de movimientos" }).getByRole("button", { name: "Nueva plantilla" }).click();
  const template = page.getByRole("dialog", { name: "Nueva plantilla" });
  const name = template.getByLabel("Nombre de la plantilla");
  const save = template.getByRole("button", { name: "Guardar plantilla" });
  await name.fill("Material pendiente");
  await expireLicense(page);
  await expect(save).toBeDisabled();
  await reactivateInEditor(page, template);
  await expect(save).toBeFocused();
  await expect(name).toHaveValue("Material pendiente");
  expect(await licenseWrites(page)).toBe(0);
});

test("el historial conserva la revisión si el motor rechaza la recuperación por caducidad", async ({ page }) => {
  await openLicensedBook(page, { expireOnRecovery: true });
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Historial del libro" }).click();
  const history = page.getByRole("dialog");
  await history.getByRole("button", { name: /Movimiento editado/ }).click();
  await history.getByRole("button", { name: "Historial del movimiento" }).click();
  await history.getByRole("button", { name: /Movimiento editado/ }).click();
  await history.getByRole("button", { name: "Recuperar valores anteriores" }).click();
  await history.getByRole("checkbox", { name: "Importe", exact: true }).check();
  await history.getByRole("button", { name: "Revisar recuperación" }).click();
  const review = history.getByRole("heading", { name: "Así quedará el movimiento" });
  const confirm = history.getByRole("button", { name: "Confirmar recuperación" });
  await expect(review).toBeVisible();
  await confirm.click();
  await expect(confirm).toBeDisabled();
  await expect(review).toBeVisible();
  expect(await licenseWrites(page)).toBe(1);
  const recovery = page.getByRole("dialog", { name: "Recuperar valores" });
  await reactivateInEditor(page, recovery);
  await expect(review).toBeVisible();
  await expect(confirm).toBeFocused();
  expect(await licenseWrites(page)).toBe(1);
  await confirm.press("Enter");
  await expect(history.getByText("Valores recuperados. El cambio está registrado en el historial.")).toBeVisible();
  expect(await licenseWrites(page)).toBe(2);
});

test("si caduca la licencia durante la confirmación de apertura se conserva el borrador", async ({ page }) => {
  await fixture(page, { dated: true });
  await page.goto(origin);
  await expect(page.getByRole("button", { name: "Gestionar licencia" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await page.getByRole("button", { name: "Gestionar licencia" }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  await settings.getByRole("button", { name: "Negocio y apertura", exact: true }).click();
  const opening = settings.getByRole("textbox", { name: /Efectivo inicial/ });
  const save = settings.getByRole("button", { name: "Guardar negocio y apertura" });
  await opening.fill("125,50");
  await save.click();
  const confirm = page.getByRole("dialog", { name: "¿Modificar la apertura?" });
  const apply = confirm.getByRole("button", { name: "Guardar apertura" });
  await expect(apply).toBeVisible();
  await page.evaluate(() => (window as unknown as { expireLicenseFixture(): void }).expireLicenseFixture());
  await expect(page.locator('input[formcontrolname="opening"]')).toHaveJSProperty("readOnly", true);
  await apply.click();
  await expect(confirm).toHaveCount(0);
  await expect(save).toBeDisabled();
  await expect(opening).toHaveValue("125,50");
  const writes = () => page.evaluate(() => (window as unknown as { licensingBookWrites(): number }).licensingBookWrites());
  expect(await writes()).toBe(0);
  await page.evaluate(() => (window as unknown as { approveFixture(): void }).approveFixture());
  await save.click();
  await apply.click();
  await expect.poll(writes).toBe(1);
});
