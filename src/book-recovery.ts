import type { MatDialog } from "@angular/material/dialog";
import { open } from "@tauri-apps/plugin-dialog";
import { firstValueFrom } from "rxjs";
import { backupReviewDetails } from "./backup-display";
import type { BookSecurity } from "./book-security.service";
import type { BookService } from "./book.service";
import { ConfirmComponent } from "./confirm.component";
import {
  discardBackup,
  inspectBackup,
  recoverWithBookCredential,
} from "./security-backup.component";

export async function recoverFromCopy(
  dialogs: MatDialog,
  security: BookSecurity,
  store: BookService,
  isCurrent: () => boolean,
  recentPath?: string,
) {
  const path =
    recentPath ??
    (await open({
      multiple: false,
      title: "Seleccionar copia de recuperación",
      filters: [{ name: "Copia de Nexora", extensions: ["sqlite", "nexora"] }],
    }));
  if (typeof path !== "string" || !isCurrent()) return;
  const copy = await inspectBackup(dialogs, path);
  if (!copy) return;
  try {
    if (!isCurrent()) return;
    const protectedBook = security.state()?.protected ?? false;
    const verifyBook = protectedBook && security.state()?.metadataAvailable;
    const yes = await firstValueFrom(
      dialogs
        .open(ConfirmComponent, {
          data: {
            title: "¿Recuperar el libro?",
            message:
              protectedBook && !verifyBook
                ? "El libro recuperado se abrirá con las credenciales de esta copia cifrada."
                : copy.encrypted && !protectedBook
                  ? "El libro restaurado quedará sin cifrar porque la protección está desactivada en este equipo."
                  : "Se sustituirá el libro actual.",
            details: backupReviewDetails(copy),
            action: "Recuperar libro",
          },
          width: "460px",
          maxWidth: "calc(100vw - 24px)",
          maxHeight: "calc(100dvh - 24px)",
        })
        .afterClosed(),
    );
    if (!yes || !isCurrent()) return;
    if (verifyBook) {
      await recoverWithBookCredential(dialogs, copy.token);
      return;
    }
    await security.run("recover_book", { token: copy.token });
    if (!protectedBook) await store.load();
  } finally {
    void discardBackup(copy);
  }
}
