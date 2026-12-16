import { rememberChoice } from "./device-preferences";
import { CashDenominationsComponent } from "./cash-denominations.component";
import { denominationCount } from "./denomination-count";
import { BookSecurity } from "./book-security.service";
import { MoneyInputDirective } from "./money-input.directive";
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, Injector, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule } from "@angular/material/select";
import { api, call } from "./api";
import { BookService, errorText } from "./book.service";
import { errorCode } from "./ipc-error";
import { LicensingService } from "./licensing.service";
import { dateLabel, inputMoney, MAX_AMOUNT_CENTS, money, parseMoney } from "./money";
import { ErrorMessage, Icon } from "./ui";
import { ConfirmComponent } from "./confirm.component";
import { firstValueFrom } from "rxjs";
import { newPasswordIssue, SecurityCredentialComponent } from "./security-credential.component";
import type { Query, RestorePreview } from "./types";
import type { BookCatalog, DayReview, QueryPeriod, SavedQuery, SavedQueryResult } from "./book-workflows";

export type WorkflowDialogData = { mode: "catalog"; checkedCopy?: RestorePreview; unavailableActive?: boolean } | { mode: "queries" } | { mode: "day"; date: string };
export type WorkflowDialogResult = { refresh: true } | { query: Query } | { pendingDate: string };

