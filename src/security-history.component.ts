import { MatExpansionModule } from "@angular/material/expansion";
import { DateFieldComponent } from "./date-field.component";
import { MatSelectModule } from "@angular/material/select";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatButtonModule } from "@angular/material/button";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { ReactiveFormsModule, FormControl, FormGroup } from "@angular/forms";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { debounceTime } from "rxjs";
import { api } from "./api";
import { errorText } from "./ipc-error";
import { historyDateBoundary } from "./history-model";
import { isBookDate, MAX_BOOK_DATE } from "./money";
import { ErrorMessage } from "./ui";
import type {
  SecurityHistoryPage,
  SecurityHistoryQuery,
  SecurityMethod,
  SecurityOutcome,
} from "./types";

@Component({
  selector: "nx-security-history",
  imports: [
    MatExpansionModule,
    DateFieldComponent,
    MatButtonModule,
    MatFormFieldModule,
    MatProgressBarModule,
    MatSelectModule,
    ReactiveFormsModule,
    ErrorMessage,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form
      class="security-filters"
      [formGroup]="filters"
      aria-label="Filtrar intentos"
    >
      <nx-date-field label="Intentos desde" formControlName="from" />
      <nx-date-field label="Intentos hasta" formControlName="to" />
      <mat-form-field appearance="outline" subscriptSizing="dynamic">
        <mat-label>Método</mat-label>
        <mat-select formControlName="method">
          <mat-option value="">Todos</mat-option>
          <mat-option value="password">Contraseña</mat-option>
          <mat-option value="rescue_key">Clave de emergencia</mat-option>
        </mat-select>
      </mat-form-field>
      <mat-form-field appearance="outline" subscriptSizing="dynamic">
        <mat-label>Resultado</mat-label>
        <mat-select formControlName="outcome">
          <mat-option value="">Todos</mat-option>
          <mat-option value="rejected">Credencial incorrecta</mat-option>
          <mat-option value="delayed">Intento aplazado</mat-option>
          <mat-option value="open_failed">Fallo de acceso</mat-option>
        </mat-select>
      </mat-form-field>
    </form>
    @if (page().missed) {
      <p role="status">
        No se han podido registrar algunos intentos durante esta sesión.
      </p>
    }
    <nx-error
      heading="No se ha podido consultar Seguridad"
      [message]="error()"
    />
    @if (failed()) {
      <button mat-button type="button" (click)="retry()">Reintentar</button>
    }
    @if (loading()) {
      <mat-progress-bar
        mode="indeterminate"
        aria-label="Consultando intentos"
      />
    }
    <ul class="attempts" aria-label="Intentos de acceso">
      @for (attempt of page().items; track attempt.id) {
        <li>
          <div class="attempt-heading">
            <strong>{{ outcomes[attempt.outcome] }}</strong>
            <time [attr.datetime]="attempt.occurred_at">{{
              exactTime(attempt.occurred_at)
            }}</time>
          </div>
          <p>
            {{ operations[attempt.operation] || "Acceso al libro" }} ·
            {{ methods[attempt.method] }}
          </p>
          <mat-expansion-panel class="nx-disclosure">
            <mat-expansion-panel-header>
              <mat-panel-title>Detalles</mat-panel-title>
            </mat-expansion-panel-header>
            <dl>
              <dt>Hora UTC</dt>
              <dd>{{ attempt.occurred_at }}</dd>
              <dt>Código</dt>
              <dd>{{ attempt.code }}</dd>
            </dl>
          </mat-expansion-panel>
        </li>
      } @empty {
        @if (!loading() && !error()) {
          <li class="security-empty">
            No hay intentos fallidos registrados para esta consulta.
          </li>
        }
      }
    </ul>
    @if (page().next_before !== null || paged()) {
      <button
        mat-stroked-button
        type="button"
        disabledInteractive
        [disabled]="loading() || page().next_before === null || !!error()"
        (click)="earlier()"
      >
        {{
          page().next_before === null
            ? "No hay más intentos"
            : "Ver intentos anteriores"
        }}
      </button>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      .security-filters {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 18px 14px;
        margin-bottom: 18px;
      }
      .attempts {
        list-style: none;
        padding: 0;
        margin: 12px 0;
        display: grid;
        gap: 8px;
      }
      .attempts li {
        padding: 12px;
        border: 1px solid var(--line);
        border-radius: var(--radius-surface);
      }
      .security-empty {
        color: var(--muted);
        background: var(--surface-subtle);
        font: var(--mat-sys-body-medium);
      }
      .attempt-heading strong {
        color: var(--navy);
        font: var(--mat-sys-title-small);
      }
      time,
      dt {
        color: var(--muted);
        font: var(--mat-sys-label-medium);
      }
      .attempts .nx-disclosure {
        margin-top: 12px;
      }
      .attempt-heading {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        gap: 4px 12px;
      }
      time,
      dd {
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      p {
        margin: 4px 0;
      }
      dl {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 4px 12px;
        margin: 4px 0;
      }
      dd {
        margin: 0;
      }
      @media (max-width: 480px) {
        .security-filters {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class SecurityHistoryComponent {
  private readonly destroy = inject(DestroyRef);
  private revision = 0;
  readonly loading = signal(false);
  readonly error = signal("");
  readonly failed = signal<SecurityHistoryQuery | null>(null);
  readonly paged = signal(false);
  readonly page = signal<SecurityHistoryPage>({
    items: [],
    next_before: null,
    missed: false,
  });
  readonly methods = {
    password: "Contraseña",
    rescue_key: "Clave de emergencia",
  };
  readonly outcomes = {
    rejected: "Credencial incorrecta",
    delayed: "Intento aplazado por seguridad",
    open_failed: "Fallo de acceso al archivo",
  };
  readonly operations: Record<string, string> = {
    unlock: "Desbloquear el libro",
    recover_password: "Recuperar la contraseña",
    recover_book: "Recuperar el libro",
    open_backup: "Abrir una copia cifrada",
  };
  readonly filters = new FormGroup({
    from: new FormControl("", { nonNullable: true }),
    to: new FormControl("", { nonNullable: true }),
    method: new FormControl<SecurityMethod | "">("", { nonNullable: true }),
    outcome: new FormControl<SecurityOutcome | "">("", { nonNullable: true }),
  });
  private readonly formatter = new Intl.DateTimeFormat("es-ES", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    timeZoneName: "shortOffset",
    hourCycle: "h23",
  });
  private applied: SecurityHistoryQuery | null = null;
  constructor() {
    this.filters.valueChanges
      .pipe(debounceTime(200), takeUntilDestroyed())
      .subscribe(() => this.apply());
    this.destroy.onDestroy(() => this.revision++);
    this.apply();
  }
  exactTime(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.valueOf())
      ? "Fecha desconocida"
      : this.formatter.format(date);
  }
  private apply() {
    const filter = this.filters.getRawValue();
    if (
      (filter.from && !isBookDate(filter.from)) ||
      (filter.to && !isBookDate(filter.to)) ||
      (filter.from && filter.to && filter.from > filter.to)
    ) {
      this.revision++;
      this.loading.set(false);
      this.failed.set(null);
      this.error.set(
        "Introduce un intervalo de fechas válido para aplicar el filtro.",
      );
      return;
    }
    void this.load({
      from: filter.from ? historyDateBoundary(filter.from) : null,
      until:
        filter.to && filter.to !== MAX_BOOK_DATE
          ? historyDateBoundary(filter.to, true)
          : null,
      method: filter.method || null,
      outcome: filter.outcome || null,
      before: null,
    });
  }
  earlier() {
    const before = this.page().next_before;
    if (this.loading() || !this.applied || before === null) return;
    this.paged.set(true);
    void this.load({ ...this.applied, before });
  }
  retry() {
    const failed = this.failed();
    if (failed && !this.loading()) void this.load(failed);
  }
  private async load(query: SecurityHistoryQuery) {
    const revision = ++this.revision;
    this.loading.set(true);
    this.error.set("");
    this.failed.set(null);
    try {
      const page = await api.securityHistory(query);
      if (revision !== this.revision) return;
      if (query.before === null) {
        this.applied = query;
        this.paged.set(false);
      } else {
        page.items = [...this.page().items, ...page.items];
      }
      this.page.set(page);
    } catch (error) {
      if (revision === this.revision) {
        this.error.set(errorText(error));
        this.failed.set(query);
      }
    } finally {
      if (revision === this.revision) this.loading.set(false);
    }
  }
}
