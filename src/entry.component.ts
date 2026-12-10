import { DateFieldComponent } from "./date-field.component";
import { MoneyInputDirective } from "./money-input.directive";
import { MatSelectModule } from "@angular/material/select";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatInputModule } from "@angular/material/input";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatButtonModule } from "@angular/material/button";
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  ChangeDetectionStrategy,
  inject,
  signal,
  OnDestroy,
  HostListener,
  viewChild,
  viewChildren,
} from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { ReactiveFormsModule, FormControl, FormGroup, FormGroupDirective } from "@angular/forms";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogRef,
  MatDialogState,
} from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import type { ErrorStateMatcher } from "@angular/material/core";
import { MatAutocompleteModule, MatAutocompleteTrigger } from "@angular/material/autocomplete";
import { MatExpansionModule, MatExpansionPanel } from "@angular/material/expansion";
import { firstValueFrom, Subscription } from "rxjs";
import { Icon, ErrorMessage } from "./ui";
import { ConfirmComponent } from "./confirm.component";
import {
  BookService,
  emptyQuery,
  errorText,
  hasMovementFilters,
  SavedRefreshError,
} from "./book.service";
import { api, desktop, previewOnly } from "./api";
import { errorCode } from "./ipc-error";
import { LicensingService } from "./licensing.service";
import { MovementAttachmentsComponent } from "./movement-attachments.component";
import { UpdaterService } from "./updater.service";
import { kindLabels, sign } from "./domain";
import {
  inputMoney,
  isNegative,
  money,
  parseMoney,
  today,
  dateLabel,
  isBookDate,
  MAX_AMOUNT_CENTS,
} from "./money";
import { movementSeed } from "./movement-templates";
import type { Entry, EntryDraft, EntryView, Kind, MovementTemplate } from "./types";

