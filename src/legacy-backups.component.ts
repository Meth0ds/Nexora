import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatButtonModule } from "@angular/material/button";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  signal,
} from "@angular/core";
import { MatDialog, MatDialogRef } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { call, chooseDirectory } from "./api";
import { backupFileName, backupTimestamp } from "./backup-display";
import { ConfirmComponent } from "./confirm.component";
import { errorCode, errorText } from "./ipc-error";
import { ErrorMessage, Icon } from "./ui";

interface Copy {
  path: string;
  modified: string;
}

interface VerifiedCopy {
  path: string;
  token: string;
}

@Component({
  selector: "nx-legacy-backups",
  imports: [MatButtonModule, MatProgressBarModule, ErrorMessage, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="help">
      Busca copias SQLite de Nexora y crea versiones protegidas con la
      contraseña y la clave de emergencia actuales.
    </p>
    <div class="actions">
      <button
        mat-stroked-button
        type="button"
        disabledInteractive
        [disabled]="disabled() || !savedDirectory().trim()"
        (click)="scan(false)"
      >
        Revisar carpeta de copias
      </button>
      <button
        mat-button
        type="button"
        disabledInteractive
        [disabled]="disabled()"
        (click)="scan(true)"
      >
        Elegir otra carpeta
      </button>
    </div>
    @if (progress(); as label) {
      <div class="progress" role="status">
        <span>{{ label }}</span>
        <mat-progress-bar mode="indeterminate" [attr.aria-label]="label" />
      </div>
    }
    @if (error(); as message) {
      <nx-error
        heading="No se ha podido completar la revisión"
        [message]="message"
      />
    }
    <div role="status" class="status">
      @if (directory(); as path) {
        <p class="help">
          {{
            copies().length === 1
              ? "1 copia sin cifrar"
              : copies().length + " copias sin cifrar"
          }}
          en <strong>{{ path }}</strong>
        </p>
      }
      @if (notice(); as message) {
        <p>{{ message }}</p>
      }
    </div>
    @if (copies().length) {
      <ul class="copies" aria-label="Copias de Nexora sin cifrar">
        @for (copy of copies(); track copy.path) {
          @let encrypted = verified()[copy.path];
          <li>
            <div class="copy">
              <nx-icon name="shield" />
              <div>
                <strong>{{ fileName(copy.path) }}</strong>
                <time [attr.datetime]="copy.modified">{{
                  timestamp(copy.modified)
                }}</time>
              </div>
            </div>
            @if (encrypted) {
              <div class="verified">
                <strong>Copia cifrada y verificada</strong>
                <span>{{ fileName(encrypted.path) }}</span>
              </div>
            }
            <div class="actions">
              <button
                mat-stroked-button
                type="button"
                disabledInteractive
                [attr.aria-label]="'Cifrar ' + fileName(copy.path)"
                [disabled]="disabled() || !!encrypted"
                (click)="encrypt(copy)"
              >
                Crear copia cifrada
              </button>
              @if (encrypted) {
                <button
                  mat-button
                  type="button"
                  disabledInteractive
                  [attr.aria-label]="
                    'Enviar a la papelera ' + fileName(copy.path)
                  "
                  [disabled]="disabled()"
                  (click)="trash(copy, encrypted)"
                >
                  Enviar original a la papelera
                </button>
              }
            </div>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 12px;
      min-inline-size: 0;
    }
    p {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .help,
    time {
      color: var(--muted);
      font-size: 0.875rem;
      line-height: 1.5;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .actions button {
      max-inline-size: 100%;
      white-space: normal;
      text-align: start;
    }
    .status,
    .progress {
      display: grid;
      gap: 8px;
    }
    .status:empty {
      display: none;
    }
    .copies {
      margin: 0;
      padding: 0;
      display: grid;
      gap: 8px;
      list-style: none;
    }
    li {
      display: grid;
      gap: 12px;
      padding: 12px;
      border: 1px solid var(--line);
      border-radius: var(--radius-control);
      min-inline-size: 0;
    }
    .copy {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      overflow-wrap: anywhere;
    }
    .copy nx-icon {
      color: var(--muted);
      flex: none;
    }
    .copy div,
    .verified {
      display: grid;
      gap: 4px;
      min-inline-size: 0;
    }
    .verified {
      padding-inline-start: 12px;
      border-inline-start: 2px solid var(--line);
      overflow-wrap: anywhere;
    }
    .verified span {
      color: var(--muted);
      font-size: 0.875rem;
    }
  `,
})
export class LegacyBackupsComponent {
  readonly savedDirectory = input.required<string>();
  readonly blocked = input(false);
  readonly copies = signal<Copy[]>([]);
  readonly directory = signal("");
  readonly verified = signal<Record<string, VerifiedCopy>>({});
  readonly progress = signal("");
  readonly error = signal("");
  readonly notice = signal("");
  private readonly confirming = signal(false);
  readonly fileName = backupFileName;
  readonly timestamp = backupTimestamp;
  private readonly dialogues = inject(MatDialog);
  private readonly destroy = inject(DestroyRef);
  private confirmation?: MatDialogRef<ConfirmComponent>;

  constructor() {
    this.destroy.onDestroy(() => this.confirmation?.close(false));
  }

  disabled() {
    return this.blocked() || this.confirming() || !!this.progress();
  }

  scan(pick: boolean) {
    return this.run("Buscando copias antiguas…", async () => {
      const directory = pick
        ? await chooseDirectory("Buscar copias antiguas de Nexora")
        : this.savedDirectory().trim();
      if (!directory || this.destroy.destroyed) return;
      const copies = await call<Copy[]>("find_legacy_backups", { directory });
      if (this.destroy.destroyed) return;
      this.copies.set(copies);
      this.directory.set(directory);
    });
  }

  encrypt(copy: Copy) {
    return this.run("Cifrando y verificando la copia…", async () => {
      const result = await call<VerifiedCopy>("encrypt_legacy_backup", {
        path: copy.path,
      });
      if (this.destroy.destroyed) return;
      this.verified.update((copies) => ({ ...copies, [copy.path]: result }));
      this.notice.set(
        "La copia cifrada se ha guardado en la misma carpeta que el original.",
      );
    });
  }

  async trash(copy: Copy, encrypted: VerifiedCopy) {
    if (this.disabled()) return;
    this.confirming.set(true);
    this.confirmation = this.dialogues.open(ConfirmComponent, {
      width: "480px",
      data: {
        title: "¿Enviar el original a la papelera?",
        message:
          "La copia cifrada se quedará en su carpeta. El original seguirá sin cifrar en la papelera del sistema hasta que se retire de allí.",
        action: "Enviar a la papelera",
        details: [
          { label: "Original", value: this.fileName(copy.path) },
          { label: "Copia cifrada", value: this.fileName(encrypted.path) },
        ],
      },
    });
    const confirmed = await firstValueFrom(this.confirmation.afterClosed());
    this.confirmation = undefined;
    this.confirming.set(false);
    if (!confirmed || this.destroy.destroyed) return;
    await this.run("Verificando ambas copias…", async () => {
      try {
        await call<void>("trash_legacy_backup", { token: encrypted.token });
      } catch (error) {
        if (
          !this.destroy.destroyed &&
          errorCode(error) === "LEGACY_BACKUP_CHANGED"
        )
          this.forget(copy.path);
        throw error;
      }
      if (this.destroy.destroyed) return;
      this.copies.update((copies) =>
        copies.filter((item) => item.path !== copy.path),
      );
      this.forget(copy.path);
      this.notice.set(
        `${this.fileName(copy.path)} se ha enviado a la papelera.`,
      );
    });
  }

  private forget(path: string) {
    this.verified.update(({ [path]: _removed, ...copies }) => copies);
  }

  private async run(label: string, operation: () => Promise<void>) {
    if (this.disabled()) return;
    this.error.set("");
    this.notice.set("");
    this.progress.set(label);
    try {
      await operation();
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      if (!this.destroy.destroyed) this.progress.set("");
    }
  }
}
