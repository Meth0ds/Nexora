import type {
  Audit,
  BackupInfo,
  BackupHealth,
  CashCountPage,
  CashCountSnapshot,
  HistoryPage,
  HistoryQuery,
  HistoryRecoveryPreview,
  HistoryRecoverySelection,
  MovementTemplate,
  RecentBackup,
  RestorePreview,
  SecurityHistoryPage,
  SecurityHistoryQuery,
} from "./types";
import { IpcError } from "./ipc-error";
import { call, callBinary, currentBookSession, desktop } from "./ipc-transport";
export {
  call,
  callBinary,
  currentBookSession,
  setBookSession,
  desktop,
  previewOnly,
  usePagedLedger,
} from "./ipc-transport";
import { ledgerClient } from "./ledger-client";
import { reportClient } from "./report-client";
export type { ReportPages } from "./report-client";

export const api = {
  movementTemplates: () => call<MovementTemplate[]>("movement_templates"),
  cashCountSnapshot: () => call<CashCountSnapshot>("cash_count_snapshot"),
  cashCountHistory: (before: number | null) =>
    call<CashCountPage>("cash_count_history", { before }),
  ...ledgerClient,
  history: (query: HistoryQuery) => call<HistoryPage>("history", { query }),
  historyOrder: (operation: string) =>
    call<Audit[]>("history_order", { operation }),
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
  ...reportClient,
};
export async function chooseDirectory(
  title = "Carpeta para las copias de Nexora",
): Promise<string | null> {
  if (!desktop) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const value = await open({
    directory: true,
    multiple: false,
    title,
  });
  return typeof value === "string" ? value : null;
}
export async function exportPath(name: string, session: string | null) {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const ext = name.split(".").at(-1)!;
  const path = await save({
    defaultPath: name,
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  if (path && session !== currentBookSession())
    throw new IpcError({
      code: "BOOK_LOCKED",
      message: "Se cerró la sesión antes de guardar el documento.",
    });
  return path;
}

export async function savePdfWithPassword(
  name: string,
  bytes: Uint8Array,
  password: string,
  session: string | null,
): Promise<boolean> {
  if (!desktop) throw new Error("Abre Nexora en la aplicación de escritorio.");
  if (!session || session !== currentBookSession())
    throw new IpcError({
      code: "BOOK_LOCKED",
      message: "Vuelve a abrir el libro para guardar el PDF.",
    });
  const path = await exportPath(name, session);
  if (!path) return false;

  const credential = new TextEncoder().encode(password);
  try {
    if (credential.length < 1 || credential.length > 127)
      throw new Error(
        "La contraseña del PDF supera el tamaño permitido o está vacía.",
      );
    // Raw IPC holds the password length, UTF-8 bytes and the original PDF.
    const payload = new Uint8Array(1 + credential.length + bytes.length);
    payload[0] = credential.length;
    payload.set(credential, 1);
    payload.set(bytes, 1 + credential.length);
    try {
      await callBinary("write_encrypted_pdf", payload, {
        "x-nexora-path": encodeURIComponent(path),
        "x-nexora-session": session,
      });
    } finally {
      payload.fill(0);
    }
    return true;
  } finally {
    credential.fill(0);
  }
}

export async function saveFile(
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
  session = currentBookSession(),
): Promise<boolean> {
  if (desktop) {
    const ext = name.split(".").at(-1)!;
    const path = await exportPath(name, session);
    if (!path) return false;
    await callBinary("write_export_binary", bytes, {
      "x-nexora-path": encodeURIComponent(path),
      "x-nexora-format": ext,
      ...(session ? { "x-nexora-session": session } : {}),
    });
    return true;
  }
  const blob = new Blob([bytes]);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  return true;
}
