import { expect, test } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";
import type { ProtectionSnapshot } from "../../src/book-security.service";

const password = "Una contraseña ficticia muy larga";
const recovery = "1234-5678-9ABC-DABC";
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
                throw new Error("Comando de prueba desconocido: " + command);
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
  await expect(sections).toHaveCount(5);
  for (const item of await sections.all()) {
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
  await dialog.getByLabel("Nueva contraseña", { exact: true }).fill(password);
  await dialog
    .getByLabel("Repite la contraseña", { exact: true })
    .fill("Una contraseña que no coincide");
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await expect(dialog.getByText("Las contraseñas no coinciden.")).toBeVisible();
  await dialog
    .getByLabel("Repite la contraseña", { exact: true })
    .fill(password.normalize("NFD"));
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await expect(dialog.getByText(recovery, { exact: true })).toBeVisible();
  await dialog
    .getByLabel("Introduce la clave que has guardado", { exact: true })
    .fill(recovery);
  await dialog
    .getByRole("button", { name: "Cifrar el libro", exact: true })
    .click();
  await expect(
    settings.getByText("Cifrado activado", { exact: true }),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);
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
  await renewal.getByRole("button", { name: "Cancelar", exact: true }).click();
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
      };
      let selections = 0;
      let inspections = 0;
      let previewDiscarded = false;
      Object.assign(window, {
        isTauri: true,
        recoveryCounts: () => ({ selections, inspections }),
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
                if (args.credential !== password)
                  throw {
                    code: "BAD_CREDENTIAL",
                    message: "La contraseña actual no es correcta.",
                  };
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
                throw new Error("Comando de prueba desconocido: " + command);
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
  await confirm
    .getByRole("button", { name: "Recuperar libro", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Confirma el acceso al libro",
  });
  const field = dialog.getByLabel("Contraseña", { exact: true });
  await field.fill("una contraseña incorrecta");
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "La contraseña actual no es correcta.",
  );
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();

  await field.fill(password);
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
