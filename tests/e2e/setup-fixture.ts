import type { Page } from "@playwright/test";
import { preview } from "../../src/preview";

const query = {
  from: "",
  to: "",
  search: "",
  boxes: [],
  kinds: [],
  categories: [],
  min_cents: "",
  max_cents: "",
  allocation: "",
  state: "active",
} as unknown as Parameters<typeof preview>[0];

export const recoveryKey =
  "1a2b-3c4d-5e6f-7a8b-9c0d-1e2f-3a4b-5c6d-7e8f-9a0b-1c2d-3e4f-5a6b-7c8d-9e0f-1a2b-3c4d";

/** Desktop edition with a new, empty book. Records what would be written. */
export async function desktopSetup(page: Page, failure?: string) {
  const writes: { command: string; args: Record<string, unknown> }[] = [];
  await page.exposeFunction(
    "recordSetup",
    (command: string, args: Record<string, unknown>) =>
      void writes.push({ command, args }),
  );
  await page.addInitScript(
    ({ book, key, failure }) => {
      let settings: unknown = null;
      let id = 0;
      const state = {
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
      const record = (command: string, args: object) =>
        (
          window as unknown as {
            recordSetup: (command: string, args: object) => Promise<void>;
          }
        ).recordSetup(command, args);
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => ++id,
          async invoke(command: string, args: Record<string, unknown> = {}) {
            switch (command) {
              case "plugin:event|listen":
                return 1;
              case "plugin:event|unlisten":
                return;
              case "default_backup_dir":
                return "/Users/ana/Documents/Copias de Nexora";
              case "plugin:dialog|open":
                return "/Volumes/Disco externo/Nexora";
              case "license_status":
                return { required: false, state: "disabled", canWrite: true };
              case "security_status":
                return state;
              case "security_new_code":
                return key;
              case "update_configured":
                return false;
              case "mutate":
              case "security_initialize_book":
                await record(command, args);
                if (failure)
                  throw { code: "OPERATION_FAILED", message: failure };
                settings = (args.action as { settings: unknown }).settings;
                return "settings";
              case "get_book":
                return { ...book, settings };
              case "open_ledger":
                return {
                  view: "setup",
                  summary: { ...book, settings },
                  movement_count: 0,
                  page: {
                    cursor: { view: "setup", page: 0 },
                    start: 0,
                    entries: [],
                    has_previous: false,
                    has_next: false,
                  },
                };
              default:
                throw new Error("Comando inesperado: " + command);
            }
          },
        },
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      });
    },
    { book: preview(query), key: recoveryKey, failure },
  );
  return writes;
}
