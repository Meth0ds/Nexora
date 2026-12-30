import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatButtonModule } from "@angular/material/button";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { MatDialogModule, MatDialog } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { api } from "./api";
import { errorText } from "./ipc-error";
import { backupFileName, backupTimestamp } from "./backup-display";
import type { RecentBackup } from "./types";
import { ErrorMessage, Icon } from "./ui";

@Component({
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatProgressBarModule,
    ErrorMessage,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2
      mat-dialog-title
      class="dialog-heading"
      id="recent-backups-title"
      tabindex="-1"
    >
      Copias recientes del equipo
    </h2>
    <mat-dialog-content>
      <nx-error
        heading="No se han podido consultar las copias"
        [message]="error()"
      />
      @if (loading()) {
        <mat-progress-bar
          mode="indeterminate"
          aria-label="Consultando copias recientes"
        />
      }
      @if (copies().length) {
        <p class="hint">
          Comprueba una copia para revisar el negocio, la fecha y los
          movimientos antes de restaurar.
        </p>
      }
      @if (hasMigrationCopies()) {
        <button
          mat-stroked-button
          class="backup-filter"
          type="button"
          [attr.aria-pressed]="onlyBeforeMigration()"
          (click)="onlyBeforeMigration.set(!onlyBeforeMigration())"
        >
          Solo copias anteriores a actualizaciones
        </button>
      }
      <ul role="list">
        @for (copy of visibleCopies(); track copy.path) {
          <li>
            <div>
              <strong [title]="copy.path">{{
                copy.before_migration
                  ? "Copia anterior a la actualización"
                  : fileName(copy.path)
              }}</strong>
              <time [attr.datetime]="copy.created_at">{{
                date(copy.created_at)
              }}</time>
              <small [class.protected]="copy.encrypted"
                ><nx-icon [name]="copy.encrypted ? 'lock' : 'folder'" />{{
                  copy.encrypted ? "Cifrada" : "Sin cifrar"
                }}</small
              >
            </div>
            <button
              mat-stroked-button
              type="button"
              [aria-label]="
                copy.before_migration
                  ? 'Comprobar copia anterior a la actualización del ' +
                    date(copy.created_at)
                  : 'Comprobar ' + fileName(copy.path)
              "
              [mat-dialog-close]="copy.path"
            >
              Comprobar
            </button>
          </li>
        } @empty {
          @if (!loading() && !error()) {
            <li>Todavía no hay copias locales recientes.</li>
          }
        }
      </ul>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (error()) {
        <button mat-button type="button" (click)="load()">Reintentar</button>
      }
      <button mat-button type="button" mat-dialog-close>Cerrar</button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        min-block-size: 0;
        max-block-size: inherit;
        background: var(--surface);
      }
      .mat-mdc-dialog-content {
        min-block-size: 0;
        max-block-size: none;
        overscroll-behavior: contain;
      }
      ul {
        list-style: none;
        padding: 0;
        margin: 0;
      }
      .hint {
        margin: 0 0 16px;
        font: var(--mat-sys-body-medium);
        color: var(--muted);
      }
      .backup-filter {
        height: auto;
        min-height: 40px;
        white-space: normal;
        margin-block-end: 8px;
      }
      .backup-filter[aria-pressed="true"] {
        background: var(--selected);
        color: var(--selected-text);
      }
      li > div {
        flex: 1 1 180px;
        min-inline-size: 0;
        overflow-wrap: anywhere;
      }
      strong {
        color: var(--navy);
      }
      li {
        padding: 16px 0;
        border-top: 1px solid var(--line);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      time {
        display: block;
        margin-block: 4px;
        color: var(--muted);
        font: var(--mat-sys-body-medium);
        font-variant-numeric: tabular-nums;
      }
      small {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 9px;
        border-radius: var(--radius-surface);
        background: var(--surface-subtle);
        color: var(--muted);
        font: var(--mat-sys-label-medium);
      }
      small.protected {
        background: var(--selected);
        color: var(--selected-text);
      }
      small nx-icon {
        width: 15px;
        height: 15px;
      }
      mat-dialog-actions {
        flex-shrink: 0;
        gap: var(--space-2);
        border-block-start: 1px solid var(--line);
        padding: var(--space-3) var(--space-4);
      }
    `,
  ],
})
export class RecentBackupsComponent {
  private readonly destroy = inject(DestroyRef);
  readonly copies = signal<RecentBackup[]>([]);
  readonly onlyBeforeMigration = signal(false);
  readonly hasMigrationCopies = computed(() =>
    this.copies().some((copy) => copy.before_migration),
  );
  readonly visibleCopies = computed(() =>
    this.onlyBeforeMigration()
      ? this.copies().filter((copy) => copy.before_migration)
      : this.copies(),
  );
  readonly error = signal("");
  readonly loading = signal(false);
  readonly date = backupTimestamp;
  readonly fileName = backupFileName;
  constructor() {
    void this.load();
  }
  async load() {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set("");
    try {
      const copies = await api.recentBackups();
      if (!this.destroy.destroyed) {
        this.copies.set(copies);
        if (!this.hasMigrationCopies()) this.onlyBeforeMigration.set(false);
      }
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      this.loading.set(false);
    }
  }
}

export function chooseRecentBackup(
  dialogs: MatDialog,
): Promise<string | undefined> {
  return firstValueFrom(
    dialogs
      .open<RecentBackupsComponent, undefined, string>(RecentBackupsComponent, {
        width: "520px",
        maxWidth: "calc(100vw - 24px)",
        maxHeight: "calc(100dvh - 24px)",
        ariaLabelledBy: "recent-backups-title",
        autoFocus: "first-heading",
        delayFocusTrap: false,
      })
      .afterClosed(),
  );
}
