import { DestroyRef, inject, signal, type WritableSignal } from "@angular/core";
import { FormControl } from "@angular/forms";
import { MatDialog, MatDialogRef } from "@angular/material/dialog";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { api, desktop } from "./api";
import { backupFileName } from "./backup-display";
import { errorText } from "./ipc-error";
import { discardBackup, inspectBackup } from "./security-backup.component";
import type { RestorePreview } from "./types";
import { UpdaterService } from "./updater.service";

/** Owns the inspected copy and disposes native previews that are no longer in use. */
export class SettingsCopyInspection {
  private readonly destroyRef = inject(DestroyRef);
  private readonly updater = inject(UpdaterService);
  private inspectionRevision = 0;
  readonly candidate = signal<RestorePreview | null>(null);
  readonly path = new FormControl("", { nonNullable: true });
  readonly checking = signal("");
  readonly problem = signal<{
    heading: string;
    message: string;
    canRetry: boolean;
  } | null>(null);

  constructor(
    private readonly dialogs: MatDialog,
    private readonly ref: MatDialogRef<unknown>,
    private readonly busy: WritableSignal<boolean>,
    private readonly resetFeedback: () => void,
    private readonly focus: (selector: string) => void,
  ) {
    this.destroyRef.onDestroy(() => this.clearCandidate());
    this.path.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        ++this.inspectionRevision;
        this.clearCandidate();
        this.problem.set(null);
      });
  }

  clearCandidate() {
    const candidate = this.candidate();
    this.candidate.set(null);
    if (desktop && candidate) void discardBackup(candidate);
  }

  async pickRestore() {
    if (this.busy() || this.updater.locked()) return;
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        filters: [
          { name: "Copia de Nexora", extensions: ["sqlite", "nexora"] },
        ],
        title: "Seleccionar copia de Nexora",
      });
      if (typeof path === "string" && !this.destroyRef.destroyed) {
        this.path.setValue(path);
        await this.inspect();
      }
    } catch (e) {
      if (!this.destroyRef.destroyed) this.showInspectionError(e);
    }
  }
  async pickRecentRestore() {
    if (this.busy() || this.updater.locked()) return;
    try {
      const { chooseRecentBackup } = await import("./recent-backups.component");
      if (
        this.destroyRef.destroyed ||
        this.dialogs.openDialogs.at(-1) !== this.ref
      )
        return;
      const path = await chooseRecentBackup(this.dialogs);
      if (!path || this.destroyRef.destroyed) return;
      this.path.setValue(path);
      await this.inspect();
    } catch (error) {
      if (!this.destroyRef.destroyed) this.showInspectionError(error);
    }
  }
  async inspect() {
    if (this.busy() || this.updater.locked() || this.destroyRef.destroyed)
      return;
    const revision = ++this.inspectionRevision;
    const path = this.path.value;
    if (!path.trim()) return;
    this.clearCandidate();
    this.checking.set(backupFileName(path));
    this.busy.set(true);
    this.resetFeedback();
    try {
      const inspected = desktop
        ? await inspectBackup(this.dialogs, path)
        : await api.inspect(path);
      if (!inspected) return;
      if (this.destroyRef.destroyed || revision !== this.inspectionRevision) {
        if (desktop) void discardBackup(inspected);
        return;
      }
      this.problem.set(null);
      this.candidate.set(inspected);
      this.focus("#backup-review-title");
    } catch (error) {
      if (!this.destroyRef.destroyed && revision === this.inspectionRevision)
        this.showInspectionError(error, path);
    } finally {
      this.checking.set("");
      this.busy.set(false);
    }
  }
  private showInspectionError(error: unknown, path?: string) {
    this.showProblem(
      path
        ? "No se ha podido comprobar " + backupFileName(path)
        : "No se ha podido seleccionar la copia",
      errorText(error),
      !!path,
    );
  }
  showProblem(heading: string, message: string, canRetry: boolean) {
    this.problem.set({ heading, message, canRetry });
    this.focus(canRetry ? "#backup-retry" : "#backup-operation-error");
  }
}