@Component({
  imports: [CashDenominationsComponent, MoneyInputDirective, FormsModule, MatButtonModule, MatCheckboxModule, MatDialogModule, MatFormFieldModule, MatInputModule, MatProgressBarModule, MatSelectModule, ErrorMessage, Icon, SecurityCredentialComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title id="workflow-title">{{ title() }}</h2>
    <mat-dialog-content>
      @if (security.switchingBook(); as name) {
        <p class="catalog-progress-label" role="status">Abriendo {{ name }}…</p>
        <mat-progress-bar mode="indeterminate" aria-label="Cambio de libro" />
      } @else if (busy()) { <mat-progress-bar mode="indeterminate" [aria-label]="title()" /> }
      <nx-error [message]="error()" />
      @switch (data.mode) {
        @case ("catalog") {
          @if (catalog(); as model) {
            <p class="hint">Elige el libro que quieres abrir.</p>
            <ul class="workflow-list catalog-books" aria-label="Libros del catálogo">
              @for (book of model.books; track book.id) {
                <li><span><strong>{{ book.alias }}</strong>
                  @if (book.issue) {
                    <small>{{ book.issue }}</small>
                  } @else if (book.id === model.active) {
                    <small>{{ data.unavailableActive ? "No se pudo abrir este libro" : "Libro activo" }}</small>
                  }
                </span>
                  @if (book.id === model.active && !book.issue && !data.unavailableActive) {
                    <nx-icon name="check" />
                  } @else if (book.id !== model.active) {
                    <button mat-stroked-button disabledInteractive [disabled]="busy() || switching() || !!book.issue"
                      [attr.aria-label]="'Abrir ' + book.alias" (click)="openBook(book.id)">Abrir</button>
                  }
                </li>
              }
            </ul>
            @if (model.scan_issue) {
              <p class="hint">No se pudieron comprobar las carpetas fuera del catálogo. {{ model.scan_issue }}</p>
            }
            @if (model.candidates?.length) {
              <h3>Carpetas fuera del catálogo</h3>
              <ul class="workflow-list catalog-books">
                @for (candidate of model.candidates; track candidate.id) {
                  <li><span><strong>{{ candidate.id }}</strong>
                    <small>{{ candidate.issue || "Candidata a recuperación" }}</small>
                  </span>
                  @if (!readOnly()) {
                    <button mat-stroked-button disabledInteractive [disabled]="busy() || switching() || !!candidate.issue"
                      [attr.aria-label]="'Recuperar carpeta ' + candidate.id" (click)="recoverBook(candidate.id)">Recuperar</button>
                  }
                  </li>
                }
              </ul>
            }
            @if (!readOnly() && !data.unavailableActive) {
              <mat-form-field appearance="outline">
                <mat-label>Nombre del libro</mat-label>
                <input matInput maxlength="80" [(ngModel)]="name" [disabled]="busy()" />
              </mat-form-field>
              <div class="workflow-actions">
                <button mat-flat-button [disabled]="busy() || !name.trim()" (click)="confirmBook()">Crear libro</button>
                <button mat-button [disabled]="busy()" (click)="chooseCopy()">Importar copia</button>
              </div>
              @if (copyPath()) {
                <p>{{ copyPath().split('/').at(-1)?.split('\\\\')?.at(-1) }}</p>
                @if (copy(); as verified) {
                  <p><strong>{{ verified.business }}</strong> · {{ verified.entries }} movimientos</p>
                  @if (verified.encrypted) {
                    <p class="hint">El libro nuevo tendrá una contraseña y una clave de emergencia propias.</p>
                    <nx-security-credential label="Contraseña del libro nuevo" autocomplete="new-password"
                      fieldName="new-book-password" [(value)]="password" [busy]="busy()" />
                    <nx-security-credential label="Repite la contraseña" autocomplete="new-password"
                      fieldName="new-book-password-repeat" [(value)]="passwordRepeat" [busy]="busy()" />
                    @if (newRecovery(); as code) {
                      <p>Guarda la clave de emergencia y escríbela para confirmar.</p>
                      <code class="recovery-key">{{ code }}</code>
                      <nx-security-credential label="Confirma la clave de emergencia" autocomplete="off"
                        fieldName="new-book-recovery" [(value)]="recoveryConfirmation" [busy]="busy()" />
                    } @else {
                      <button mat-stroked-button [disabled]="busy()" (click)="generateRecovery(verified.token)">Generar clave de emergencia</button>
                    }
                  }
                  <button mat-flat-button
                    [disabled]="busy() || !name.trim() || (!!verified.encrypted && (!newRecovery() || !recoveryConfirmation.trim()))"
                    (click)="confirmBook(verified.token)">Importar como libro nuevo</button>
                } @else {
                  <mat-checkbox [(ngModel)]="rescue">Usar clave de emergencia</mat-checkbox>
                  <mat-form-field appearance="outline">
                    <mat-label>{{ rescue ? "Clave de emergencia" : "Contraseña de la copia" }}</mat-label>
                    <input matInput type="password" [(ngModel)]="credential" autocomplete="off" />
                  </mat-form-field>
                  <button mat-stroked-button [disabled]="busy()" (click)="inspectCopy()">Comprobar copia</button>
                }
              }
            }
          }
        }
        @case ("day") {
          @if (review(); as day) {
            <div class="workflow-heading">
              <strong>{{ dateLabel(day.date, fullDate) }}</strong>
              <span class="workflow-status">{{ day.state === "closed" ? "Cerrada" : day.state === "review" ? "Revisión pendiente" : "Abierta" }}</span>
            </div>
            <dl class="workflow-totals">
              <div><dt>Saldo inicial</dt><dd>{{ money(day.opening_cents) }}</dd></div>
              <div><dt>Entradas</dt><dd>{{ money(day.income_cents) }}</dd></div>
              <div><dt>Salidas</dt><dd>{{ money(day.outgoing_cents) }}</dd></div>
              <div><dt>Ajustes</dt><dd>{{ money(day.adjustment_cents) }}</dd></div>
              @if (day.saved_cents !== null) {
                <div><dt>Último cierre</dt><dd>{{ money(day.saved_cents) }}</dd></div>
                <div><dt>Efectivo contado al cerrar</dt><dd>{{ money(day.saved_counted_cents) }}</dd></div>
              }
              <div class="workflow-total"><dt>Saldo actual de la jornada</dt><dd>{{ money(day.expected_cents) }}</dd></div>
            </dl>
            @if (day.reason) { <p class="hint">Motivo del último cierre · {{ day.reason }}</p> }
            @if (day.pending_count) {
              <p class="hint">Hay {{ day.pending_count }} {{ day.pending_count === 1 ? "recaudación pendiente" : "recaudaciones pendientes" }} de reparto.</p>
              @if (day.state === "open" && !readOnly()) {
                <button mat-stroked-button [disabled]="busy()" (click)="ref.close({pendingDate: day.date})">Revisar desgloses de la jornada</button>
              }
            }
            @if (!readOnly()) {
              @if (day.state !== "closed") {
                <mat-checkbox [ngModel]="byUnits()" (ngModelChange)="byUnits.set($event); adjust = false"
                  [disabled]="busy()">Contar billetes y monedas</mat-checkbox>
                @if (byUnits()) {
                  <nx-cash-denominations [quantities]="quantities()" [busy]="busy()"
                    (quantitiesChange)="quantities.set($event); adjust = false" />
                  <p role="status">Efectivo contado · {{ money(cash().cents) }}</p>
                  @if (cash().error; as issue) { <p role="alert">{{ issue }}</p> }
                } @else {
                <mat-form-field appearance="outline">
                  <mat-label>Efectivo contado</mat-label>
                  <input matInput inputmode="decimal" nxMoneyInput [ngModel]="counted()"
                    (ngModelChange)="updateCount($event)" [disabled]="busy()" />
                </mat-form-field>
                }
                @if (difference(); as delta) {
                  <p role="status">Diferencia {{ money(delta) }}</p>
                  @if (canAdjust()) {
                    <mat-checkbox [(ngModel)]="adjust" [disabled]="busy()">Registrar un ajuste por la diferencia</mat-checkbox>
                  }
                }
              }
              <mat-form-field appearance="outline">
                <mat-label>{{ day.state === "closed" ? "Motivo de reapertura" : "Motivo u observaciones" }}</mat-label>
                <textarea matInput [(ngModel)]="reason" maxlength="500" rows="2" [disabled]="busy()"></textarea>
                @if (requiresReason() && !reason.trim()) {
                  <mat-hint>Indica el motivo de la diferencia o del reparto pendiente.</mat-hint>
                }
              </mat-form-field>
              <div class="workflow-actions">
                @if (day.state !== "closed") {
                  <button mat-flat-button [disabled]="busy() || !canCloseDay(day)" (click)="closeDay(day)">Confirmar cierre</button>
                }
                @if (day.state !== "open") {
                  <button mat-stroked-button [disabled]="busy() || conflict() || !reason.trim()" (click)="reopen(day)">Reabrir jornada</button>
                }
              </div>
            }
          }
        }
        @case ("queries") {
          @if (!queries().length && !busy() && !error()) { <p class="hint">Guarda los filtros actuales para volver a usarlos aquí.</p> }
          <ul class="workflow-list" id="saved-query-list" tabindex="-1" aria-label="Consultas guardadas">
            @for (result of queries(); track result.item.id) {
              <li><span><strong>{{ result.item.name }}</strong>
                <small>{{ result.item.pinned ? "Fijada" : labels[result.item.period] }}</small>
                @if (result.missing_boxes.length) { <small>Hay cajas que ya no están disponibles. Edita la consulta para usar los filtros actuales.</small> }
              </span><div class="workflow-actions">
                <button mat-stroked-button [disabled]="busy() || conflict() || queryRefreshPending() || !!result.missing_boxes.length" (click)="applySavedQuery(result)">Aplicar</button>
                @if (!readOnly()) {
                  <button mat-button [disabled]="busy() || conflict() || queryRefreshPending()" (click)="edit(result.item)">Editar</button>
                }
              </div></li>
            }
          </ul>
          @if (!readOnly()) {
            <form (ngSubmit)="saveQuery()">
              @if (staleQuery()) {
                <p role="alert">La consulta cambió o se eliminó. Conservamos tu borrador. Elige «Editar» en la lista para cargar la versión actual o «Nueva consulta» para empezar de nuevo.</p>
              }
              <mat-form-field appearance="outline">
                <mat-label>Nombre de la consulta</mat-label>
                <input matInput maxlength="80" [(ngModel)]="name" name="queryName" [disabled]="busy() || queryRefreshPending()" />
              </mat-form-field>
              <mat-form-field appearance="outline">
                <mat-label>Periodo</mat-label>
              <mat-select [(ngModel)]="period" name="period" [disabled]="busy() || queryRefreshPending()">
                  @for (value of periods; track value) { <mat-option [value]="value">{{ labels[value] }}</mat-option> }
                </mat-select>
              </mat-form-field>
              <mat-checkbox [(ngModel)]="pinned" name="pinned" [disabled]="busy() || queryRefreshPending()">Fijar consulta</mat-checkbox>
              @if (editing()) {
                <mat-checkbox [(ngModel)]="useCurrentQuery" name="useCurrentQuery" [disabled]="busy()">Sustituir por los filtros actuales</mat-checkbox>
              }
              <div class="workflow-actions">
                <button mat-flat-button type="submit" [disabled]="busy() || queryBlocked() || !name.trim()">Guardar consulta</button>
                @if (editing(); as item) {
                  <button mat-button type="button" [disabled]="busy()" (click)="edit(null)">Nueva consulta</button>
                  <button mat-button type="button" [disabled]="busy() || queryBlocked()" (click)="deleteQuery(item)">Eliminar consulta</button>
                }
              </div>
            </form>
          }
        }
      }
      @if (queryRefreshPending()) {
        <button mat-stroked-button id="saved-query-refresh" type="button" disabledInteractive [disabled]="busy()" (click)="retryQueries()">Actualizar consultas</button>
      } @else if (error() && !busy()) {
        <button mat-button type="button" (click)="load()">Actualizar datos</button>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button [disabled]="busy() || switching()" (click)="finish()">Cerrar</button>
    </mat-dialog-actions>
  `,
  styleUrl: "./book-workflows.scss",
})
export class BookWorkflowsComponent {
  readonly data = inject<WorkflowDialogData>(MAT_DIALOG_DATA);
  readonly ref = inject(MatDialogRef<BookWorkflowsComponent, WorkflowDialogResult>);
  readonly store = inject(BookService);
  private readonly licensing = inject(LicensingService);
  private readonly dialogs = inject(MatDialog);
  readonly security = inject(BookSecurity);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly catalog = signal<BookCatalog | null>(null);
  readonly review = signal<DayReview | null>(null);
  readonly queries = signal<SavedQueryResult[]>([]);
  readonly queryRefreshPending = signal(false);
  readonly conflict = signal(false);
  readonly busy = signal(false);
  readonly switching = signal(false);
  readonly error = signal("");
  readonly editing = signal<SavedQuery | null>(null);
  readonly staleQuery = computed(() => {
    const editing = this.editing();
    return !!editing && !this.queries().some(({ item }) =>
      item.id === editing.id && item.revision === editing.revision);
  });
  readonly queryBlocked = computed(() => this.conflict() || this.queryRefreshPending() || this.staleQuery());
  readonly copyPath = signal("");
  readonly copy = signal<RestorePreview | null>(null);
  readonly readOnly = this.licensing.readOnly;
  readonly money = money;
  readonly dateLabel = dateLabel;
  readonly fullDate = { weekday: "long", day: "numeric", month: "long", year: "numeric" } as const;
  readonly counted = signal("");
  readonly byUnits = signal(false);
  readonly quantities = signal<Record<number, string>>({});
  readonly cash = computed(() => denominationCount(this.quantities()));
  readonly countedCents = computed(() => {
    if (this.byUnits()) return this.cash().cents;
    try { return parseMoney(this.counted(), true); }
    catch { return null; }
  });
  readonly difference = computed(() => {
    const review = this.review();
    if (!review) return null;
    const cents = this.countedCents();
    return cents === null ? null : (BigInt(cents) - BigInt(review.expected_cents)).toString();
  });
  readonly requiresReason = computed(() => {
    const day = this.review();
    const delta = this.difference();
    return !!day && day.state !== "closed" && (day.pending_count > 0 || (delta !== null && delta !== "0"));
  });
  readonly canAdjust = computed(() => {
    const delta = BigInt(this.difference() ?? "0");
    return this.review()?.state === "open" && delta !== 0n && delta <= MAX_AMOUNT_CENTS && delta >= -MAX_AMOUNT_CENTS;
  });
  readonly labels: Record<QueryPeriod, string> = {
    fixed: "Fechas guardadas", today: "Hoy", current_month: "Este mes", previous_month: "Mes anterior",
  };
  readonly periods = Object.keys(this.labels) as QueryPeriod[];
  name = "";
  reason = "";
  adjust = false;
  credential = "";
  password = "";
  passwordRepeat = "";
  recoveryConfirmation = "";
  readonly newRecovery = signal("");
  rescue = false;
  period: QueryPeriod = "fixed";
  pinned = false;
  useCurrentQuery = false;
  private refresh = false;
  private lastOperation?: { key: string; id: string };

  constructor() {
    if (this.data.mode === "catalog" && this.data.checkedCopy) {
      this.copyPath.set(this.data.checkedCopy.path);
      this.setCopy(this.data.checkedCopy);
    }
    this.destroy.onDestroy(() => {
      this.credential = "";
      this.clearRecovery();
      const token = this.copy()?.token;
      if (token && !this.switching()) void call("discard_backup_preview", { token }).catch(() => undefined);
    });
    void this.load();
  }

  title() {
    if (this.data.mode === "catalog") return "Libros de Nexora";
    if (this.data.mode === "queries") return "Consultas guardadas";
    return "Cierre de jornada";
  }

  private async run(task: () => Promise<void>, focusAfter?: () => string | undefined) {
    if (this.busy() || this.switching()) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set("");
    try { await task(); }
    catch (error) {
      if (this.data.mode !== "catalog" && errorCode(error) === "CONFLICT") this.conflict.set(true);
      if (!this.destroy.destroyed) this.error.set(this.queryRefreshPending()
        ? "El cambio está guardado. Actualiza las consultas para continuar."
        : errorText(error));
    }
    finally {
      this.busy.set(false);
      this.ref.disableClose = this.switching();
      const target = focusAfter?.();
      if (target) this.focusQueryControl(target);
    }
  }

  load() {
    return this.run(() => this.reload());
  }

  retryQueries() {
    return this.run(() => this.reload(),
      () => this.queryRefreshPending() ? "#saved-query-refresh" : "#saved-query-list");
  }

  private focusQueryControl(selector: string) {
    if (!this.destroy.destroyed) afterNextRender(() => {
      this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
    }, { injector: this.injector });
  }

  private async reload() {
    if (this.data.mode === "catalog") this.catalog.set(await call("book_catalog"));
    else if (this.data.mode === "queries") {
      const queries = await call<SavedQueryResult[]>("saved_queries");
      if (this.destroy.destroyed) return;
      this.queries.set(queries);
      this.conflict.set(false);
      this.queryRefreshPending.set(false);
    }
    else {
      const review = await call<DayReview>("day_review", { date: this.data.date });
      if (this.destroy.destroyed) return;
      const previous = this.review();
      this.review.set(review);
      this.conflict.set(false);
      this.adjust = false;
      if (previous?.date === review.date && previous.state === review.state) return;
      this.reason = "";
      this.byUnits.set(false);
      this.quantities.set({});
      this.counted.set(review.saved_counted_cents ? inputMoney(review.saved_counted_cents) : "");
    }
  }

  private async changeBook(action: object, title = this.name.trim() || "libro") {
    this.switching.set(true);
    try {
      await this.security.switchBook(action, title);
      if (!this.destroy.destroyed) this.ref.close();
    } finally {
      if (!this.destroy.destroyed) this.switching.set(false);
    }
  }

  openBook(id: string) {
    const name = this.catalog()?.books.find((book) => book.id === id)?.alias;
    return this.run(() => this.changeBook({ type: "open", id }, name));
  }
  recoverBook(id: string) {
    return this.run(async () => {
      const confirmed = await firstValueFrom(this.dialogs.open(ConfirmComponent, {
        width: "440px",
        data: {
          title: "Recuperar libro en el catálogo",
          message: "Nexora añadirá la carpeta al listado y abrirá el libro con sus datos y su protección actuales.",
          details: [{ label: "Carpeta", value: id }],
          action: "Recuperar y abrir",
        },
      }).afterClosed());
      if (confirmed && !this.destroy.destroyed) await this.changeBook({ type: "recover", id }, "libro recuperado");
    });
  }
  confirmBook(token?: string) {
    return this.run(async () => {
      if (token && this.copy()?.encrypted) {
        const issue = newPasswordIssue(this.password, this.passwordRepeat);
        if (issue) throw new Error(issue.message);
        await this.changeBook({
          type: "import", alias: this.name, token, password: this.password,
          recovery_confirmation: this.recoveryConfirmation,
        });
        this.clearRecovery();
      } else {
        await this.changeBook({ type: token ? "import" : "create", alias: this.name, token });
      }
    });
  }

  generateRecovery(token: string) {
    return this.run(async () => {
      this.recoveryConfirmation = "";
      this.newRecovery.set(await call<string>("new_book_recovery_code", { token }));
    });
  }

  private clearRecovery() {
    this.password = "";
    this.passwordRepeat = "";
    this.recoveryConfirmation = "";
    this.newRecovery.set("");
  }

  chooseCopy() {
    return this.run(async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({ multiple: false, filters: [{ name: "Copias Nexora", extensions: ["nexora", "sqlite"] }] });
      if (typeof path !== "string") return;
      const token = this.copy()?.token;
      if (token) await call("discard_backup_preview", { token });
      this.clearRecovery();
      this.copy.set(null);
      this.copyPath.set(path);
      const verified = await api.inspect(path);
      this.setCopy(verified);
    });
  }

  inspectCopy() {
    return this.run(async () => {
      const credential = this.credential;
      this.credential = "";
      this.setCopy(await api.inspect(this.copyPath(), credential, this.rescue));
    });
  }

  private setCopy(copy: RestorePreview) {
    this.copy.set(copy);
    if (!this.name.trim()) this.name = copy.business;
  }

  updateCount(value: string) {
    const previous = this.difference();
    this.counted.set(value);
    if (this.difference() !== previous) this.adjust = false;
  }

  canCloseDay(day: DayReview) {
    return !this.readOnly() && !this.conflict() && day === this.review() && day.state !== "closed" &&
      this.difference() !== null && (!this.requiresReason() || !!this.reason.trim());
  }

  async closeDay(day: DayReview) {
    if (!this.canCloseDay(day)) return;
    await this.run(async () => {
      const amount = this.countedCents();
      if (amount === null) return;
      const payload = {
        type: "close_day", draft: {
          expected_revision: day.revision, book_revision: day.book_revision,
          reason: this.reason, count: {
            date: day.date, expected_cents: day.expected_cents, counted_cents: amount,
            denominations: this.byUnits() ? this.cash().denominations : null,
            adjustment_reason: this.adjust && this.canAdjust() ? this.reason : null,
          },
        },
      };
      const operation = this.operation(payload);
      await call("mutate", { action: { ...payload, operation, draft: { ...payload.draft, count: { ...payload.draft.count, id: operation } } } });
      this.refresh = true;
      this.ref.close({ refresh: true });
    });
  }

  reopen(day: DayReview) {
    if (this.readOnly() || this.conflict() || day !== this.review() || day.state === "open" || !this.reason.trim()) return;
    return this.run(async () => {
      await this.mutate({ type: "reopen_day", date: day.date, revision: day.revision, reason: this.reason });
      this.refresh = true;
      this.ref.close({ refresh: true });
    });
  }

  applySavedQuery(result: SavedQueryResult) {
    rememberChoice(this.store.book()?.book_id, "query", result.item.id);
    this.ref.close({query:result.resolved});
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
    const query = prior && !this.useCurrentQuery ? prior.query : this.store.query();
    const item = { name: this.name, pinned: this.pinned, period: this.period, query, revision: prior?.revision ?? 0 };
    return this.run(async () => {
      const operation = this.operation({ type: "save_query", item, id: prior?.id });
      await call("mutate", { action: { type: "save_query", operation, item: { ...item, id: prior?.id ?? operation } } });
      this.edit(null);
      this.queryRefreshPending.set(true);
      await this.reload();
    }, () => this.queryRefreshPending() ? "#saved-query-refresh" : undefined);
  }

  deleteQuery(item: SavedQuery) {
    if (this.readOnly() || this.queryBlocked() || this.editing() !== item) return;
    return this.run(async () => {
      await this.mutate({ type: "delete_query", id: item.id, revision: item.revision });
      this.edit(null);
      this.queryRefreshPending.set(true);
      await this.reload();
    }, () => this.queryRefreshPending() ? "#saved-query-refresh" : undefined);
  }

  private operation(action: object) {
    const key = JSON.stringify(action);
    if (this.lastOperation?.key === key) return this.lastOperation.id;
    const id = crypto.randomUUID();
    this.lastOperation = { key, id };
    return id;
  }
  private mutate(action: object) {
    return call<string>("mutate", { action: { ...action, operation: this.operation(action) } });
  }
  finish() {
    this.ref.close(this.refresh ? { refresh: true } : undefined);
  }
}
