import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonModule } from "@angular/material/button";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  MatDialogModule,
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogRef,
  MatDialogState,
} from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { api, call } from "./api";
import { BookSecurity, protectionSteps } from "./book-security.service";
import { errorCode, errorText } from "./ipc-error";
import { backupFileName } from "./backup-display";
import { SecurityCredentialComponent } from "./security-credential.component";
import type { RestorePreview } from "./types";
import { ErrorMessage, Icon } from "./ui";
import { ProtectionArtComponent } from "./protection-art.component";

type BackupCredential = { secret: string; recovery: boolean };
type CredentialDialogData =
  { kind: "backup"; path: string } | { kind: "book"; token: string };
type BookRecoveryResult = true | { failure: unknown };

@Component({
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatProgressBarModule,
    ErrorMessage,
    Icon,
    ProtectionArtComponent,
    SecurityCredentialComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="security-hero">
      <nx-protection-art [state]="busy() ? 'working' : 'closed'" />
      <div>
        <h2 id="backup-credential-title" mat-dialog-title>
          {{
            data.kind === "backup"
              ? "Copia cifrada"
              : "Confirma el acceso al libro"
          }}
        </h2>
        <p>
          {{
            data.kind === "backup"
              ? "Usa la contraseña o la clave que estaba vigente al crear la copia."
              : "Confirma su contraseña o clave actual para conservar la protección."
          }}
        </p>
      </div>
    </div>
    <mat-dialog-content class="security-content">
      @if (data.kind === "backup") {
        <p class="file">
          <nx-icon name="file" /><strong>{{ fileName(data.path) }}</strong>
        </p>
      }
      <nx-error [message]="error()" />
      <form
        id="backup-credential-form"
        class="fields"
        (submit)="submit($event)"
      >
        <nx-security-credential
          [label]="recovery() ? 'Clave de emergencia' : 'Contraseña'"
          [fieldName]="recovery() ? 'recovery-key' : 'password'"
          [autocomplete]="recovery() ? 'off' : 'current-password'"
          [busy]="busy()"
          [(value)]="secret"
        />
        <mat-checkbox
          [checked]="recovery()"
          [disabled]="busy()"
          (change)="switchMode($event.checked)"
          >Usar clave de emergencia</mat-checkbox
        >
      </form>
      @if (busy()) {
        <p role="status">{{ progress() }}</p>
        <mat-progress-bar mode="indeterminate" [attr.aria-label]="progress()" />
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end" class="security-actions">
      @if (data.kind === "book" && busy() && security.state()?.cancellable) {
        <button
          mat-button
          type="button"
          [disabled]="cancelling()"
          (click)="cancel()"
        >
          {{ cancelling() ? "Cancelando…" : "Cancelar operación" }}
        </button>
      } @else {
        <button mat-button [disabled]="busy()" (click)="ref.close()">
          Cancelar
        </button>
      }
      <button
        mat-flat-button
        type="submit"
        form="backup-credential-form"
        [disabled]="busy()"
      >
        {{ data.kind === "backup" ? "Comprobar copia" : "Continuar" }}
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: "./security-dialog.scss",
})
export class SecurityBackupComponent {
  readonly data = inject<CredentialDialogData>(MAT_DIALOG_DATA);
  readonly ref = inject(MatDialogRef<SecurityBackupComponent>);
  private readonly destroy = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly security = inject(BookSecurity);
  readonly cancelling = signal(false);
  readonly recovery = signal(false);
  readonly secret = signal("");
  readonly busy = signal(false);
  readonly error = signal("");
  readonly fileName = backupFileName;

  constructor() {
    this.destroy.onDestroy(() => this.secret.set(""));
    this.ref
      .beforeClosed()
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        this.secret.set("");
      });
    this.ref
      .keydownEvents()
      .pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event.key !== "Escape" || event.defaultPrevented || this.busy())
          return;
        event.preventDefault();
        this.ref.close();
      });
  }

  switchMode(value: boolean) {
    this.secret.set("");
    this.recovery.set(value);
    this.error.set("");
  }

  progress() {
    return this.data.kind === "book"
      ? (protectionSteps[this.security.state()?.step ?? ""] ??
          "Comprobando acceso al libro…")
      : "Comprobando la copia…";
  }

  async cancel() {
    const operation = this.security.state()?.operation;
    if (!operation || this.cancelling()) return;
    this.cancelling.set(true);
    try {
      await call("security_cancel", { operation });
    } catch (error) {
      this.cancelling.set(false);
      this.error.set(errorText(error));
    }
  }

  async submit(event: Event) {
    event.preventDefault();
    if (this.busy()) return;
    const credential: BackupCredential = {
      secret: this.secret(),
      recovery: this.recovery(),
    };
    this.secret.set("");
    this.busy.set(true);
    this.error.set("");
    try {
      if (this.data.kind === "book") {
        await this.security.run("recover_book", {
          token: this.data.token,
          credential: credential.secret,
          recovery: credential.recovery,
        });
        if (this.ref.getState() === MatDialogState.OPEN) this.ref.close(true);
        return;
      }
      const preview = await api.inspect(
        this.data.path,
        credential.secret,
        credential.recovery,
      );
      if (this.ref.getState() !== MatDialogState.OPEN)
        await discardBackup(preview);
      else this.ref.close(preview);
    } catch (error) {
      if (this.ref.getState() !== MatDialogState.OPEN) return;
      if (this.data.kind === "book" && errorCode(error) !== "BAD_CREDENTIAL") {
        this.ref.close({ failure: error });
      } else {
        this.error.set(errorText(error));
        if (!this.destroy.destroyed) {
          afterNextRender(
            () => this.host.nativeElement.querySelector("input")?.focus(),
            {
              injector: this.injector,
            },
          );
        }
      }
    } finally {
      this.cancelling.set(false);
      this.busy.set(false);
    }
  }
}

function credentials<T>(dialogs: MatDialog, data: CredentialDialogData) {
  return firstValueFrom(
    dialogs
      .open<SecurityBackupComponent, CredentialDialogData, T>(
        SecurityBackupComponent,
        {
          data,
          width: "460px",
          maxWidth: "calc(100vw - 24px)",
          maxHeight: "calc(100dvh - 24px)",
          disableClose: true,
          delayFocusTrap: false,
          ariaLabelledBy: "backup-credential-title",
        },
      )
      .afterClosed(),
  );
}

export async function inspectBackup(
  dialogs: MatDialog,
  path: string,
): Promise<RestorePreview | undefined> {
  try {
    return await api.inspect(path);
  } catch (error) {
    if (errorCode(error) !== "CREDENTIAL_REQUIRED") throw error;
    return credentials<RestorePreview>(dialogs, { kind: "backup", path });
  }
}

export async function recoverWithBookCredential(
  dialogs: MatDialog,
  token: string,
) {
  const result = await credentials<BookRecoveryResult>(dialogs, {
    kind: "book",
    token,
  });
  if (result && result !== true) throw result.failure;
}

export async function discardBackup(preview: RestorePreview) {
  try {
    await call("discard_backup_preview", { token: preview.token });
  } catch {
    /* The native session also releases staged snapshots when it closes. */
  }
}
