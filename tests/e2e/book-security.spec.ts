import AxeBuilder from "@axe-core/playwright";
import { currentReport } from "./report-navigation";
import { expect, test, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";
import type { ProtectionSnapshot } from "../../src/book-security.service";

const password = "Una contraseña ficticia muy larga";
const recovery = "1234-5678-9ABC-DABC";
const replacementRecovery = "9876-5432-1ABC-DABC";
const book = preview({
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

/** Colours are only final once the entrance animations have ended. */
async function expectAccessible(page: Page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          animation.effect?.getTiming().iterations === Infinity,
      ),
  );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

test("muestra la hora exacta de Seguridad y permite reintentar y comprobar copias", async ({
  page,
}, info) => {
  await page.addInitScript((fixture) => {
    let active = {
      revision: "saved-revision",
      local_at: null as string | null,
      external_at: null as string | null,
      local_current: false,
      external_current: false,
      blocked: true,
      local_error: "No se pudo escribir la copia local.",
      external_error: "Destino desconectado.",
    };
    const attempt = {
      id: 21,
      occurred_at: "2026-12-03T08:20:30.456Z",
      method: "rescue_key",
      outcome: "rejected",
      operation: "recover_password",
      code: "BAD_CREDENTIAL",
    };
    const plainCopy = "/Volumes/Copias/Nexora-diciembre.sqlite";
    let attemptsToRead = 0;
    let encryptions = 0;
    let retirements = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          switch (command) {
            case "plugin:event|listen":
              return 1;
            case "plugin:event|unlisten":
            case "plugin:resources|close":
              return;
            case "plugin:app|version":
              return "1.5.11";
            case "update_configured":
              return false;
            case "license_status":
              return { required: false, state: "disabled", canWrite: true };
            case "security_status":
              return {
                phase: "unlocked",
                protected: true,
                session: "test",
                revision: 1,
                operation: null,
                step: null,
                cancellable: false,
                message: null,
                errorCode: null,
                notice: null,
                metadataAvailable: true,
              };
            case "get_book":
              return {
                ...fixture,
                settings: fixture.settings && {
                  ...fixture.settings,
                  backup_dir: "/Volumes/Copias",
                },
                backup_health: active,
              };
            case "history":
              return { items: [], next_before: null, current: null };
            case "security_history": {
              const { method, outcome } = args.query as {
                method: string | null;
                outcome: string | null;
              };
              return {
                items:
                  (method && method !== attempt.method) ||
                  (outcome && outcome !== attempt.outcome)
                    ? []
                    : [attempt],
                next_before: null,
                missed: false,
              };
            }
            case "retry_book_backup":
              active = {
                ...active,
                local_at: attempt.occurred_at,
                external_at: active.local_current ? attempt.occurred_at : null,
                local_current: true,
                external_current: active.local_current,
                blocked: false,
                local_error: "",
                external_error: active.local_current
                  ? ""
                  : active.external_error,
              };
              return active;
            case "recent_book_backups":
              return [
                {
                  path: "C:\\Copias\\reciente.nexora",
                  created_at: attempt.occurred_at,
                  encrypted: true,
                },
                {
                  path: plainCopy,
                  created_at: attempt.occurred_at,
                  encrypted: false,
                },
              ];
            case "inspect_backup":
              if (args.path !== plainCopy)
                throw {
                  code: "CREDENTIAL_REQUIRED",
                  message: "La copia está cifrada.",
                };
              if (++attemptsToRead === 1)
                throw new Error("La carpeta de copias no está disponible.");
              return {
                path: plainCopy,
                token: "verified-plain-copy",
                business: "Libro de diciembre",
                created_at: attempt.occurred_at,
                entries: 24,
                opening_date: "2026-10-01",
                encrypted: false,
              };
            case "restore_backup":
              throw new Error("No se pudo escribir la copia de recuperación.");
            case "find_legacy_backups":
              if (args.session !== "test" || !args.directory)
                throw new Error("Falta la sesión");
              return [{ path: plainCopy, modified: attempt.occurred_at }];
            case "encrypt_legacy_backup":
              if (args.path !== plainCopy || args.session !== "test")
                throw new Error("Copia incorrecta");
              return {
                path: "/Volumes/Copias/Nexora-cifrada.nexora",
                token: `verified-copy-${++encryptions}`,
              };
            case "trash_legacy_backup":
              if (
                args.token !== `verified-copy-${encryptions}` ||
                args.session !== "test"
              )
                throw new Error("Falta la comprobación de la copia");
              if (++retirements === 1)
                throw {
                  code: "LEGACY_BACKUP_CHANGED",
                  message: "La copia cifrada ha cambiado.",
                };
              return;
            case "discard_backup_preview":
              return;
            default:
              throw new Error("Comando inesperado: " + command);
          }
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    });
  }, book);
  await page.goto("http://127.0.0.1:1422");
  await expect(
    page.getByText("Último cambio guardado · Copia pendiente"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Entrada", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Reintentar copia", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Entrada", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Más acciones del libro" }).click();
  await page.getByRole("menuitem", { name: "Historial del libro" }).click();
  const history = page.getByRole("dialog", { name: "Historial del libro" });
  await history.getByRole("radio", { name: "Seguridad" }).click();
  await expect(
    history.getByText("Credencial incorrecta", { exact: true }).last(),
  ).toBeVisible();
  await history.getByText("Detalles", { exact: true }).click();
  await expect(
    history.getByText("2026-12-03T08:20:30.456Z", { exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 630 });
  const method = history.getByRole("combobox", { name: "Método" });
  await method.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(
    page.getByRole("option", { name: "Clave de emergencia" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(history).toBeVisible();
  await expect(method).toBeFocused();
  await method.press("Enter");
  await page.getByRole("option", { name: "Contraseña", exact: true }).click();
  await expect(
    history.getByText(
      "No hay intentos fallidos registrados para esta consulta.",
    ),
  ).toBeVisible();
  await method.click();
  await page.getByRole("option", { name: "Todos" }).click();
  const outcome = history.getByRole("combobox", { name: "Resultado" });
  await outcome.click();
  await page.getByRole("option", { name: "Intento aplazado" }).click();
  await expect(
    history.getByText(
      "No hay intentos fallidos registrados para esta consulta.",
    ),
  ).toBeVisible();
  await outcome.click();
  await page.getByRole("option", { name: "Todos" }).click();
  await expect(
    history.getByText("Credencial incorrecta", { exact: true }).last(),
  ).toBeVisible();
  await history.getByRole("button", { name: "Cerrar" }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Revisar copias" }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes", exact: true });
  const local = settings
    .locator(".backup-status-item")
    .filter({ hasText: "Copia local" });
  const external = settings
    .locator(".backup-status-item")
    .filter({ hasText: "Copia en la carpeta configurada" });
  await expect(local.getByText("Al día", { exact: true })).toBeVisible();
  await expect(
    external.getByText("Requiere atención", { exact: true }),
  ).toBeVisible();
  await settings
    .getByRole("button", { name: "Revisar carpeta de copias" })
    .click();
  const legacy = settings.getByRole("list", {
    name: "Copias de Nexora sin cifrar",
  });
  const encrypt = legacy.getByRole("button", {
    name: "Cifrar Nexora-diciembre.sqlite",
  });
  const retire = legacy.getByRole("button", {
    name: "Enviar a la papelera Nexora-diciembre.sqlite",
  });
  await expect(retire).toHaveCount(0);
  await encrypt.click();
  await expect(legacy.getByText("Copia cifrada y verificada")).toBeVisible();
  await retire.click();
  const confirmation = page.getByRole("dialog", {
    name: "¿Enviar el original a la papelera?",
  });
  await confirmation.getByRole("button", { name: "Cancelar" }).click();
  await expect(confirmation).toBeHidden();
  await expect(legacy.getByText("Copia cifrada y verificada")).toBeVisible();
  await retire.click();
  await confirmation
    .getByRole("button", { name: "Enviar a la papelera" })
    .click();
  await expect(
    settings.getByText("La copia cifrada ha cambiado."),
  ).toBeVisible();
  await expect(retire).toHaveCount(0);
  await encrypt.click();
  await retire.click();
  await confirmation
    .getByRole("button", { name: "Enviar a la papelera" })
    .click();
  await expect(legacy).toHaveCount(0);
  await expect(
    settings.getByText("Nexora-diciembre.sqlite se ha enviado a la papelera."),
  ).toBeVisible();
  await settings.getByRole("radio", { name: "Restaurar", exact: true }).click();
  await page.getByRole("button", { name: "Ver copias recientes" }).click();
  const copies = page.getByRole("dialog", {
    name: "Copias recientes del equipo",
  });
  await expect(copies.getByText("Cifrada")).toBeVisible();
  await expect(copies.getByText("Sin cifrar", { exact: true })).toBeVisible();
  await expect(
    copies.getByRole("button", { name: "Comprobar reciente.nexora" }),
  ).toBeEnabled();
  await copies.screenshot({
    path: info.outputPath("copias-recientes.png"),
    animations: "disabled",
  });
  await copies
    .getByRole("button", { name: "Comprobar reciente.nexora" })
    .click();
  const credential = page.getByRole("dialog", {
    name: "Copia cifrada",
    exact: true,
  });
  await expect(
    credential.getByText("reciente.nexora", { exact: true }),
  ).toBeVisible();
  const backupPassword = credential.getByLabel("Contraseña", { exact: true });
  const reveal = credential.getByRole("button", {
    name: "Mostrar contenido de «Contraseña»",
  });
  await expect(reveal).toBeDisabled();
  await backupPassword.fill("Contraseña de prueba");
  await reveal.click();
  await expect(backupPassword).toHaveAttribute("type", "text");
  const recoveryMethod = credential.getByRole("checkbox", {
    name: "Usar clave de emergencia",
  });
  await recoveryMethod.press("Space");
  const backupKey = credential.getByLabel("Clave de emergencia", {
    exact: true,
  });
  await expect(recoveryMethod).toBeFocused();
  await expect(backupKey).toHaveValue("");
  await backupKey.fill("Clave de prueba");
  await expect(backupKey).toHaveAttribute("type", "password");
  await credential.screenshot({
    path: info.outputPath("clave-de-copia.png"),
    animations: "disabled",
  });
  await backupKey.press("Escape");
  await expect(credential).toHaveCount(0);
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Ver copias recientes" }).click();
  await copies
    .getByRole("button", { name: "Comprobar Nexora-diciembre.sqlite" })
    .click();
  const inspectionError = settings.locator("#backup-operation-error");
  const retryInspection = settings.getByRole("button", {
    name: "Comprobar de nuevo",
  });
  await expect(inspectionError).toContainText("Nexora-diciembre.sqlite");
  await expect(retryInspection).toBeFocused();
  await page.keyboard.press("Enter");
  const verified = settings.getByRole("region", { name: "Copia comprobada" });
  await expect(
    verified.getByRole("heading", { name: "Copia comprobada" }),
  ).toBeFocused();
  await expect(verified).toContainText("Libro de diciembre");
  await expect(verified).toContainText("Nexora-diciembre.sqlite");
  await verified.screenshot({
    path: info.outputPath("copia-comprobada.png"),
    animations: "disabled",
  });
  const restoreCopy = verified.getByRole("button", {
    name: "Restaurar copia",
    exact: true,
  });
  await restoreCopy.press("Enter");
  const confirm = page.getByRole("dialog", { name: "¿Restaurar esta copia?" });
  await expect(
    confirm.getByText("Nexora-diciembre.sqlite", { exact: true }),
  ).toBeVisible();
  await page.locator(".restore-card button").dispatchEvent("click");
  await expect(confirm).toHaveCount(1, { timeout: 1000 });
  await confirm.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(verified).toBeVisible();
  await expect(restoreCopy).toBeFocused();
  await restoreCopy.press("Enter");
  await confirm
    .getByRole("button", { name: "Restaurar copia", exact: true })
    .click();
  await expect(inspectionError).toContainText(
    "No se ha podido restaurar Nexora-diciembre.sqlite",
  );
  await expect(retryInspection).toBeFocused();
  await expect(verified).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(
    verified.getByRole("heading", { name: "Copia comprobada" }),
  ).toBeFocused();
  await settings.getByRole("radio", { name: "Copias", exact: true }).click();
  await settings
    .getByRole("button", { name: "Reintentar copia", exact: true })
    .press("Enter");
  await expect(external.getByText("Al día", { exact: true })).toBeVisible();
  await expect(
    settings.getByRole("button", { name: "Comprobar copias", exact: true }),
  ).toBeFocused();
});

test("guarda el bloqueo del equipo y cierra los ajustes cuando vence la sesión", async ({
  page,
}) => {
  await page.addInitScript((fixture) => {
    const listeners = new Map<number, (event: unknown) => void>();
    let securityListener = 0;
    let locked = false;
    let revision = 1;
    let lockRevision = 0;
    let session = "protected-session";
    let delayedBook: Promise<typeof fixture> | undefined;
    let finishBook: (() => void) | undefined;
    let preference = { enabled: false, minutes: 5 };
    let failSave = true;
    const activity: unknown[] = [];
    const state = () => ({
      phase: locked ? "locked" : "unlocked",
      protected: true,
      session: locked ? null : session,
      revision,
      lockRevision,
      operation: null,
      step: null,
      cancellable: false,
      message: null,
      errorCode: null,
      notice: null,
      metadataAvailable: true,
      autoLock: preference,
      autoLockError: null,
      autoLocked: locked,
    });
    const publish = () => {
      revision++;
      listeners.get(securityListener)?.({ payload: state() });
    };
    Object.assign(window, {
      isTauri: true,
      expireIdleSession() {
        locked = true;
        lockRevision++;
        publish();
      },
      replaceIdleSession() {
        lockRevision++;
        session = "session-after-missed-lock";
        delayedBook = new Promise((resolve) => {
          finishBook = () => resolve(fixture);
        });
        publish();
      },
      resumeBookRead() {
        finishBook?.();
      },
      lastIdleActivity: () => activity.at(-1),
      __TAURI_INTERNALS__: {
        transformCallback(callback: (event: unknown) => void) {
          const id = listeners.size + 1;
          listeners.set(id, callback);
          return id;
        },
        async invoke(command: string, args: Record<string, unknown> = {}) {
          switch (command) {
            case "plugin:event|listen":
              if (args.event === "nexora:security")
                securityListener = Number(args.handler);
              return Number(args.handler);
            case "plugin:event|unlisten":
              return;
            case "plugin:app|version":
              return "1.5.13";
            case "update_configured":
              return false;
            case "license_status":
              return { required: false, state: "disabled", canWrite: true };
            case "security_status":
              return state();
            case "get_book":
              return delayedBook ?? fixture;
            case "report_preferences":
              return null;
            case "report_snapshot":
              return fixture;
            case "security_activity":
              activity.push(args.session);
              return;
            case "security_set_auto_lock":
              if (args.session !== session)
                throw new Error("Sesión incorrecta");
              if (failSave) {
                failSave = false;
                throw {
                  code: "SECURITY_IO",
                  message: "No se pudo guardar el ajuste.",
                };
              }
              preference = args.preference as typeof preference;
              publish();
              return;
            case "security_unlock":
              session = "renewed-session";
              locked = false;
              publish();
              return;
            default:
              throw new Error("Comando inesperado: " + command);
          }
        },
      },
    });
  }, book);
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto("http://127.0.0.1:1422");
  const settings = page.getByRole("dialog", { name: "Ajustes" });
  const openSecurity = async () => {
    await page.getByRole("button", { name: "Ajustes", exact: true }).click();
    await settings
      .getByRole("button", { name: "Seguridad", exact: true })
      .click();
  };
  await openSecurity();
  const toggle = settings.getByRole("switch", {
    name: "Bloquear por inactividad",
  });
  const minutes = settings.getByRole("spinbutton", {
    name: "Minutos de inactividad",
  });
  const save = settings.getByRole("button", {
    name: "Guardar bloqueo automático",
  });
  await expect(toggle).not.toBeChecked();
  await toggle.press("Space");
  await expect(minutes).toHaveValue("5");
  await settings.getByRole("button", { name: "30 min" }).click();
  await expect(minutes).toHaveValue("30");
  await expect(
    settings.getByRole("button", { name: "30 min", pressed: true }),
  ).toBeVisible();
  await minutes.fill("1.5");
  await save.click();
  await expect(
    settings.getByText("Introduce un número entero entre 1 y 120."),
  ).toBeVisible();
  await expect(minutes).toBeFocused();
  await minutes.fill("12");
  await save.click();
  await expect(settings.getByRole("alert")).toContainText(
    "No se pudo guardar el ajuste.",
  );
  await expect(minutes).toHaveValue("12");
  await save.click();
  await expect(
    settings.getByText("Bloqueo automático guardado."),
  ).toBeVisible();
  await expect(save).toBeDisabled();
  await page.keyboard.press("Tab");
  await expect
    .poll(() => page.evaluate(() => (window as any).lastIdleActivity()))
    .toBe("protected-session");
  await page.evaluate(() => (window as any).expireIdleSession());
  await expect(settings).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("El libro se ha bloqueado por inactividad."),
  ).toBeVisible();
  await page
    .getByLabel("Contraseña del libro", { exact: true })
    .fill("Contraseña de prueba");
  await page
    .getByRole("button", { name: "Desbloquear libro", exact: true })
    .click();
  await openSecurity();
  await expect(toggle).toBeChecked();
  await expect(minutes).toHaveValue("12");
  await expect
    .poll(() => page.evaluate(() => (window as any).lastIdleActivity()))
    .toBe("renewed-session");
  await toggle.click();
  await expect(minutes).toHaveCount(0);
  // The message of the previous save keeps its place, so nothing moves.
  await toggle.evaluate((element) => {
    const heights = new Set<number>();
    (window as any).togglePlaces = heights;
    const watch = () => {
      heights.add(Math.round(element.getBoundingClientRect().y));
      if (element.isConnected) requestAnimationFrame(watch);
    };
    watch();
  });
  await save.click();
  await expect(save).toBeDisabled();
  await expect(toggle).toBeEnabled();
  await expect(
    settings.getByText("Bloqueo automático guardado."),
  ).toBeVisible();
  expect(
    await page.evaluate(() => [...(window as any).togglePlaces]),
  ).toHaveLength(1);
  await toggle.click();
  await expect(minutes).toHaveValue("12");
  await page.evaluate(() => (window as any).replaceIdleSession());
  await expect(settings).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Abriendo tu libro…", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => (window as any).resumeBookRead());
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
  await page.evaluate(() => {
    let started = 0;
    let terminated = 0;
    Object.assign(window, {
      reportWorkerCounts: () => ({ started, terminated }),
      Worker: class {
        postMessage() {
          started++;
        }
        terminate() {
          terminated++;
        }
      },
    });
  });
  await currentReport(page);
  await expect
    .poll(() => page.evaluate(() => (window as any).reportWorkerCounts()))
    .toEqual({
      started: 1,
      terminated: 0,
    });
  await page.evaluate(() => (window as any).replaceIdleSession());
  await expect
    .poll(() => page.evaluate(() => (window as any).reportWorkerCounts()))
    .toEqual({
      started: 1,
      terminated: 1,
    });
  await page.evaluate(() => (window as any).resumeBookRead());
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
});

for (const setup of ["encrypted", "plain"] as const) {
  test(`primera apertura en Windows con opción ${setup}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(
      ({ book, setup, password, recovery, replacementRecovery }) => {
        const listeners = new Map<number, (event: unknown) => void>();
        const events = new Map<number, string>();
        let id = 0;
        let settings: typeof book.settings = null;
        let state: ProtectionSnapshot = {
          phase: "plain",
          protected: false,
          revision: 0,
          session: "plain",
          operation: null,
          step: null,
          cancellable: false,
          message: null,
          errorCode: null,
          notice: null,
          metadataAvailable: true,
          autoLock: { enabled: false, minutes: 5 },
          autoLockError: null,
          autoLocked: false,
        };
        const probe = { readsBlocked: true, writes: 0, generated: 0 };
        function openProtectedBook() {
          state = {
            ...state,
            revision: 1,
            phase: "unlocked",
            protected: true,
            session: "protected",
          };
          for (const [eventId, event] of events) {
            if (event === "nexora:security")
              listeners.get(eventId)?.({ event, id: eventId, payload: state });
          }
        }
        Object.assign(window, {
          isTauri: true,
          __nexoraSetupProbe: probe,
          __TAURI_INTERNALS__: {
            transformCallback(callback: (event: unknown) => void) {
              listeners.set(++id, callback);
              return id;
            },
            async invoke(command: string, args: Record<string, unknown> = {}) {
              switch (command) {
                case "plugin:event|listen":
                  events.set(Number(args.handler), String(args.event));
                  return args.handler;
                case "plugin:event|unlisten":
                  events.delete(Number(args.eventId));
                  return;
                case "default_backup_dir":
                  return "C:\\Copias";
                case "license_status":
                  return { required: false, state: "disabled", canWrite: true };
                case "security_status":
                  return state;
                case "get_book":
                case "open_ledger": {
                  if (args.session !== state.session)
                    throw new Error("Sesión incorrecta");
                  if (state.protected && probe.readsBlocked)
                    throw new Error("Lectura temporalmente interrumpida");
                  const summary = { ...book, settings };
                  if (command === "get_book") return summary;
                  return {
                    view: "setup",
                    summary,
                    movement_count: 0,
                    page: {
                      cursor: { view: "setup", page: 0 },
                      start: 0,
                      entries: [],
                      has_previous: false,
                      has_next: false,
                    },
                  };
                }
                case "security_new_code":
                  probe.generated++;
                  return probe.generated === 1 ? recovery : replacementRecovery;
                case "security_initialize_book": {
                  if (
                    setup !== "encrypted" ||
                    args.session !== "plain" ||
                    settings
                  )
                    throw new Error(
                      "No se puede volver a inicializar el libro",
                    );
                  const request = args.request as {
                    settings: typeof book.settings;
                    password: string;
                    recovery: string;
                    confirmation: string;
                  };
                  const expectedCode =
                    probe.generated === 1 ? recovery : replacementRecovery;
                  if (
                    request.password !== password ||
                    request.recovery !== expectedCode ||
                    request.confirmation !== expectedCode
                  )
                    throw new Error("La clave de emergencia no coincide.");
                  settings = request.settings;
                  probe.writes++;
                  openProtectedBook();
                  return;
                }
                case "mutate":
                  if (setup !== "plain")
                    throw new Error("Se intentó crear un libro sin cifrar");
                  settings = (args.action as { settings: typeof book.settings })
                    .settings;
                  probe.writes++;
                  return "settings";
                case "update_configured":
                  return false;
                default:
                  throw new Error("Comando inesperado: " + command);
              }
            },
          },
          __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        });
      },
      { book, setup, password, recovery, replacementRecovery },
    );
    const probe = () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __nexoraSetupProbe: {
                readsBlocked: boolean;
                writes: number;
                generated: number;
              };
            }
          ).__nexoraSetupProbe,
      );
    await page.goto("http://127.0.0.1:1422");
    const next = page.getByRole("button", { name: "Continuar", exact: true });
    await page
      .getByLabel("Nombre del negocio o del libro")
      .fill("Libro de prueba");
    await page.getByLabel("Efectivo inicial (€)").fill("25");
    await next.click();
    await expect(
      page.getByRole("heading", { name: "Tus cajas de venta" }),
    ).toBeFocused();
    await next.click();
    await expect(page.getByLabel("Carpeta de copias")).toHaveValue(
      "C:\\Copias",
    );
    await next.click();
    await expect(
      page.getByRole("heading", { name: "Protege tu libro" }),
    ).toBeFocused();
    await expect(next).toBeDisabled();
    const choice = page.getByRole("radio", {
      name:
        setup === "encrypted"
          ? /Cifrar con contraseña/
          : /Continuar sin cifrar/,
    });
    await choice.press("Space");
    await expect(choice).toBeChecked();
    const create = page.getByRole("button", {
      name: "Crear libro",
      exact: true,
    });
    if (setup === "plain") {
      await next.click();
      await create.click();
      await expect(
        page.getByRole("heading", { name: "Libro de caja" }),
      ).toBeVisible();
      expect(await probe()).toMatchObject({ writes: 1, generated: 0 });
      return;
    }
    await expect(next).toBeEnabled();
    await next.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Elige una contraseña" }),
    ).toBeFocused();
    const passwordField = page.getByLabel("Contraseña del libro", {
      exact: true,
    });
    const repeated = page.getByLabel("Repite la contraseña", { exact: true });
    await passwordField.fill("muy corta");
    await repeated.fill("muy corta");
    await next.click();
    await expect(passwordField).toBeFocused();
    await expect(
      page.getByText(/Elige una contraseña de al menos 15 caracteres/),
    ).toBeVisible();
    await passwordField.fill(password);
    await repeated.fill("Otra contraseña ficticia");
    await next.click();
    await expect(repeated).toBeFocused();
    await expect(page.getByText("Las contraseñas no coinciden.")).toBeVisible();
    await repeated.fill(password);
    await next.click();
    await expect(
      page.getByRole("heading", { name: "Guarda tu clave de emergencia" }),
    ).toBeFocused();
    await expect(
      page.getByLabel("Clave de emergencia", { exact: true }),
    ).toHaveText(recovery);
    const confirmation = page.getByLabel(
      "Introduce la clave que has guardado",
      { exact: true },
    );
    await expect(next).toBeDisabled();
    await confirmation.fill("clave equivocada");
    await next.click();
    await expect(
      page.getByText("La clave de emergencia no coincide con la que"),
    ).toBeVisible();
    await expect(confirmation).toBeFocused();
    expect(await probe()).toMatchObject({ writes: 0, generated: 1 });
    await page.getByRole("button", { name: "Generar otra clave" }).click();
    await expect(
      page.getByLabel("Clave de emergencia", { exact: true }),
    ).toHaveText(replacementRecovery);
    await expect(next).toBeDisabled();
    await confirmation.fill(recovery);
    await next.click();
    await expect(
      page.getByText("La clave de emergencia no coincide con la que"),
    ).toBeVisible();
    expect(await probe()).toMatchObject({ writes: 0, generated: 2 });
    await confirmation.fill(replacementRecovery.toLowerCase());
    await next.click();
    await expect(
      page.getByRole("heading", { name: "Revisa tu libro" }),
    ).toBeFocused();
    // The engine has the last word about the key.
    await create.click();
    await expect(
      page.getByText("La clave de emergencia no coincide.", { exact: true }),
    ).toBeVisible();
    await expect(confirmation).toBeFocused();
    await expect(confirmation).toHaveValue("");
    expect(await probe()).toMatchObject({ writes: 0, generated: 2 });
    await confirmation.fill(replacementRecovery);
    await next.click();
    await create.click();
    const refresh = page.getByRole("button", { name: "Actualizar libro" });
    await expect(refresh).toBeEnabled();
    await expect(
      page.getByLabel("Clave de emergencia", { exact: true }),
    ).toHaveCount(0);
    await page.evaluate(() => {
      (
        window as unknown as { __nexoraSetupProbe: { readsBlocked: boolean } }
      ).__nexoraSetupProbe.readsBlocked = false;
    });
    await refresh.click();
    await expect(
      page.getByRole("heading", { name: "Libro de caja" }),
    ).toBeVisible();
    expect(await probe()).toMatchObject({ writes: 1, generated: 2 });
  });
}

test("cifra desde Ajustes y bloquea el libro sin mostrar datos ni aceptar eventos atrasados", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.emulateMedia({ colorScheme: "dark" });

  await page.addInitScript(
    ({ book, password, recovery }) => {
      const listeners = new Map<number, (event: unknown) => void>();
      const events = new Map<number, string>();
      let nextId = 0;
      let state: ProtectionSnapshot = {
        phase: "plain",
        protected: false,
        revision: 0,
        session: "plain",
        operation: null,
        step: null,
        cancellable: false,
        message: null,
        errorCode: null,
        notice: null,
        metadataAvailable: true,
        autoLock: { enabled: false, minutes: 5 },
        autoLockError: null,
        autoLocked: false,
      };
      function emit(payload: ProtectionSnapshot) {
        for (const [id, event] of events)
          if (event === "nexora:security")
            listeners.get(id)?.({ event, id, payload });
      }
      function change(patch: Partial<ProtectionSnapshot>) {
        state = { ...state, ...patch, revision: state.revision + 1 };
        emit(state);
      }
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback(callback: (event: unknown) => void) {
            const id = ++nextId;
            listeners.set(id, callback);
            return id;
          },
          async invoke(command: string, args: Record<string, unknown> = {}) {
            switch (command) {
              case "plugin:event|listen": {
                const id = Number(args.handler);
                events.set(id, String(args.event));
                return id;
              }
              case "plugin:event|unlisten":
                events.delete(Number(args.eventId));
                return;
              case "plugin:dialog|open":
                return "/tmp/otra carpeta";
              case "create_backup": {
                if (args.directory !== "/tmp/otra carpeta")
                  throw new Error("Destino alternativo incorrecto");
                return {
                  path: "/tmp/otra carpeta/copia.nexora",
                  business: book.settings?.business,
                  entries: 0,
                  opening_date: book.settings?.opening_date,
                  created_at: "2026-11-18T11:00:00Z",
                };
              }
              case "license_status":
                return { required: false, state: "disabled", canWrite: true };
              case "security_status":
                return state;
              case "update_configured":
                return false;
              case "get_book":
                if (state.session && args.session === state.session)
                  return book;
                throw { code: "BOOK_LOCKED", message: "Desbloquea el libro." };
              case "security_new_code":
                if (
                  args.change !== "enable" &&
                  args.current !==
                    (args.change === "recover_password" ? recovery : password)
                )
                  throw {
                    code: "BAD_CREDENTIAL",
                    message: "La credencial actual no es correcta.",
                  };
                return recovery;
              case "security_change":
                if (
                  (args.request as { confirmation: string }).confirmation !==
                  recovery
                )
                  throw {
                    code: "OPERATION_FAILED",
                    message: "La clave de emergencia no coincide.",
                  };
                if (
                  (args.request as { change: string }).change ===
                  "renew_recovery"
                )
                  throw {
                    code: "WRITE_COMMITTED",
                    committed: true,
                    message:
                      "La limpieza de la generación anterior sigue pendiente.",
                  };
                change({
                  phase: "unlocked",
                  protected: true,
                  session: "protected",
                });
                return;
              case "security_lock": {
                const older = state;
                change({ phase: "locking", step: "closing" });
                change({ phase: "locked", step: null, session: null });
                emit(older);
                return;
              }
              case "security_unlock":
                if (args.credential !== password)
                  throw {
                    code: "BAD_CREDENTIAL",
                    message:
                      "La contraseña o clave de emergencia no es correcta.",
                  };
                change({ phase: "unlocked", session: "reopened" });
                return;
              default:
                throw new Error("Comando inesperado: " + command);
            }
          },
        },
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      });
    },
    { book, password, recovery },
  );

  await page.goto("http://127.0.0.1:1422");
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes" });
  const sections = settings.getByRole("navigation").getByRole("button");
  await expect(sections).toHaveText([
    "Negocio y apertura",
    "Cajas",
    "Categorías y reglas",
    "Presupuestos",
    "Avisos",
    "Apariencia",
    "Espacio de trabajo",
    "Atajos de teclado",
    "Copias de seguridad",
    "Seguridad",
    "Papelera",
    "Actualizaciones",
    "Restablecer",
  ]);
  for (const item of await sections.all()) {
    await item.scrollIntoViewIfNeeded();
    await expect(item).toBeInViewport();
  }
  await settings
    .getByRole("button", { name: "Copias de seguridad", exact: true })
    .click();
  await settings.getByRole("button", { name: "Crear en otra carpeta" }).click();
  await expect(
    settings.getByText("/tmp/otra carpeta/copia.nexora", { exact: true }),
  ).toBeVisible();
  await settings.getByRole("button", { name: "Volver a Ajustes" }).click();
  await settings
    .getByRole("button", { name: "Seguridad", exact: true })
    .click();
  await settings
    .getByRole("button", { name: "Cifrar el libro", exact: true })
    .click();

  const dialog = page.getByRole("dialog", { name: "Cifrar el libro" });
  const newPassword = dialog.getByLabel("Nueva contraseña", { exact: true });
  const repeatedPassword = dialog.getByLabel("Repite la contraseña", {
    exact: true,
  });
  await newPassword.fill("ñu".normalize("NFD"));
  await expect(dialog.getByText("Faltan 13 caracteres")).toBeVisible();
  await newPassword.fill("a".repeat(14));
  await expect(dialog.getByText("Falta 1 carácter")).toBeVisible();
  await newPassword.fill(password);
  await expect(dialog.getByText("Longitud suficiente")).toBeVisible();
  await repeatedPassword.fill("Una contraseña que no coincide");
  await expect(dialog.getByText("Las dos son iguales")).toHaveCount(0);
  await expect(newPassword).toHaveValue(password);
  await expect(repeatedPassword).toHaveValue("Una contraseña que no coincide");
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await expect(dialog.getByText("Las contraseñas no coinciden.")).toBeVisible();
  await expect(repeatedPassword).toBeFocused();
  await repeatedPassword.fill(password.normalize("NFD"));
  await expect(dialog.getByText("Las dos son iguales")).toBeVisible();
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await expect(dialog.getByText(recovery, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Atrás", exact: true }).click();
  await expect(newPassword).toHaveValue(password);
  await expect(repeatedPassword).toHaveValue("");
  await repeatedPassword.fill(password);
  await dialog.getByRole("button", { name: "Continuar" }).click();
  const confirmation = dialog.getByLabel(
    "Introduce la clave que has guardado",
    { exact: true },
  );
  const encrypt = dialog.getByRole("button", {
    name: "Cifrar el libro",
    exact: true,
  });
  await confirmation.fill("Una clave equivocada");
  await encrypt.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "La clave de emergencia no coincide.",
  );
  await expect(confirmation).toHaveValue("");
  await expect(confirmation).toBeFocused();
  await expect(dialog.getByText("La clave coincide")).toHaveCount(0);
  await confirmation.fill(recovery.toLowerCase());
  await expect(dialog.getByText("La clave coincide")).toBeVisible();
  await expectAccessible(page);
  await confirmation.fill(recovery);
  await dialog
    .getByRole("button", { name: "Cifrar el libro", exact: true })
    .click();
  await expect(
    settings.getByText("Cifrado activado", { exact: true }),
  ).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await expectAccessible(page);
  await settings
    .getByRole("button", { name: "Renovar clave de emergencia", exact: true })
    .click();
  const renewal = page.getByRole("dialog", {
    name: "Renovar clave de emergencia",
  });
  await renewal
    .getByLabel("Contraseña actual", { exact: true })
    .fill("Contraseña incorrecta");
  await renewal.getByRole("button", { name: "Continuar" }).click();
  await expect(renewal.getByRole("alert")).toContainText(
    "La credencial actual no es correcta.",
  );
  await expect(renewal.locator(".recovery-code")).toHaveCount(0);
  await renewal.getByLabel("Contraseña actual", { exact: true }).fill(password);
  await renewal.getByRole("button", { name: "Continuar" }).click();
  await expect(renewal.locator(".recovery-code")).toHaveText(recovery);
  await renewal
    .getByLabel("Introduce la clave que has guardado", { exact: true })
    .press("Escape");
  await expect(renewal).toHaveCount(0);
  const renewTrigger = settings.getByRole("button", {
    name: "Renovar clave de emergencia",
    exact: true,
  });
  await expect(renewTrigger).toBeFocused();
  await renewTrigger.click();
  await renewal.getByLabel("Contraseña actual", { exact: true }).fill(password);
  await renewal.getByRole("button", { name: "Continuar" }).click();
  await renewal
    .getByLabel("Introduce la clave que has guardado", { exact: true })
    .fill(recovery);
  const saveRenewal = renewal.getByRole("button", {
    name: "Renovar clave de emergencia",
    exact: true,
  });
  await saveRenewal.click();
  await expect(renewal.getByRole("alert")).toContainText(
    "La limpieza de la generación anterior sigue pendiente.",
  );
  await expect(
    renewal.getByText("El cambio de protección está guardado."),
  ).toBeVisible();
  await expect(renewal.locator("input, .recovery-code")).toHaveCount(0);
  await expect(saveRenewal).toHaveCount(0);
  const closeRenewal = renewal.getByRole("button", {
    name: "Cerrar",
    exact: true,
  });
  await expect(closeRenewal).toBeFocused();
  await closeRenewal.click();
  await expect(renewal).toHaveCount(0);
  await settings.getByRole("button", { name: "Cerrar ventana" }).click();

  await page
    .getByRole("button", { name: "Bloquear libro", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Tu libro está bloqueado" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toHaveCount(0);
  const input = page.getByLabel("Contraseña del libro", { exact: true });
  await expect(input).toBeFocused();
  await input.fill("Contraseña incorrecta");
  await input.press("Enter");
  await expect(
    page.getByText("La contraseña o clave de emergencia no es correcta."),
  ).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Usar clave de emergencia" }),
  ).toBeVisible();
  expect(
    await page.locator("body").evaluate((body) => body.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "Usar clave de emergencia" }).click();
  const reset = page.getByRole("dialog", { name: "Recuperar el acceso" });
  await reset
    .getByLabel("Clave de emergencia actual", { exact: true })
    .fill("1111-2222");
  await reset.getByLabel("Nueva contraseña", { exact: true }).fill(password);
  await reset
    .getByLabel("Repite la contraseña", { exact: true })
    .fill(password);
  await reset.getByRole("button", { name: "Continuar" }).click();
  await expect(reset.getByRole("alert")).toContainText(
    "La credencial actual no es correcta.",
  );
  await expect(reset.locator(".recovery-code")).toHaveCount(0);
  await reset
    .getByLabel("Clave de emergencia actual", { exact: true })
    .fill(recovery);
  await reset.getByRole("button", { name: "Continuar" }).click();
  await expect(reset.locator(".recovery-code")).toHaveText(recovery);
  await reset.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(reset).toHaveCount(0);
  await input.fill(password);
  await input.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
});

test("reintenta la credencial del libro sin seleccionar ni comprobar otra vez la copia", async ({
  page,
}) => {
  await page.addInitScript(
    ({ book, password }) => {
      const events = new Map<string, number>();
      const callbacks = new Map<number, (event: unknown) => void>();
      let state: ProtectionSnapshot = {
        phase: "recovery",
        protected: true,
        revision: 0,
        session: null,
        operation: null,
        step: null,
        cancellable: false,
        message: "El libro está dañado.",
        errorCode: "SECURITY_DAMAGED",
        notice: null,
        metadataAvailable: true,
        autoLock: { enabled: false, minutes: 5 },
        autoLockError: null,
        autoLocked: false,
      };
      let selections = 0;
      let inspections = 0;
      let previewDiscarded = false;
      let finishCredentialCheck: () => void = () => {};
      Object.assign(window, {
        isTauri: true,
        recoveryCounts: () => ({ selections, inspections }),
        finishCredentialCheck: () => finishCredentialCheck(),
        __TAURI_INTERNALS__: {
          transformCallback(callback: (event: unknown) => void) {
            const id = callbacks.size + 1;
            callbacks.set(id, callback);
            return id;
          },
          async invoke(command: string, args: Record<string, unknown> = {}) {
            switch (command) {
              case "plugin:event|listen":
                events.set(String(args.event), Number(args.handler));
                return args.handler;
              case "license_status":
                return { required: false, state: "disabled", canWrite: true };
              case "security_status":
                return state;
              case "update_configured":
                return false;
              case "plugin:dialog|open":
                selections++;
                return "/tmp/ejemplo.sqlite";
              case "inspect_backup":
                inspections++;
                return {
                  path: args.path,
                  token: "fixture-preview",
                  business: book.settings?.business,
                  entries: 20,
                  opening_date: "2026-10-01",
                  created_at: "2026-11-18T12:00:00Z",
                  encrypted: false,
                };
              case "recover_book": {
                if (args.token !== "fixture-preview" || previewDiscarded)
                  throw new Error("La comprobación de la copia caducó.");
                if (args.credential !== password) {
                  await new Promise<void>((resolve) => {
                    finishCredentialCheck = resolve;
                  });
                  throw {
                    code: "BAD_CREDENTIAL",
                    message: "La contraseña actual no es correcta.",
                  };
                }
                state = {
                  ...state,
                  phase: "locked",
                  revision: 1,
                  message: null,
                  errorCode: null,
                };
                const event = "nexora:security";
                const id = events.get(event)!;
                callbacks.get(id)?.({ event, id, payload: state });
                return;
              }
              case "discard_backup_preview":
                previewDiscarded = true;
                return;
              default:
                throw new Error("Comando inesperado: " + command);
            }
          },
        },
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      });
    },
    { book, password },
  );

  await page.goto("http://127.0.0.1:1422");
  const restore = page.getByRole("button", {
    name: "Restaurar desde una copia",
  });
  await restore.click();
  const confirm = page.getByRole("dialog", { name: "¿Recuperar el libro?" });
  await expect(
    confirm.getByText("ejemplo.sqlite", { exact: true }),
  ).toBeVisible();
  await confirm
    .getByRole("button", { name: "Recuperar libro", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Confirma el acceso al libro",
  });
  const field = dialog.getByLabel("Contraseña", { exact: true });
  await field.fill("una contraseña incorrecta");
  await dialog
    .getByRole("button", { name: "Mostrar contenido de «Contraseña»" })
    .click();
  await expect(field).toHaveAttribute("type", "text");
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await expect(dialog.getByRole("status")).toContainText(
    "Comprobando acceso al libro",
  );
  await field.press("Escape");
  await expect(dialog).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { finishCredentialCheck: () => void }
    ).finishCredentialCheck(),
  );
  await expect(dialog.getByRole("alert")).toContainText(
    "La contraseña actual no es correcta.",
  );
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("type", "password");

  await field.fill(password);
  await expect(field).toHaveAttribute("type", "password");
  await field.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Tu libro está bloqueado" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as unknown as { recoveryCounts: () => unknown }).recoveryCounts(),
    ),
  ).toEqual({ selections: 1, inspections: 1 });
});
