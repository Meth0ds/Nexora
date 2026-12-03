import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { api } from "./api";
import { errorText } from "./ipc-error";
import type { RecentBackup } from "./types";
import { ErrorMessage, UI } from "./ui";

@Component({
  imports: [...UI, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>Copias recientes del equipo</h2>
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
      <ul>
        @for (copy of copies(); track copy.path) {
          <li>
            <div>
              <time [attr.datetime]="copy.created_at">{{
                date(copy.created_at)
              }}</time>
              @if (copy.encrypted) {
                <small>Cifrada</small>
              }
            </div>
            <button
              mat-stroked-button
              type="button"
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
      ul {
        list-style: none;
        padding: 0;
        margin: 8px 0;
      }
      li {
        padding: 8px 0;
        border-top: 1px solid var(--line);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      time,
      small {
        display: block;
      }
      small {
        color: var(--muted);
      }
    `,
  ],
})
export class RecentBackupsComponent {
  private readonly destroy = inject(DestroyRef);
  readonly copies = signal<RecentBackup[]>([]);
  readonly error = signal("");
  readonly loading = signal(false);
  constructor() {
    void this.load();
  }
  date(value: string) {
    return new Date(value).toLocaleString("es-ES");
  }
  async load() {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set("");
    try {
      const copies = await api.recentBackups();
      if (!this.destroy.destroyed) this.copies.set(copies);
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
      })
      .afterClosed(),
  );
}
