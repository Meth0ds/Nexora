import { DestroyRef, effect, inject, NgZone, type Signal } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { listen } from "@tauri-apps/api/event";
import { currentBookSession, desktop } from "./api";
import { BookSecurity } from "./book-security.service";
import { BookService } from "./book.service";
import type { BackupHealth } from "./types";

interface SessionActions {
  reset(): void;
  startup(): void;
  settings(): void;
  about(): void;
  updates(): void;
  updateExit(): void;
  progress(
    value: Parameters<
      import("./updater.service").UpdaterService["onProgress"]
    >[0],
  ): void;
  installing(): void;
}

export class BookSession {
  private readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly security = inject(BookSecurity);
  private readonly zone = inject(NgZone);
  private readonly destroy = inject(DestroyRef);
  private showedProtectionNotice = false;
  private displayedSession: string | null = null;
  private displayedLockRevision = 0;

  constructor(
    private readonly protectedScreen: Signal<boolean>,
    actions: SessionActions,
  ) {
    if (desktop) {
      void this.security.connect();
      effect(() => {
        const state = this.security.state();
        if (!state) return;
        const protectedScreen = this.protectedScreen();
        const lockRevision = state.lockRevision ?? 0;
        if (
          this.displayedSession &&
          (protectedScreen || this.displayedLockRevision !== lockRevision)
        ) {
          this.displayedSession = null;
          for (const dialog of this.dialogs.openDialogs) {
            dialog.addPanelClass("nx-session-closing");
          }
          this.dialogs.closeAll();
          this.snack.dismiss();
          this.store.clearSession();
          actions.reset();
        }
        this.displayedLockRevision = lockRevision;
        if (protectedScreen) return;
        if (
          state.session &&
          !["locking", "working", "unlocking"].includes(state.phase) &&
          this.displayedSession !== state.session
        ) {
          const focus = !this.store.book();
          this.displayedSession = state.session;
          if (state.notice && !this.showedProtectionNotice) {
            this.showedProtectionNotice = true;
            this.snack.open(state.notice, "Cerrar");
          }
          if (focus) void actions.startup();
          else void this.store.load();
        }
      });
    } else {
      void this.store.load();
    }
    if (!desktop) return;
    this.nativeEvent("nexora:settings", actions.settings);
    this.nativeEvent("nexora:about", actions.about);
    this.nativeEvent("nexora:updates", actions.updates);
    this.nativeEvent("nexora:update-exit", actions.updateExit);
    this.nativeEvent("nexora:update-progress", actions.progress);
    this.nativeEvent("nexora:update-installing", actions.installing);
    this.nativeEvent<[string, BackupHealth]>(
      "nexora:backup-status",
      ([session, health]) => {
        if (session === currentBookSession())
          this.store.applyBackupHealth(health);
      },
    );
    this.nativeEvent<string>("nexora:security-error", (message) =>
      this.snack.open(message, "Cerrar"),
    );
  }

  private nativeEvent<T>(event: string, action: (payload: T) => void) {
    void listen<T>(event, ({ payload }) => {
      if (!this.destroy.destroyed) this.zone.run(() => action(payload));
    })
      .then((stop) => {
        if (this.destroy.destroyed) stop();
        else this.destroy.onDestroy(stop);
      })
      .catch(() => {});
  }
}
