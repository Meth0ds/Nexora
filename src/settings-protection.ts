import {
  afterNextRender,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
} from "@angular/core";
import { FormControl, FormGroup } from "@angular/forms";
import { MatDialog, MatDialogRef } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import {
  BookSecurity,
  defaultAutoLock,
  type ProtectionChange,
} from "./book-security.service";
import { errorText } from "./ipc-error";
import type { SettingsOperations } from "./settings-operations";
import { UpdaterService } from "./updater.service";

export class SettingsProtection {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly security = inject(BookSecurity);
  private readonly updater = inject(UpdaterService);
  private readonly dialogs = inject(MatDialog);
  private readonly ref = inject(MatDialogRef);

  readonly autoLockForm = new FormGroup({
    enabled: new FormControl(this.savedAutoLock().enabled, {
      nonNullable: true,
    }),
    minutes: new FormControl<number | null>(
      this.savedAutoLock().minutes,
      ({ value }) =>
        Number.isInteger(value) && value >= 1 && value <= 120
          ? null
          : { minutes: true },
    ),
  });

  constructor(
    private readonly operations: SettingsOperations,
    private readonly clearCandidate: () => void,
  ) {}

  hasChanges() {
    const saved = this.savedAutoLock();
    const draft = this.autoLockForm.getRawValue();
    return (
      this.security.state()?.protected === true &&
      (draft.enabled !== saved.enabled || draft.minutes !== saved.minutes)
    );
  }

  private savedAutoLock() {
    return this.security.state()?.autoLock ?? defaultAutoLock;
  }

  async saveAutoLock() {
    if (
      this.operations.busy() ||
      this.updater.locked() ||
      this.security.state()?.phase !== "unlocked"
    )
      return;
    const { enabled, minutes } = this.autoLockForm.getRawValue();
    const control = this.autoLockForm.controls.minutes;
    if (enabled && (minutes === null || control.invalid)) {
      control.markAsTouched();
      this.host.nativeElement
        .querySelector<HTMLInputElement>("#auto-lock-minutes")
        ?.focus();
      return;
    }
    const preference = {
      enabled,
      minutes:
        control.valid && minutes !== null
          ? minutes
          : this.savedAutoLock().minutes,
    };
    const saved = await this.operations.run(
      () => this.security.run("security_set_auto_lock", { preference }),
      "Bloqueo automático guardado.",
      "none",
    );
    if (saved && !this.destroyRef.destroyed)
      this.autoLockForm.reset(preference);
  }

  async changeProtection(change: ProtectionChange, event: Event) {
    if (this.operations.busy() || this.updater.locked()) return;
    const trigger = event.currentTarget as HTMLButtonElement;
    this.operations.busy.set(true);
    try {
      const { SecurityChangeComponent } =
        await import("./security-change.component");
      if (
        this.destroyRef.destroyed ||
        this.dialogs.openDialogs.at(-1) !== this.ref
      )
        return;
      const updated = await firstValueFrom(
        this.dialogs
          .open(SecurityChangeComponent, {
            data: change,
            width: "520px",
            maxWidth: "calc(100vw - 24px)",
            maxHeight: "calc(100dvh - 24px)",
            disableClose: true,
            delayFocusTrap: false,
            restoreFocus: false,
            ariaLabelledBy: "security-change-title",
          })
          .afterClosed(),
      );
      if (updated && !this.destroyRef.destroyed) {
        this.clearCandidate();
        this.operations.message.set(
          change === "disable"
            ? "Cifrado desactivado."
            : "Protección del libro actualizada.",
        );
      }
    } catch (error) {
      if (!this.destroyRef.destroyed)
        this.operations.error.set(errorText(error));
    } finally {
      this.operations.busy.set(false);
      if (!this.destroyRef.destroyed) {
        afterNextRender(
          () => {
            if (this.dialogs.openDialogs.at(-1) !== this.ref) return;
            if (trigger.isConnected && !trigger.disabled) trigger.focus();
            else
              this.host.nativeElement
                .querySelector<HTMLElement>("#encryption-status")
                ?.focus();
          },
          { injector: this.injector },
        );
      }
    }
  }
}