export interface EntryData {
  kind: Kind;
  date?: string;
  initial?: Entry;
  duplicate?: Entry;
  template?: MovementTemplate;
  allocationOnly?: boolean;
  beforeId?: string;
  afterId?: string;
  restoreReading?: () => void;
  reveal?: (date: string, id: string) => void;
}
@Component({
  standalone: true,
  host: { class: "entry-panel" },
  imports: [
    DateFieldComponent,
    MoneyInputDirective,
    MatButtonModule,
    MatButtonToggleModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    MatExpansionModule,
    MatAutocompleteModule,
    ReactiveFormsModule,
    Icon,
    ErrorMessage,
    NgTemplateOutlet,
    MovementAttachmentsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./entry.component.scss",
  template: ` <header class="panel-header">
      <div>
        <h2 id="entry-title" tabindex="-1">
          {{
            data.allocationOnly
              ? "Completar desglose"
              : data.duplicate
                ? "Duplicar movimiento"
                : data.initial
                  ? "Editar movimiento"
                  : adjustment()
                    ? "Ajustar el fondo"
                    : outgoing()
                      ? "Nueva salida"
                      : "Nueva entrada"
          }}
        </h2>
        @if (!data.allocationOnly) {
          <div class="direction-note" [class.out]="outgoing()">
            <nx-icon [name]="outgoing() ? 'up' : 'down'" /><span>{{
              outgoing()
                ? "Sale efectivo del fondo general"
                : "Entra efectivo al fondo general"
            }}</span>
          </div>
        }
      </div>
      <button
        mat-icon-button
        aria-label="Cerrar ventana"
        [disabled]="busy()"
        (click)="close()"
      >
        <nx-icon name="close" />
      </button>
    </header>
    @if (busy()) {
      <mat-progress-bar mode="indeterminate" />
    }
    <ng-template #conceptField>
      <mat-form-field appearance="outline" subscriptSizing="dynamic"
        ><mat-label>Concepto</mat-label
        ><input
          matInput
          data-concept
          [formControl]="form.controls.concept"
          [required]="!collection()"
          [errorStateMatcher]="conceptErrorState"
          maxlength="500"
          [matAutocomplete]="conceptSuggestions"
          [placeholder]="suggested() || '¿A qué corresponde?'"
        /><mat-hint>{{
          suggested()
            ? "Si lo dejas vacío, se utilizará «" + suggested() + "»."
            : collection()
              ? "Puedes dejarlo vacío para usar el nombre de las cajas."
              : "Indica el motivo del movimiento."
        }}</mat-hint>
        @if (form.controls.concept.hasError("required") || form.controls.concept.hasError("missingConcept")) {
          <mat-error>Escribe un concepto para este movimiento.</mat-error>
        }</mat-form-field
      ><mat-autocomplete #conceptSuggestions="matAutocomplete">
        @for (c of matchingConcepts(); track c) {
          <mat-option [value]="c">{{ c }}</mat-option>
        }
      </mat-autocomplete>
    </ng-template>
    <form [formGroup]="form" (ngSubmit)="save(false)" class="entry-form">
      <div class="panel-scroll">
        @if (data.allocationOnly && data.initial) {
          <p class="editing-reference">
            {{ data.initial.concept }} · {{ dateLabel(data.initial.date) }}
          </p>
          <p class="help">
            Reparte el total de
            <strong>{{ money(data.initial.cents) }}</strong> entre estas cajas.
          </p>
        } @else if (data.initial) {
          <p class="editing-reference">
            Corrigiendo: {{ data.initial.concept }}
          </p>
        }
        @if (inactiveBoxesAmount() !== null) {
          <p class="pending-note">
            {{ appliedTemplate() ? "La plantilla usa cajas inactivas." : "El original usa cajas inactivas." }}
            Selecciona las cajas actuales y revisa cómo repartir el importe.
            @if (inactiveBoxesAmount(); as reference) {
              Importe de referencia: {{ reference }} €.
            }
          </p>
        }
        @if (
          !data.allocationOnly &&
          form.controls.date.valid &&
          form.controls.date.value !== today()
        ) {
          <p class="past-date-note">
            {{ data.initial ? "Fecha del movimiento" : "Fecha de registro" }}
            <strong>{{ dateLabel(form.controls.date.value) }}</strong>
          </p>
        }
        @if (error()) {
          <nx-error
            data-save-error
            tabindex="-1"
            [message]="error()"
            [heading]="
              committed()
                ? 'El movimiento ya está guardado'
                : 'No se ha guardado el movimiento'
            "
          />
        }
        @if (committed() || allocationConflict()) {
          <button
            data-refresh-action
            mat-stroked-button
            type="button"
            disabledInteractive
            [disabled]="store.loading()"
            (click)="refreshSaved()"
          >
            {{ committed() ? "Actualizar libro" : "Actualizar pendientes" }}
          </button>
        }
        <div
          class="entry-fields"
          [attr.inert]="busy() || committed() || allocationConflict() ? '' : null"
        >
          @if (canUseTemplate()) {
            <div class="template-tools">
              <button mat-stroked-button type="button" disabledInteractive [disabled]="busy() || updaterLocked() || openingTemplatePicker()" (click)="pickTemplate()">
                Usar plantilla
              </button>
              @if (appliedTemplate(); as name) {
                <span role="status">{{ name }}</span>
              }
            </div>
          }
          @if (!data.allocationOnly) {
            <div class="form-grid">
              <nx-date-field
                label="Fecha"
                formControlName="date"
                [min]="store.book()!.settings!.opening_date"
                required
              /><mat-form-field appearance="outline" subscriptSizing="dynamic"
                ><mat-label>Clase</mat-label
                ><mat-select formControlName="kind">
                  @for (k of kinds(); track k) {
                    <mat-option [value]="k">{{ labels[k] }}</mat-option>
                  }
                </mat-select></mat-form-field
              >
            </div>
            @if (collection()) {
              <fieldset>
                <legend>¿De qué cajas viene?</legend>
                <div class="box-choices">
                  @for (b of availableBoxes(); track b.id) {
                    <mat-checkbox
                      [checked]="boxes().includes(b.id)"
                      (change)="toggleBox(b.id)"
                      >{{ b.name
                      }}{{ b.active ? "" : " · inactiva" }}</mat-checkbox
                    >
                  }
                </div>
                @if (boxError()) {
                  <p class="field-error">Selecciona al menos una caja.</p>
                }
              </fieldset>
            }

            @if (grouped()) {
              <mat-button-toggle-group
                aria-label="Distribución de la recaudación"
                [value]="split()"
                (change)="split.set($event.value); dirty = true"
                ><mat-button-toggle [value]="true">Por caja</mat-button-toggle
                ><mat-button-toggle [value]="false"
                  >Sin desglose</mat-button-toggle
                ></mat-button-toggle-group
              >
            }
          }
          @if (grouped() && split()) {
            <div
              class="allocation-fields"
              role="group"
              aria-label="Importes por caja"
            >
              @for (id of boxes(); track id) {
                <div class="allocation-field">
                  <label class="field-caption" [for]="'allocation-' + id">
                    Importe {{ boxName(id) }}
                  </label>
                  <mat-form-field appearance="outline" subscriptSizing="dynamic"
                    ><input
                      matInput
                      [id]="'allocation-' + id"
                      inputmode="decimal" nxMoneyInput
                      [value]="amounts()[id] || ''"
                      [attr.aria-invalid]="allocationErrors()[id] ? true : null"
                      [aria-describedby]="
                        allocationErrors()[id] ? 'allocation-error-' + id : ''
                      "
                      (input)="setAmount(id, $any($event.target).value)"
                      (blur)="formatAllocation(id)"
                    /><span matTextSuffix>€</span></mat-form-field
                  >
                  @if (allocationErrors()[id]) {
                    <p
                      class="field-error"
                      role="status"
                      [id]="'allocation-error-' + id"
                    >
                      {{ boxName(id) }}: {{ allocationErrors()[id] }}
                    </p>
                  }
                </div>
              }
              <div class="allocation-total">
                <span>{{
                  data.allocationOnly ? "Total repartido" : "Entrada total"
                }}</span
                ><strong>{{ total() }}</strong>
              </div>
              @if (allocationTotalError()) {
                <p class="field-error" role="status">
                  {{ allocationTotalError() }}
                </p>
              }
            </div>
          } @else {
            <mat-form-field
              appearance="outline"
              subscriptSizing="dynamic"
              class="amount-field"
              ><mat-label>Importe</mat-label
              ><input
                matInput
                formControlName="amount"
                aria-label="Importe"
                inputmode="decimal" nxMoneyInput
                placeholder="0,00"
                autocomplete="off"
                (blur)="formatAmount()"
              /><span matTextSuffix>€</span>
              @if (form.controls.amount.hasError("invalid")) {
                <mat-error>{{
                  form.controls.amount.getError("invalid")
                }}</mat-error>
              }
            </mat-form-field>
          }
          @if (!data.allocationOnly) {
            <ng-container [ngTemplateOutlet]="conceptField" />
            @if (grouped() && !split()) {
              <p class="pending-note">
                Se suma una sola vez al fondo. La distribución entre cajas quedará
                pendiente.
              </p>
            }
            @if (adjustment()) {
              <p class="help">
                Explica el motivo en el concepto. Los ajustes se muestran
                separados de recaudaciones y gastos.
              </p>
            }
            <mat-expansion-panel
              class="additional-options"
              (opened)="positionsExpanded = true; loadPositions()"
              (closed)="positionsExpanded = false"
              [expanded]="
                !!seed.notes ||
                !!seed.category ||
                !!data.beforeId ||
                !!data.afterId
              "
              ><mat-expansion-panel-header
                ><mat-panel-title
                  >Categoría, notas y posición</mat-panel-title
                ></mat-expansion-panel-header
              ><mat-form-field appearance="outline" subscriptSizing="dynamic"
                ><mat-label>Categoría</mat-label
                ><input
                  matInput
                  formControlName="category"
                  maxlength="100"
                  [matAutocomplete]="categorySuggestions" /></mat-form-field
              ><mat-autocomplete #categorySuggestions="matAutocomplete">
                @for (c of matchingCategories(); track c) {
                  <mat-option [value]="c">{{ c }}</mat-option>
                }</mat-autocomplete
              ><mat-form-field appearance="outline" subscriptSizing="dynamic"
                ><mat-label>Observaciones</mat-label
                ><textarea
                  matInput
                  formControlName="notes"
                  rows="3"
                  maxlength="5000"
                ></textarea>
              </mat-form-field>
              @if (positionsLoading()) {
                <p class="help" role="status">Cargando movimientos del día…</p>
              }
              @if (positionError()) {
                <p class="field-error" role="alert">{{ positionError() }}</p>
                <button mat-button type="button" (click)="loadPositions()">
                  Reintentar
                </button>
              }
              @if (sameDay().length > 200) {
                <mat-form-field appearance="outline" subscriptSizing="dynamic"
                  ><mat-label>Buscar posición por concepto u orden</mat-label
                  ><input matInput [formControl]="positionSearch"
                /></mat-form-field>
                <p class="help">
                  Busca un movimiento para colocarlo antes o después.
                </p>
              }
              <mat-form-field appearance="outline" subscriptSizing="dynamic"
                ><mat-label>Posición</mat-label
                ><mat-select formControlName="position"
                  ><mat-option value="">{{
                    data.initial && data.initial.date === form.controls.date.value
                      ? "Mantener posición"
                      : "Al final del día"
                  }}</mat-option>
                  @for (e of positionOptions(); track e.id) {
                    <mat-option [value]="'before:' + e.id"
                      >Antes de {{ e.concept }}</mat-option
                    ><mat-option [value]="'after:' + e.id"
                      >Después de {{ e.concept }}</mat-option
                    >
                  }
                </mat-select></mat-form-field
              ></mat-expansion-panel
            >
          }
        </div>
      @if (desktop && !data.initial && !committed()) {
        <section class="draft-receipts" aria-label="Comprobantes del movimiento">
          @for (path of attachmentPaths(); track path) {
            <div class="draft-receipt">
              <span>{{ attachmentName(path) }}</span>
              <button mat-button type="button" [disabled]="busy()" (click)="removeDraftAttachment(path)"
                [attr.aria-label]="'Quitar ' + attachmentName(path)">Quitar</button>
            </div>
          }
          <button mat-button type="button" [disabled]="busy() || choosingAttachment() || updaterLocked() || attachmentPaths().length >= 5"
            (click)="chooseAttachment()">Adjuntar PDF o imagen</button>
        </section>
      }
      @if (data.initial && !data.allocationOnly && !committed()) {
        @defer (on interaction) {
          <nx-movement-attachments [entry]="data.initial.id" [blocked]="busy() || licensing.readOnly() || updaterLocked()" />
        } @placeholder {
          <button mat-button type="button">Comprobantes del movimiento</button>
        }
      }
      </div>
      <footer class="panel-footer" [class.allocation-footer]="data.allocationOnly">
        <button mat-button type="button" [disabled]="busy()" (click)="close()">
          {{ committed() ? "Cerrar" : "Cancelar" }}
        </button>
        <div>
          @if (data.allocationOnly || (!data.initial && !data.duplicate)) {
            <button
              mat-stroked-button
              type="button"
              [disabled]="busy() || updaterLocked()"
              (click)="save(true)"
            >
              {{
                data.allocationOnly
                  ? "Guardar y pasar al siguiente"
                  : "Guardar y añadir otra"
              }}
            </button>
          }
          <button mat-flat-button [disabled]="busy() || updaterLocked()">
            {{ busy() ? "Guardando…" : "Guardar" }}
          </button>
        </div>
      </footer>
    </form>`,
})
export class EntryComponent implements OnDestroy {
  data = inject<EntryData>(MAT_DIALOG_DATA);
  ref = inject(MatDialogRef<EntryComponent>);
  dialogs = inject(MatDialog);
  private formDirective = viewChild.required(FormGroupDirective);
  private additionalOptions = viewChild(MatExpansionPanel);
  suggestions = viewChildren(MatAutocompleteTrigger);
  store = inject(BookService);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly seed = movementSeed(
    this.data.initial ?? this.data.duplicate ?? this.data.template,
    this.store.book()?.boxes ?? [],
    !!this.data.initial,
  );
  readonly inactiveBoxesAmount = signal(this.seed.reassign ? this.seed.amount : null);
  readonly appliedTemplate = signal(this.data.template?.name ?? "");
  readonly openingTemplatePicker = signal(false);
  snack = inject(MatSnackBar);
  updater = inject(UpdaterService);
  labels = kindLabels;
  money = money;
  allocationTotalError = signal("");
  readonly conceptErrorState: ErrorStateMatcher = {
    isErrorState: (control) =>
      control?.hasError("missingConcept") === true ||
      !!(control?.hasError("required") && control.dirty && control.touched),
  };
  dirty = false;
  readonly desktop = desktop;
  readonly attachmentPaths = signal<string[]>([]);
  readonly choosingAttachment = signal(false);
  private attachmentOperation?: { key: string; id: string };
  busy = signal(false);
  committed = signal(false);
  allocationConflict = signal(false);
  error = signal("");
  boxError = signal(false);
  boxes = signal(this.seed.boxes);
  split = signal(!!this.data.allocationOnly || this.seed.split);
  amounts = signal<Record<string, string>>(this.seed.amounts);
  form = new FormGroup({
    date: new FormControl(
      this.data.initial?.date ?? this.data.date ?? today(),
      { nonNullable: true },
    ),
    kind: new FormControl<Kind>(this.seed.kind ?? this.data.kind, {
      nonNullable: true,
    }),
    concept: new FormControl(this.seed.concept, {
      nonNullable: true,
    }),
    amount: new FormControl(this.seed.amount, {
      nonNullable: true,
    }),
    category: new FormControl(this.seed.category, {
      nonNullable: true,
    }),
    notes: new FormControl(this.seed.notes, {
      nonNullable: true,
    }),
    position: new FormControl(
      this.data.beforeId
        ? "before:" + this.data.beforeId
        : this.data.afterId
          ? "after:" + this.data.afterId
          : "",
      { nonNullable: true },
    ),
  });
  today = today;
  positionSearch = new FormControl("", { nonNullable: true });
  dateLabel = dateLabel;
  allocationErrors = signal<Record<string, string>>({});
  private baseline = this.snapshot();
  private sub = new Subscription();
  @HostListener("window:resize") resize() {
    const wide = innerWidth >= 1100;
    this.ref.updateSize(wide ? "480px" : "560px", wide ? "100dvh" : "");
    this.ref.updatePosition(wide ? { right: "0", top: "0" } : {});
  }
  snapshot() {
    return JSON.stringify({
      form: this.form.getRawValue(),
      boxes: this.boxes(),
      split: this.split(),
      amounts: this.amounts(),
      attachments: this.attachmentPaths(),
    });
  }
  attachmentName(path: string) {
    return path.split(/[\\/]/).at(-1) ?? path;
  }
  removeDraftAttachment(path: string) {
    this.attachmentPaths.update((items) => items.filter((item) => item !== path));
  }
  async chooseAttachment() {
    if (this.busy() || this.choosingAttachment() || this.attachmentPaths().length >= 5) return;
    this.choosingAttachment.set(true);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({ multiple: false, filters: [{ name: "PDF, PNG o JPEG", extensions: ["pdf", "png", "jpg", "jpeg"] }] });
      if (typeof path === "string" && !this.destroy.destroyed && !this.attachmentPaths().includes(path))
        this.attachmentPaths.update((items) => [...items, path]);
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally { this.choosingAttachment.set(false); }
  }
  constructor() {
    this.sub.add(
      this.ref.afterOpened().subscribe(() => {
        requestAnimationFrame(() => {
          // Opening animations must not steal focus after the user has started
          // typing into another field (including a fast keyboard-driven entry).
          if (
            this.dialogs.openDialogs.at(-1) !== this.ref ||
            document.activeElement?.closest(".entry-panel")
          )
            return;
          this.focusEntry(!!(this.data.duplicate || this.data.template));
        });
      }),
    );
    this.sub.add(this.ref.backdropClick().subscribe(() => void this.close()));
    this.sub.add(
      this.ref.keydownEvents().subscribe((e) => {
        if (
          e.key === "Escape" &&
          !e.defaultPrevented &&
          this.dialogs.openDialogs.at(-1) === this.ref
        ) {
          if (this.suggestions().some((trigger) => trigger.panelOpen)) return;
          e.preventDefault();
          void this.close();
        }
      }),
    );
    this.sub.add(
      this.form.controls.date.valueChanges.subscribe(() => {
        this.form.controls.position.setValue("");
        this.positionSearch.setValue("");
        void this.loadPositions();
      }),
    );
  }
  ngOnDestroy() {
    ++this.positionRequest;
    this.sub.unsubscribe();
  }
  canUseTemplate() {
    return !previewOnly && !this.data.initial && !this.data.duplicate && !this.adjustment();
  }
  async pickTemplate() {
    if (!this.canUseTemplate() || this.busy() || this.updaterLocked() || this.openingTemplatePicker()) return;
    this.openingTemplatePicker.set(true);
    try {
      const { MovementTemplatesComponent, movementTemplatesDialog } =
        await import("./movement-templates.component");
      if (this.destroy.destroyed || this.dialogs.openDialogs.at(-1) !== this.ref) return;
      const picker = this.dialogs.open(MovementTemplatesComponent, {
        ...movementTemplatesDialog,
        data: { direction: this.outgoing() ? "out" : "in" },
      });
      const template = await firstValueFrom(picker.afterClosed());
      if (!template || this.destroy.destroyed || this.updaterLocked() ||
        this.dialogs.openDialogs.at(-1) !== this.ref) return;
      const v = this.form.getRawValue();
      const enteredValues = !!(v.concept || v.amount || v.category || v.notes || this.boxes().length);
      if ((enteredValues || this.snapshot() !== this.baseline) &&
        !(await this.confirm(
          "¿Sustituir los datos del movimiento?",
          "Se aplicarán los datos de la plantilla. Se conservarán la fecha y la posición seleccionadas.",
          "Aplicar plantilla",
        ))) return;
      if (this.destroy.destroyed || this.updaterLocked()) return;
      const seed = movementSeed(template, this.store.book()?.boxes ?? []);
      this.form.patchValue({
        kind: template.kind,
        concept: seed.concept,
        amount: seed.amount,
        category: seed.category,
        notes: seed.notes,
      });
      this.boxes.set(seed.boxes);
      this.split.set(seed.split);
      this.amounts.set(seed.amounts);
      this.inactiveBoxesAmount.set(seed.reassign ? seed.amount : null);
      this.appliedTemplate.set(template.name);
      this.form.controls.amount.setErrors(null);
      this.form.controls.concept.setErrors(null);
      this.form.markAsUntouched();
      this.boxError.set(false);
      this.allocationErrors.set({});
      this.allocationTotalError.set("");
      this.error.set("");
      if (seed.category || seed.notes) this.additionalOptions()?.open();
      afterNextRender(() => this.focusEntry(true), { injector: this.injector });
    } catch (error) {
      if (!this.destroy.destroyed)
        this.snack.open(errorText(error), "Cerrar", { duration: 6000 });
    } finally {
      this.openingTemplatePicker.set(false);
    }
  }
  private focusEntry(reviewAmount: boolean) {
    if (this.dialogs.openDialogs.at(-1) !== this.ref) return;
    const selector =
      this.data.allocationOnly || (reviewAmount && this.grouped() && this.split())
        ? ".allocation-fields input"
        : reviewAmount && this.inactiveBoxesAmount() === null
          ? ".amount-field input"
          : this.collection()
            ? ".box-choices input"
            : "input[data-concept]";
    this.host.nativeElement.querySelector<HTMLInputElement>(selector)?.focus();
  }
  matchingConcepts = () =>
    this.store
      .book()!
      .concepts.filter((c) =>
        c
          .toLocaleLowerCase("es")
          .includes(this.form.controls.concept.value.toLocaleLowerCase("es")),
      )
      .slice(0, 12);
  matchingCategories = () =>
    this.store
      .book()!
      .categories.filter((c) =>
        c
          .toLocaleLowerCase("es")
          .includes(this.form.controls.category.value.toLocaleLowerCase("es")),
      )
      .slice(0, 12);
  outgoing = () => sign(this.form.controls.kind.value) < 0;
  collection = () => this.form.controls.kind.value === "collection";
  adjustment = () => this.form.controls.kind.value.startsWith("adjustment");
  grouped = () => this.collection() && this.boxes().length > 1;
  private readonly licensing = inject(LicensingService);
  updaterLocked = () =>
    this.licensing.readOnly() ||
    this.committed() ||
    this.allocationConflict() ||
    this.store.refreshRequired() ||
    this.store.backupBlocked() ||
    this.store.saving() ||
    this.updater.locked();
  kinds = (): Kind[] =>
    this.adjustment()
      ? ["adjustment_positive", "adjustment_negative"]
      : this.outgoing()
        ? ["expense", "other_outgoing"]
        : ["collection", "other_income"];
  availableBoxes = () =>
    this.store
      .book()!
      .boxes.filter((b) => b.active || this.data.initial?.boxes.includes(b.id));
  boxName = (id: string) =>
    this.store.book()!.boxes.find((b) => b.id === id)?.name ?? id;
  suggested = () =>
    this.collection()
      ? this.boxes()
          .map((id) => this.boxName(id))
          .join(" + ")
      : "";
  positionsExpanded = false;
  readonly sameDay = signal<EntryView[]>([]);
  readonly positionsLoading = signal(false);
  readonly positionError = signal("");
  private positionRequest = 0;

  async loadPositions() {
    const request = ++this.positionRequest;
    const date = this.form.controls.date.value;
    this.sameDay.set([]);
    this.positionError.set("");
    this.positionsLoading.set(false);
    if (!this.positionsExpanded || !isBookDate(date)) return;
    const current = this.store.book();
    if (!current) return;
    const q = current.query;
    const completeDay =
      !hasMovementFilters(q) &&
      (!q.from || q.from <= date) &&
      (!q.to || date <= q.to);
    try {
      this.positionsLoading.set(!completeDay);
      const source = completeDay
        ? current
        : await api.book({ ...emptyQuery(), from: date, to: date });
      if (request === this.positionRequest) {
        this.sameDay.set(
          source.entries.filter(
            (e) =>
              e.date === date && !e.voided && e.id !== this.data.initial?.id,
          ),
        );
      }
    } catch (error) {
      if (request === this.positionRequest)
        this.positionError.set(errorText(error));
    } finally {
      if (request === this.positionRequest) this.positionsLoading.set(false);
    }
  }
  positionOptions() {
    const entries = this.sameDay();
    if (entries.length <= 200) return entries;
    const query = this.positionSearch.value.trim().toLocaleLowerCase("es");
    const selected = this.form.controls.position.value.split(":")[1];
    const matches = entries
      .filter(
        (e) =>
          !query ||
          `${e.position} ${e.concept}`.toLocaleLowerCase("es").includes(query),
      )
      .slice(0, 100);
    const anchor = entries.find((e) => e.id === selected);
    if (anchor && !matches.some((e) => e.id === anchor.id))
      matches.push(anchor);
    return matches;
  }
  toggleBox(id: string) {
    const previous = this.boxes();
    const next = previous.includes(id)
      ? previous.filter((box) => box !== id)
      : [...previous, id];
    if (this.split() && previous.length === 1 && next.length === 2) {
      this.setAmount(previous[0], this.form.controls.amount.value);
    }
    if (this.split() && previous.length === 2 && next.length === 1) {
      this.form.controls.amount.setValue(this.amounts()[next[0]] ?? "");
    }
    this.boxes.set(next);
    this.dirty = true;
    this.boxError.set(false);
    this.allocationTotalError.set("");
  }
  setAmount(id: string, value: string) {
    this.amounts.update((a) => ({ ...a, [id]: value }));
    this.dirty = true;
    this.allocationTotalError.set("");
  }
  formatAmount() {
    try {
      this.form.controls.amount.setValue(
        inputMoney(parseMoney(this.form.controls.amount.value)),
        { emitEvent: false },
      );
    } catch {
      /* Invalid input stays untouched so it can be corrected. */
    }
  }
  formatAllocation(id: string) {
    try {
      const value = inputMoney(parseMoney(this.amounts()[id] ?? ""));
      this.amounts.update((amounts) => ({ ...amounts, [id]: value }));
      this.allocationErrors.update((errors) => {
        const remaining = { ...errors };
        delete remaining[id];
        return remaining;
      });
    } catch {
      /* Validation identifies the affected box when saving. */
    }
  }
  sum() {
    return this.boxes()
      .reduce((t, id) => t + BigInt(parseMoney(this.amounts()[id] ?? "")), 0n)
      .toString();
  }
  total() {
    try {
      return money(this.sum());
    } catch {
      return "—";
    }
  }
  async confirm(title: string, message: string, action = "Continuar") {
    return firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          data: { title, message, action },
          width: "440px",
        })
        .afterClosed(),
    );
  }
  async close() {
    if (this.busy() || this.dialogs.openDialogs.at(-1) !== this.ref) return;
    if (this.committed()) {
      this.ref.close();
      return;
    }
    if (
      this.snapshot() !== this.baseline &&
      !(await this.confirm(
        "¿Descartar los cambios?",
        "El movimiento todavía no se ha guardado.",
        "Descartar",
      ))
    )
      return;
    this.ref.close();
  }
  async refreshSaved() {
    if (this.store.loading()) return;
    const refreshed = await this.store.load();
    if (this.destroy.destroyed) return;
    if (refreshed) this.ref.close();
    else {
      this.error.set(
        this.committed()
          ? "El movimiento ya está guardado. No se ha podido actualizar la vista; vuelve a intentarlo."
          : "No se ha podido actualizar la lista de pendientes. Vuelve a intentarlo.",
      );
    }
  }
  async save(again: boolean) {
    if (this.busy() || this.updaterLocked() || this.ref.getState() !== MatDialogState.OPEN) return;
    this.error.set("");
    this.boxError.set(false);
    this.allocationErrors.set({});
    this.allocationTotalError.set("");
    const v = this.form.getRawValue();
    try {
      if (this.collection() && !this.boxes().length) {
        this.boxError.set(true);
        return;
      }
      const validDate = isBookDate(v.date);
      if (!validDate || v.date < this.store.book()!.settings!.opening_date) {
        this.form.controls.date.setErrors({
          field: validDate
            ? "Elige una fecha a partir de la apertura del libro."
            : "Elige una fecha entre 1900 y 9999.",
        });
        this.form.controls.date.markAsTouched();
        return;
      }
      if (this.grouped() && this.split()) {
        const failures: Record<string, string> = {};
        for (const id of this.boxes()) {
          try {
            parseMoney(this.amounts()[id] ?? "");
          } catch (error) {
            failures[id] = errorText(error);
          }
        }
        if (Object.keys(failures).length) {
          this.allocationErrors.set(failures);
          return;
        }
      }
      let cents: string;
      try {
        cents =
          this.grouped() && this.split() ? this.sum() : parseMoney(v.amount);
      } catch (e) {
        this.form.controls.amount.setErrors({ invalid: errorText(e) });
        this.form.controls.amount.markAsTouched();
        return;
      }
      if (BigInt(cents) > MAX_AMOUNT_CENTS) {
        this.allocationTotalError.set(
          "La suma del reparto supera 90.000.000.000 €.",
        );
        return;
      }
      if (this.data.allocationOnly && this.data.initial?.cents !== cents) {
        this.allocationTotalError.set(
          "El reparto debe coincidir con el importe total del movimiento.",
        );
        return;
      }
      const concept = v.concept.trim() || this.suggested();
      if (!concept) {
        this.form.controls.concept.setErrors({ missingConcept: true });
        this.form.controls.concept.markAsTouched();
        return;
      }
      const allocations = this.collection()
        ? this.grouped()
          ? this.split()
            ? this.boxes().map((id) => ({
                box_id: id,
                cents: parseMoney(this.amounts()[id] ?? ""),
              }))
            : []
          : this.boxes().map((id) => ({ box_id: id, cents }))
        : [];
      const old = this.data.initial;
      const entry: EntryDraft = {
        id: old?.id ?? "",
        date: v.date,
        kind: v.kind,
        concept,
        cents,
        category: v.category,
        notes: v.notes,
        boxes: this.collection() ? this.boxes() : [],
        allocations,
        allocated: this.collection() && (!this.grouped() || this.split()),
        version: old?.version ?? 0,
      };
      this.busy.set(true);
      if (this.data.allocationOnly && old) {
        await this.store.mutate({
          type: "complete_allocation",
          id: old.id,
          version: old.version,
          allocations,
        });
        if (this.destroy.destroyed || this.ref.getState() !== MatDialogState.OPEN) return;
        this.snack.open("Desglose guardado.", "", { duration: 3000 });
        this.ref.close(again ? "next" : undefined);
        return;
      }
      const [where, id] = v.position.split(":");
      const payload = {
        entry,
        before_id: where === "before" ? id : null,
        after_id: where === "after" ? id : null,
      };
      const attachments = this.attachmentPaths();
      const key = JSON.stringify({ ...payload, attachments });
      if (attachments.length && this.attachmentOperation?.key !== key)
        this.attachmentOperation = { key, id: crypto.randomUUID() };
      const book = await this.store.mutate(attachments.length
        ? { type: "save_entry_with_attachments", ...payload, attachments, operation: this.attachmentOperation!.id }
        : { type: "save_entry", ...payload });
      if (this.destroy.destroyed || this.ref.getState() !== MatDialogState.OPEN) return;
      const savedId = book.saved_id ?? old?.id;
      const saved = this.store.book()?.entries.find((e) => e.id === savedId);
      const postedBalance = saved?.balance_cents ?? book.saved_balance_cents;
      if (saved) this.store.highlight(saved.id);
      const visible = !!saved;
      const note = this.snack.open(
        (visible
          ? "Movimiento guardado."
          : "Guardado fuera de la consulta actual.") +
          (isNegative(postedBalance)
            ? ` Saldo tras esta operación el ${dateLabel(v.date)}: ${money(postedBalance)}.`
            : ""),
        visible ? "" : "Ver movimiento",
        { duration: visible ? 4000 : 10000 },
      );
      if (!visible)
        note.onAction().subscribe(() => {
          if (savedId) this.data.reveal?.(v.date, savedId);
        });
      this.dirty = false;
      this.form.markAsPristine();
      if (again) {
        this.data.restoreReading?.();
        this.formDirective().resetForm(
          {
            date: v.date,
            kind: v.kind,
            amount: "",
            concept: "",
            category: "",
            notes: "",
            position: "",
          },
          { emitEvent: false },
        );
        this.amounts.set({});
        this.attachmentPaths.set([]);
        this.attachmentOperation = undefined;
        this.appliedTemplate.set("");
        this.inactiveBoxesAmount.set(null);
        void this.loadPositions();
        afterNextRender(() => this.focusEntry(true), { injector: this.injector });
        this.baseline = this.snapshot();
      } else this.ref.close();
    } catch (e) {
      if (this.destroy.destroyed) return;
      if (e instanceof SavedRefreshError) this.committed.set(true);
      if (this.data.allocationOnly && errorCode(e) === "CONFLICT")
        this.allocationConflict.set(true);
      this.error.set(errorText(e));
      afterNextRender(() => {
        if (this.dialogs.openDialogs.at(-1) !== this.ref) return;
        this.host.nativeElement
          .querySelector<HTMLElement>(
            this.committed() || this.allocationConflict()
              ? "[data-refresh-action]"
              : "[data-save-error]",
          )
          ?.focus();
      }, { injector: this.injector });
    } finally {
      this.busy.set(false);
      if (
        !this.destroy.destroyed && !this.error() &&
        (this.boxError() || this.form.invalid ||
          Object.keys(this.allocationErrors()).length || this.allocationTotalError())
      ) {
        requestAnimationFrame(() => {
          if (this.dialogs.openDialogs.at(-1) !== this.ref) return;
          const panel = this.host.nativeElement;
          // Material omits aria-invalid on an empty required input.
          const invalid = panel.querySelector<HTMLElement>(
            '.entry-form :is([aria-invalid="true"], [data-concept].ng-invalid.ng-touched)',
          );
          const boxes = panel.querySelector<HTMLElement>(
            ".entry-form .box-choices input",
          );
          const allocation = panel.querySelector<HTMLElement>(
            ".entry-form .allocation-fields input",
          );
          (
            invalid ??
            (this.boxError() ? boxes : null) ??
            (this.allocationTotalError() ? allocation : null)
          )?.focus();
        });
      }
    }
  }
}
