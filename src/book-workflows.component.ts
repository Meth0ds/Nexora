import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { DayClosureComponent } from "./day-closure.component";
import { rememberChoice } from "./device-preferences";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule } from "@angular/material/select";
import { BookCatalogComponent } from "./book-catalog.component";
import { call } from "./api";
import { BookService, errorText } from "./book.service";
import { errorCode } from "./ipc-error";
import { RetryOperation } from "./retry-operation";
import { LicensingService } from "./licensing.service";
import { ErrorMessage } from "./ui";
import type { Query, RestorePreview } from "./types";
import type {
  QueryPeriod,
  SavedQuery,
  SavedQueryResult,
} from "./book-workflows";

export type WorkflowDialogData =
  | {
      mode: "catalog";
      checkedCopy?: RestorePreview;
      unavailableActive?: boolean;
    }
  | { mode: "queries" }
  | { mode: "day"; date: string; historyOnly?: boolean; canReveal?: boolean };
export type WorkflowDialogResult =
  | { refresh: true }
  | { query: Query }
  | { pendingDate: string }
  | { movement: string; refresh: boolean };

@Component({
  host: { "[class.day-dialog]": "data.mode === 'day'" },
  imports: [
    DayClosureComponent,
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    BookCatalogComponent,
    ErrorMessage,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (data.mode === "day") {
      <nx-day-closure
        [day]="data.date"
        [historyOnly]="data.historyOnly ?? false"
        [canReveal]="data.canReveal ?? false"
        [readOnly]="readOnly()"
        (changed)="recordChange()"
        (pending)="ref.close({ pendingDate: $event })"
        (reveal)="revealDayMovement($event)"
        (busyChange)="dayBusy($event)"
        (dismiss)="finish()"
      />
    } @else if (data.mode === "catalog") {
      <nx-book-catalog
        [checkedCopy]="data.checkedCopy"
        [unavailableActive]="!!data.unavailableActive"
      />
    } @else {
      <h2 mat-dialog-title id="workflow-title" tabindex="-1">{{ title() }}</h2>
      <mat-dialog-content>
        @if (busy()) {
          <mat-progress-bar mode="indeterminate" [aria-label]="title()" />
        }
        <nx-error [message]="error()" />
        @switch (data.mode) {
          @case ("queries") {
            @if (!queries().length && !busy() && !error()) {
              <p class="hint">
                Guarda los filtros actuales para volver a usarlos aquí.
              </p>
            }
            <ul
              class="workflow-list"
              id="saved-query-list"
              tabindex="-1"
              aria-label="Consultas guardadas"
            >
              @for (result of queries(); track result.item.id) {
                <li>
                  <span
                    ><strong>{{ result.item.name }}</strong>
                    <small>{{
                      result.item.pinned ? "Fijada" : labels[result.item.period]
                    }}</small>
                    @if (result.missing_boxes.length) {
                      <small
                        >Hay cajas que ya no están disponibles. Edita la
                        consulta para usar los filtros actuales.</small
                      >
                    }
                  </span>
                  <div class="workflow-actions">
                    <button
                      mat-stroked-button
                      [disabled]="
                        busy() ||
                        conflict() ||
                        queryRefreshPending() ||
                        !!result.missing_boxes.length
                      "
                      (click)="applySavedQuery(result)"
                    >
                      Aplicar
                    </button>
                    @if (!readOnly()) {
                      <button
                        mat-button
                        [disabled]="
                          busy() || conflict() || queryRefreshPending()
                        "
                        (click)="edit(result.item)"
                      >
                        Editar
                      </button>
                    }
                  </div>
                </li>
              }
            </ul>
            @if (!readOnly()) {
              <form (ngSubmit)="saveQuery()">
                @if (staleQuery()) {
                  <p role="alert">
                    La consulta cambió o se eliminó. Conservamos tu borrador.
                    Elige «Editar» en la lista para cargar la versión actual o
                    «Nueva consulta» para empezar de nuevo.
                  </p>
                }
                <mat-form-field appearance="outline">
                  <mat-label>Nombre de la consulta</mat-label>
                  <input
                    matInput
                    maxlength="80"
                    [(ngModel)]="name"
                    name="queryName"
                    [disabled]="busy() || queryRefreshPending()"
                  />
                </mat-form-field>
                <mat-form-field appearance="outline">
                  <mat-label>Periodo</mat-label>
                  <mat-select
                    [(ngModel)]="period"
                    name="period"
                    [disabled]="busy() || queryRefreshPending()"
                  >
                    @for (value of periods; track value) {
                      <mat-option [value]="value">{{
                        labels[value]
                      }}</mat-option>
                    }
                  </mat-select>
                </mat-form-field>
                <mat-checkbox
                  [(ngModel)]="pinned"
                  name="pinned"
                  [disabled]="busy() || queryRefreshPending()"
                  >Fijar consulta</mat-checkbox
                >
                @if (editing()) {
                  <mat-checkbox
                    [(ngModel)]="useCurrentQuery"
                    name="useCurrentQuery"
                    [disabled]="busy()"
                    >Sustituir por los filtros actuales</mat-checkbox
                  >
                }
                <div class="workflow-actions">
                  <button
                    mat-flat-button
                    type="submit"
                    [disabled]="busy() || queryBlocked() || !name.trim()"
                  >
                    Guardar consulta
                  </button>
                  @if (editing(); as item) {
                    <button
                      mat-button
                      type="button"
                      [disabled]="busy()"
                      (click)="edit(null)"
                    >
                      Nueva consulta
                    </button>
                    <button
                      mat-button
                      type="button"
                      [disabled]="busy() || queryBlocked()"
                      (click)="deleteQuery(item)"
                    >
                      Eliminar consulta
                    </button>
                  }
                </div>
              </form>
            }
          }
        }
        @if (queryRefreshPending()) {
          <button
            mat-stroked-button
            id="saved-query-refresh"
            type="button"
            disabledInteractive
            [disabled]="busy()"
            (click)="retryQueries()"
          >
            Actualizar consultas
          </button>
        } @else if (error() && !busy()) {
          <button mat-button type="button" (click)="load()">
            Actualizar datos
          </button>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button [disabled]="busy()" (click)="finish()">
          Cerrar
        </button>
      </mat-dialog-actions>
    }
  `,
  styleUrl: "./book-workflows.scss",
})
export class BookWorkflowsComponent {
  readonly data = inject<WorkflowDialogData>(MAT_DIALOG_DATA);
  readonly ref = inject(
    MatDialogRef<BookWorkflowsComponent, WorkflowDialogResult>,
  );
  readonly store = inject(BookService);
  private readonly licensing = inject(LicensingService);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly queries = signal<SavedQueryResult[]>([]);
  readonly queryRefreshPending = signal(false);
  readonly conflict = signal(false);
  readonly busy = signal(false);
  readonly error = signal("");
  readonly editing = signal<SavedQuery | null>(null);
  readonly staleQuery = computed(() => {
    const editing = this.editing();
    return (
      !!editing &&
      !this.queries().some(
        ({ item }) =>
          item.id === editing.id && item.revision === editing.revision,
      )
    );
  });
  readonly queryBlocked = computed(
    () => this.conflict() || this.queryRefreshPending() || this.staleQuery(),
  );
  readonly readOnly = this.licensing.readOnly;
  readonly labels: Record<QueryPeriod, string> = {
    fixed: "Fechas guardadas",
    today: "Hoy",
    current_month: "Este mes",
    previous_month: "Mes anterior",
  };
  readonly periods = Object.keys(this.labels) as QueryPeriod[];
  name = "";
  period: QueryPeriod = "fixed";
  pinned = false;
  useCurrentQuery = false;
  private refresh = false;
  private readonly operation = new RetryOperation();

  constructor() {
    if (this.data.mode === "day") {
      this.ref.disableClose = true;
      this.ref
        .keydownEvents()
        .pipe(takeUntilDestroyed())
        .subscribe((event) => {
          if (event.key !== "Escape" || event.defaultPrevented || this.busy())
            return;
          event.preventDefault();
          this.finish();
        });
      this.ref
        .backdropClick()
        .pipe(takeUntilDestroyed())
        .subscribe(() => {
          if (!this.busy()) this.finish();
        });
    }
    if (this.data.mode === "queries") void this.load();
  }

  title() {
    return this.data.mode === "queries"
      ? "Consultas guardadas"
      : "Cierre de jornada";
  }

  private async run(
    task: () => Promise<void>,
    focusAfter?: () => string | undefined,
  ) {
    if (this.busy()) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set("");
    try {
      await task();
    } catch (error) {
      if (errorCode(error) === "CONFLICT") this.conflict.set(true);
      if (!this.destroy.destroyed)
        this.error.set(
          this.queryRefreshPending()
            ? "El cambio está guardado. Actualiza las consultas para continuar."
            : errorText(error),
        );
    } finally {
      this.busy.set(false);
      this.ref.disableClose = false;
      const target = focusAfter?.();
      if (target) this.focusQueryControl(target);
    }
  }

  load() {
    return this.run(() => this.reload());
  }

  retryQueries() {
    return this.run(
      () => this.reload(),
      () =>
        this.queryRefreshPending()
          ? "#saved-query-refresh"
          : "#saved-query-list",
    );
  }

  private focusQueryControl(selector: string) {
    if (!this.destroy.destroyed)
      afterNextRender(
        () => {
          this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
        },
        { injector: this.injector },
      );
  }

  private async reload() {
    const queries = await call<SavedQueryResult[]>("saved_queries");
    if (this.destroy.destroyed) return;
    this.queries.set(queries);
    this.conflict.set(false);
    this.queryRefreshPending.set(false);
  }

  recordChange() {
    this.refresh = true;
  }

  dayBusy(busy: boolean) {
    this.busy.set(busy);
  }

  revealDayMovement(id: string) {
    this.ref.close({ movement: id, refresh: this.refresh });
  }

  applySavedQuery(result: SavedQueryResult) {
    rememberChoice(this.store.book()?.book_id, "query", result.item.id);
    this.ref.close({ query: result.resolved });
  }
  edit(item: SavedQuery | null) {
    this.editing.set(item);
    this.name = item?.name ?? "";
    this.pinned = item?.pinned ?? false;
    this.period = item?.period ?? "fixed";
    this.useCurrentQuery = false;
  }

  saveQuery() {
    if (this.readOnly() || this.queryBlocked() || !this.name.trim()) return;
    const prior = this.editing();
    const query =
      prior && !this.useCurrentQuery ? prior.query : this.store.query();
    const item = {
      name: this.name,
      pinned: this.pinned,
      period: this.period,
      query,
      revision: prior?.revision ?? 0,
    };
    return this.run(
      async () => {
        const operation = this.operation.id({
          type: "save_query",
          item,
          id: prior?.id,
        });
        await call("mutate", {
          action: {
            type: "save_query",
            operation,
            item: { ...item, id: prior?.id ?? operation },
          },
        });
        this.operation.saved();
        this.edit(null);
        this.queryRefreshPending.set(true);
        await this.reload();
      },
      () => (this.queryRefreshPending() ? "#saved-query-refresh" : undefined),
    );
  }

  deleteQuery(item: SavedQuery) {
    if (this.readOnly() || this.queryBlocked() || this.editing() !== item)
      return;
    return this.run(
      async () => {
        await this.mutate({
          type: "delete_query",
          id: item.id,
          revision: item.revision,
        });
        this.edit(null);
        this.queryRefreshPending.set(true);
        await this.reload();
      },
      () => (this.queryRefreshPending() ? "#saved-query-refresh" : undefined),
    );
  }

  private async mutate(action: object) {
    const saved = await call<string>("mutate", {
      action: { ...action, operation: this.operation.id(action) },
    });
    this.operation.saved();
    return saved;
  }
  finish() {
    this.ref.close(this.refresh ? { refresh: true } : undefined);
  }
}
