import { invoke, isTauri } from "@tauri-apps/api/core";
import { environment } from "./environment";
import { IpcError } from "./ipc-error";
import type { Query } from "./types";

export const desktop = isTauri();
const bridge =
  environment.development && !new URLSearchParams(location.search).has("demo")
    ? "/bridge"
    : undefined;
let bookSession: string | null = null;
export const currentBookSession = () => bookSession;
export function setBookSession(session: string | null) {
  bookSession = session;
}
const guardedCommands = new Set([
  "get_book",
  "mutate",
  "mutate_and_get_book",
  "history",
  "report_preferences",
  "open_ledger",
  "ledger_page",
  "ledger_entry",
  "update_ledger_selection",
  "review_ledger_selection",
  "mutate_and_open_ledger",
  "cancel_book_job",
  "pending_allocations",
  "named_reports",
  "monthly_budget",
  "report_snapshot",
  "create_backup",
  "inspect_backup",
  "restore_backup",
  "prepare_report_pages",
  "report_page",
  "release_report_pages",
  "begin_stream_export",
  "begin_xlsx_sheet",
  "write_xlsx_rows",
  "finish_stream_export",
  "history_order",
  "preview_history_recovery",
  "security_history",
  "recent_book_backups",
  "retry_book_backup",
  "security_set_auto_lock",
  "find_legacy_backups",
  "encrypt_legacy_backup",
  "trash_legacy_backup",
  "correction_links",
  "preview_correction",
  "cash_count_snapshot",
  "cash_count_history",
  "movement_templates",
  "possible_duplicate",
  "operations",
  "book_control",
  "review_items",
  "recycle_list",
  "voided_movements",
  "day_review",
  "saved_queries",
  "compare_periods",
  "movement_attachments",
  "attachment_bytes",
  "export_attachment",
  "import_sheet",
  "preview_import",
  "commit_import",
  "import_batches",
  "recurrences",
  "delete_book",
  "restore_deleted_book",
  "purge_deleted_book",
]);
export const previewOnly = !desktop && !bridge;
export const usePagedLedger =
  desktop ||
  (!!bridge && new URLSearchParams(location.search).get("ledger") === "paged");
export async function call<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (desktop) {
    try {
      const session = bookSession;
      const guarded = guardedCommands.has(command);
      const result = await invoke<T>(
        command,
        guarded ? { ...args, session } : args,
      );
      if (guarded && session !== bookSession)
        throw new IpcError({
          code: "BOOK_LOCKED",
          message: "La sesión del libro ha cambiado.",
        });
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
