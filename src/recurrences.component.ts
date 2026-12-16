import { DateFieldComponent } from "./date-field.component";
import { MoneyInputDirective } from "./money-input.directive";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatDialog, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { ConfirmComponent } from "./confirm.component";
import { categoryName } from "./category-model";
import { movementWarning } from "./movement-review";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule } from "@angular/material/select";
import { call } from "./api";
import { BookService, errorText } from "./book.service";
import { LicensingService } from "./licensing.service";
import { dateLabel, inputMoney, parseMoney, today } from "./money";
import { ErrorMessage } from "./ui";
import { errorCode } from "./ipc-error";
import type { MovementTemplate } from "./types";

type Frequency = "weekly" | "monthly" | "yearly";
type Occurrence = "record" | "skip" | "postpone";
interface Schedule { start: string; end: string | null; frequency: Frequency; paused: boolean }
export interface Recurrence { id: string; template_id: string; schedule: Schedule; revision: number; due: string | null }
export interface RecurrenceNavigation { reopenDate: string }

@Component({
  imports: [
    DateFieldComponent, MoneyInputDirective, FormsModule, MatButtonModule, MatCheckboxModule, MatDialogModule, MatFormFieldModule, MatInputModule, MatProgressBarModule, MatSelectModule, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./book-workflows.scss",
  template: `
    <h2 mat-dialog-title id="workflow-title">Movimientos recurrentes</h2>
    <mat-dialog-content>
      @if (busy()) { <mat-progress-bar mode="indeterminate" aria-label="Procesando recurrencias" /> }
      <nx-error [message]="error()" />
      @if (refreshPending() || !loaded() && error()) {
        <div class="workflow-actions">
          <button mat-stroked-button [disabled]="busy()" (click)="refresh()">Actualizar vencimientos</button>
        </div>
      }
      @if (closedDate(); as date) {
        <div class="workflow-actions">
          <button mat-stroked-button [disabled]="busy()" (click)="ref.close({reopenDate: date})">Revisar cierre de {{ dateLabel(date) }}</button>
          <span class="hint">También puedes indicar una fecha abierta.</span>
        </div>
      }
      <p class="hint">Confirma un vencimiento cuando se produzca el pago o cobro.</p>
      <ul class="workflow-list">
        @for (rule of rules(); track rule.id) {
          <li><span><strong>{{ templateName(rule.template_id) }}</strong>
            <small>{{ frequencies[rule.schedule.frequency] }} · {{ status(rule) }}</small>
          </span>
            @if (!readOnly()) {
              <div class="workflow-actions">
                <button mat-button [disabled]="busy() || stale() || refreshPending()" (click)="edit(rule)">Configurar</button>
                @if (pending(rule)) {
                  <button mat-stroked-button [disabled]="busy() || stale() || refreshPending()" (click)="select(rule)">Revisar</button>
                }
              </div>
            }
          </li>
        } @empty { @if (!busy()) { <li>Aún no hay movimientos recurrentes.</li> } }
      </ul>
      @if (selection(); as rule) {
        <form #occurrenceForm="ngForm" (ngSubmit)="occurrenceForm.valid && confirm(rule)">
          <h3>{{ templateName(rule.template_id) }}</h3>
          <p>Vencimiento {{ dateLabel(rule.due!) }}</p>
          <mat-form-field appearance="outline">
            <mat-label>Acción</mat-label>
            <mat-select [(ngModel)]="choice" name="choice" [disabled]="busy()">
              <mat-option value="record">Registrar movimiento</mat-option>
              <mat-option value="postpone">Reprogramar</mat-option>
              <mat-option value="skip">Omitir esta vez</mat-option>
            </mat-select>
          </mat-form-field>
          @if (choice !== "skip") {
            <nx-date-field
              [label]="choice === 'record' ? 'Fecha del movimiento' : 'Nuevo vencimiento'"
              [(ngModel)]="activityDate" name="activityDate" required [disabled]="busy()"
            />
            @if (choice === "record") {
              @if (templateFor(rule); as template) {
                <p class="hint">Categoría · @if (template.category && template.category !== preferred(template)) {
                  {{ template.category }} →
                } {{ preferred(template) || "Sin categoría" }}</p>
              }
              @if (splitBoxes(rule); as boxes) {
                <div class="workflow-grid" aria-label="Desglose de la recaudación">
                  @for (id of boxes; track id) {
                    <mat-form-field appearance="outline">
                      <mat-label>{{ boxName(id) }} (€)</mat-label>
                      <input matInput inputmode="decimal" nxMoneyInput [(ngModel)]="splitAmounts[id]" [name]="id" required [disabled]="busy()" />
                    </mat-form-field>
                  }
                </div>
              } @else {
                <mat-form-field appearance="outline">
                  <mat-label>Importe (€)</mat-label>
                  <input matInput inputmode="decimal" nxMoneyInput [(ngModel)]="amount" name="amount" required [disabled]="busy()" />
                </mat-form-field>
              }
            }
          }
          <div class="workflow-actions">
            <button type="button" mat-button [disabled]="busy()" (click)="cancelReview()">Cancelar</button>
            <button mat-flat-button type="submit" [disabled]="busy() || readOnly() || refreshPending() || occurrenceForm.invalid">Confirmar</button>
          </div>
        </form>
      } @else if (!readOnly()) {
        @if (templates().length || editing()) {
          <form #ruleForm="ngForm" (ngSubmit)="ruleForm.valid && save()">
            <h3>{{ editing() ? "Configurar recurrencia" : "Nueva recurrencia" }}</h3>
            <mat-form-field appearance="outline">
              <mat-label>Plantilla</mat-label>
              <mat-select [(ngModel)]="template" name="template" required [disabled]="busy() || !!editing()">
                @for (item of templates(); track item.id) { <mat-option [value]="item.id">{{ item.name }}</mat-option> }
              </mat-select>
            </mat-form-field>
            <div class="workflow-grid">
              <mat-form-field appearance="outline"><mat-label>Frecuencia</mat-label>
                <mat-select [(ngModel)]="frequency" name="frequency" [disabled]="busy() || !!editing()">
                  @for (item of frequencyOptions; track item) { <mat-option [value]="item">{{ frequencies[item] }}</mat-option> }
                </mat-select>
              </mat-form-field>
              <nx-date-field label="Primer vencimiento" [(ngModel)]="start" name="start" required [disabled]="busy() || !!editing()" />
              <nx-date-field label="Último día (opcional)" [(ngModel)]="end" name="end" [min]="start" [disabled]="busy()" />
            </div>
            <mat-checkbox [(ngModel)]="paused" name="paused" [disabled]="busy()">Pausar recurrencia</mat-checkbox>
            <div class="workflow-actions">
              <button mat-flat-button type="submit" [disabled]="busy() || stale() || refreshPending() || ruleForm.invalid">Guardar regla</button>
              @if (editing()) {
                <button mat-button type="button" [disabled]="busy()" (click)="edit(null)">Nueva regla</button>
              }
            </div>
          </form>
        } @else if (!busy()) {
          <p>Crea una plantilla desde Más acciones del libro → Plantillas de movimientos para programarla.</p>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end"><button mat-button [disabled]="busy()" (click)="ref.close(changed())">Cerrar</button></mat-dialog-actions>
  `,
})
export class RecurrencesComponent {
  readonly ref = inject(MatDialogRef<RecurrencesComponent, boolean | RecurrenceNavigation>);
  private readonly dialogs = inject(MatDialog);
  readonly readOnly = inject(LicensingService).readOnly;
  private readonly store = inject(BookService);
  private readonly destroy = inject(DestroyRef);
  readonly templates = signal<MovementTemplate[]>([]);
  readonly rules = signal<Recurrence[]>([]);
  readonly editing = signal<Recurrence | null>(null);
  readonly selection = signal<Recurrence | null>(null);
  readonly busy = signal(false);
  readonly loaded = signal(false);
  readonly stale = signal(false);
  readonly refreshPending = signal(false);
  readonly error = signal("");
  readonly changed = signal(false);
  readonly closedDate = signal("");
  readonly dateLabel = dateLabel;
  readonly frequencies: Record<Frequency, string> = { weekly: "Semanal", monthly: "Mensual", yearly: "Anual" };
  readonly frequencyOptions = Object.keys(this.frequencies) as Frequency[];
  template = "";
  frequency: Frequency = "monthly";
  start = today();
  end = "";
  paused = false;
  choice: Occurrence = "record";
  activityDate = today();
  amount = "";
  splitAmounts: Record<string, string> = {};
  private lastOperation?: { key: string; id: string };

  constructor() { void this.refresh(); }

  private async run(task: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set("");
    this.closedDate.set("");
    try { await task(); }
    catch (error) {
      if (!this.destroy.destroyed) this.error.set(this.refreshPending()
        ? "El cambio está guardado. Actualiza los vencimientos para continuar."
        : errorText(error));
    }
    finally { this.busy.set(false); this.ref.disableClose = false; }
  }

  private async reload() {
    if (this.stale() && await this.store.refresh() !== "applied")
      throw new Error("No se pudo actualizar el libro. Vuelve a intentarlo.");
    const [templates, rules] = await Promise.all([
      call<MovementTemplate[]>("movement_templates"), call<Recurrence[]>("recurrences"),
    ]);
    if (this.destroy.destroyed) return;
    this.templates.set(templates);
    this.rules.set(rules);
    this.loaded.set(true);
    this.stale.set(false);
    this.refreshPending.set(false);
  }

  refresh() { return this.run(() => this.reload()); }

  templateFor(rule: Recurrence) {
    return this.templates().find(item => item.id === rule.template_id);
  }
  preferred(template: MovementTemplate) {
    return categoryName(template.category ?? "", this.store.book()?.category_settings);
  }

  templateName(id: string) { return this.templates().find((item) => item.id === id)?.name ?? "Plantilla retirada"; }
  boxName(id: string) { return this.store.boxName(id); }
  splitBoxes(rule: Recurrence) {
    const template = this.templateFor(rule);
    return template?.split && template.boxes.length > 1 ? template.boxes : null;
  }
  pending(rule: Recurrence) { return !rule.schedule.paused && rule.due !== null && rule.due <= today(); }
  status(rule: Recurrence) {
    if (rule.schedule.paused) return "Pausada";
    if (!rule.due) return "Terminada";
    return (this.pending(rule) ? "Pendiente · " : "Próximo vencimiento · ") + dateLabel(rule.due);
  }

  edit(rule: Recurrence | null) {
    this.cancelReview();
    this.editing.set(rule);
    this.template = rule?.template_id ?? "";
    this.frequency = rule?.schedule.frequency ?? "monthly";
    this.start = rule?.schedule.start ?? today();
    this.end = rule?.schedule.end ?? "";
    this.paused = rule?.schedule.paused ?? false;
  }

  cancelReview() {
    this.selection.set(null);
    this.closedDate.set("");
    this.error.set("");
  }

  select(rule: Recurrence) {
    this.cancelReview();
    this.selection.set(rule);
    this.choice = "record";
    this.activityDate = rule.due ?? today();
    const template = this.templateFor(rule);
    const fixed = template?.fixed_cents;
    this.amount = fixed ? inputMoney(fixed) : "";
    this.splitAmounts = Object.fromEntries(template?.allocations.map(({ box_id, cents }) => [box_id, inputMoney(cents)]) ?? []);
  }

  save() {
    if (this.readOnly() || this.stale() || this.refreshPending()) return;
    return this.run(async () => {
      const current = this.editing();
      const action = { type: "save_recurrence", template: this.template, revision: current?.revision ?? 0,
        schedule: { frequency: this.frequency, start: this.start, end: this.end || null, paused: this.paused } };
      const operation = this.operation({ ...action, id: current?.id });
      await call("mutate", { action: { ...action, operation, id: current?.id ?? operation } });
      this.changed.set(true);
      this.refreshPending.set(true);
      this.edit(null);
      await this.reload();
    });
  }

  confirm(rule: Recurrence) {
    if (this.readOnly() || this.stale() || this.refreshPending() || this.selection() !== rule) return;
    return this.run(async () => {
      const item = this.choice === "skip" ? { type: "skip" }
        : this.choice === "postpone" ? { type: "postpone", date: this.activityDate }
          : this.record(rule);
      if ("cents" in item) {
        const template = this.templateFor(rule)!;
        const warning = await movementWarning({
          id: "", date: item.date, cents: item.cents, kind: template.kind,
          concept: template.concept || template.name,
        }, this.store.book()?.category_settings);
        if (this.destroy.destroyed) return;
        if (warning && !await firstValueFrom(this.dialogs.open(ConfirmComponent, {
          data: { title: "¿Registrar este vencimiento?", message: warning, action: "Registrar de todos modos" },
          width: "440px",
        }).afterClosed())) return;
        if (this.destroy.destroyed || this.readOnly()) return;
      }
      const action = { type: "handle_occurrence", id: rule.id, revision: rule.revision, action: item };
      try {
        await call("mutate", { action: { ...action, operation: this.operation(action) } });
      } catch (error) {
        if ("cents" in item && errorCode(error) === "DAY_CLOSED") this.closedDate.set(this.activityDate);
        if (errorCode(error) === "CONFLICT") {
          this.selection.set(null);
          this.loaded.set(false);
          this.stale.set(true);
        }
        throw error;
      }
      this.changed.set(true);
      this.refreshPending.set(true);
      // Handling an occurrence advances this rule by one revision. Keep any
      // schedule edits, without accepting unrelated changes from a later read.
      const editing = this.editing();
      if (editing?.id === rule.id && editing.revision === rule.revision)
        this.editing.set({ ...editing, revision: rule.revision + 1 });
      this.selection.set(null);
      await this.reload();
    });
  }

  private record(rule: Recurrence) {
    const template = this.templateFor(rule);
    if (!template) throw new Error("La plantilla retirada ya no está disponible.");
    const allocations = this.splitBoxes(rule)?.map((box_id) => ({ box_id, cents: parseMoney(this.splitAmounts[box_id] ?? "") }));
    const cents = allocations
      ? allocations.reduce((sum, item) => sum + BigInt(item.cents), 0n).toString()
      : parseMoney(this.amount);
    return { type: "reviewed_record", date: this.activityDate, cents, allocations,
      category: this.preferred(template), template_version: template.version };
  }

  private operation(action: object) {
    const key = JSON.stringify(action);
    if (this.lastOperation?.key === key) return this.lastOperation.id;
    const id = crypto.randomUUID();
    this.lastOperation = { key, id };
    return id;
  }
}
