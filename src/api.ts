import type { ReportKind } from "./report-model";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type {
  Action,
  Audit,
  BackupInfo,
  BackupHealth,
  Book,
  HistoryPage,
  HistoryQuery,
  HistoryRecoveryPreview,
  HistoryRecoverySelection,
  Query,
  RecentBackup,
  RestorePreview,
  SecurityHistoryPage,
  SecurityHistoryQuery,
} from "./types";
import { environment } from "./environment";
import { IpcError } from "./ipc-error";
export const desktop = isTauri();
const bridge =
  environment.development && !new URLSearchParams(location.search).has("demo")
    ? "/bridge"
    : undefined;
let bookSession: string | null = null;
export const currentBookSession = () => bookSession;
export function setBookSession(session: string | null) { bookSession = session; }
const guardedCommands = new Set([
  "get_book", "mutate", "mutate_and_get_book", "history", "report_preferences",
  "report_snapshot", "create_backup", "inspect_backup", "restore_backup",
  "history_order", "preview_history_recovery",
  "security_history", "recent_book_backups", "retry_book_backup",
]);
export const previewOnly = !desktop && !bridge;
export async function call<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (desktop) {
    try {
      const session = bookSession;
      const guarded = guardedCommands.has(command);
      const result = await invoke<T>(command, guarded ? { ...args, session } : args);
      if (guarded && session !== bookSession)
        throw new IpcError({ code: "BOOK_LOCKED", message: "La sesión del libro ha cambiado." });
      return result;
    } catch (error) {
      throw new IpcError(error);
    }
  }
  if (bridge) {
    const response = await fetch(`${bridge}/${command}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    const result = await response.json();
    if (!response.ok)
      throw new IpcError(result.error ?? "No se ha completado la operación.");
    return result as T;
  }
  if (command === "get_book")
    return (await import("./preview")).preview(args.query as Query) as T;
  if (command === "default_backup_dir") return "C:\\Nexora\\Copias" as T;
  if (command === "update_configured") return false as T;
  throw new Error(
    "Esta es una vista de demostración. Abre la aplicación de escritorio para guardar datos.",
  );
}
/** Tauri raw-body IPC avoids materializing every file byte as a JSON number. */
export async function callBinary<T>(
  command: string,
  bytes: Uint8Array,
  headers: Record<string, string> = {},
): Promise<T> {
  if (!desktop)
    throw new Error("Esta operación requiere la aplicación de escritorio.");
  try {
    return await invoke<T>(command, bytes, { headers });
  } catch (error) {
    throw new IpcError(error);
  }
}
export const api = {
  book: (query: Query) => call<Book>("get_book", { query }),
  mutate: (action: Action) => call<string>("mutate", { action }),
  mutateAndRead: (action: Action, query: Query) =>
    call<Book>("mutate_and_get_book", { action, query }),
  history: (query: HistoryQuery) => call<HistoryPage>("history", { query }),
  historyOrder: (operation: string) => call<Audit[]>("history_order", { operation }),
  securityHistory: (query: SecurityHistoryQuery) =>
    call<SecurityHistoryPage>("security_history", { query }),
  recentBackups: () => call<RecentBackup[]>("recent_book_backups"),
  retryBackup: () => call<BackupHealth | null>("retry_book_backup"),
  previewHistoryRecovery: (selection: HistoryRecoverySelection) =>
    call<HistoryRecoveryPreview>("preview_history_recovery", { selection }),
  backup: (directory: string) =>
    call<BackupInfo>("create_backup", { directory }),
  inspect: (path: string, credential?: string, recovery?: boolean) =>
    call<RestorePreview>("inspect_backup", { path, credential, recovery }),
  restore: (token: string) => call<void>("restore_backup", { token }),
  snapshot: (query: Query, ids: string[] | null, reportKind: ReportKind) =>
    call<Book>("report_snapshot", {
      query,
      ids,
      reportKind,
    }),
};
export async function chooseDirectory(): Promise<string | null> {
  if (!desktop) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const value = await open({
    directory: true,
    multiple: false,
    title: "Carpeta para las copias de Nexora",
  });
  return typeof value === "string" ? value : null;
}
export async function saveFile(
  name: string,
  bytes: Uint8Array,
  session = bookSession,
): Promise<boolean> {
  if (desktop) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const ext = name.split(".").at(-1)!;
    const path = await save({
      defaultPath: name,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (!path) return false;
    if (session !== bookSession)
      throw new IpcError({ code: "BOOK_LOCKED", message: "Se cerró la sesión antes de guardar el documento." });
    await callBinary("write_export_binary", bytes, {
      "x-nexora-path": encodeURIComponent(path),
      "x-nexora-format": ext,
      ...(session ? { "x-nexora-session": session } : {}),
    });
    return true;
  }
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer]);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  return true;
}
