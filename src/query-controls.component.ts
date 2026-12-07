import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { FormControl, FormGroup } from "@angular/forms";
import { BreakpointObserver } from "@angular/cdk/layout";
import { MatButton } from "@angular/material/button";
import { MatSelect } from "@angular/material/select";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { debounceTime, map, merge } from "rxjs";
import { BookService, errorText } from "./book.service";
import { UI, Icon } from "./ui";
import { kindLabels } from "./domain";
import {
  dateLabel,
  inputMoney,
  isBookDate,
  MAX_BOOK_DATE,
  MIN_BOOK_DATE,
  monthRange,
  parseMoney,
  today,
} from "./money";
import {
  inferPeriod,
  PeriodPreset,
  presetRange,
  shiftMonth,
} from "./query-state";
import type { Kind, Query } from "./types";
@Component({
  selector: "nx-query-controls",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [...UI, Icon],
  styleUrl: "./query-controls.component.scss",
  template: ` @if (!dayMode()) {
    <div class="period-summary">
      <div class="period-control">
        <div class="month-navigation">
          <button
            mat-icon-button
            aria-label="Mes anterior"
            matTooltip="Mes anterior"
            [disabled]="!canStepMonth(-1)"
            (click)="step(-1)"
          >
            <nx-icon name="chevron" class="back-chevron" /></button
          ><mat-form-field
            subscriptSizing="dynamic"
            appearance="outline"
            class="period-field"
            ><mat-label>Periodo</mat-label
            ><mat-select
              #periodSelect
              aria-describedby="applied-period"
              [value]="period()"
              (selectionChange)="choosePeriod($event.value, $event.source)"
            >
              <mat-select-trigger>{{ periodLabel() }}</mat-select-trigger>
              @for (p of presets; track p[0]) {
                <mat-option [value]="p[0]">{{ p[1] }}</mat-option>
              }
            </mat-select></mat-form-field
          ><button
            mat-icon-button
            aria-label="Mes siguiente"
            matTooltip="Mes siguiente"
            [disabled]="!canStepMonth(1)"
            (click)="step(1)"
          >
            <nx-icon name="chevron" />
          </button>
        </div>
        <div class="effective-period">
          <span id="applied-period">
            {{ store.query().from ? dateLabel(store.query().from) : "Inicio del libro" }}
            —
            {{ store.query().to ? dateLabel(store.query().to) : "Último movimiento" }}
          </span>
          @if (store.loading()) {
            <span role="status">Actualizando consulta…</span>
          }
        </div>
      </div>
      <ng-content select="nx-financial-summary" />
    </div>
    }
    <div class="query-toolbar">
      <form
        class="search-form"
        (submit)="$event.preventDefault(); applyFilters()"
      >
        <mat-form-field subscriptSizing="dynamic" appearance="outline"
          ><mat-label>Buscar</mat-label
          ><nx-icon matPrefix name="search" /><input
            matInput
            aria-label="Buscar movimientos"
            [formControl]="form.controls.text"
            placeholder="Concepto u observaciones"
          />
          @if (form.controls.text.value) {
            <button
              mat-icon-button
              matSuffix
              type="button"
              (click)="form.controls.text.setValue('')"
              aria-label="Borrar búsqueda"
              matTooltip="Borrar búsqueda"
            >
              <nx-icon name="close" />
            </button>
          }
        </mat-form-field>
      </form>
      <button
        #filterButton
        mat-stroked-button
        aria-label="Filtros"
        (click)="expanded.set(!expanded())"
        [attr.aria-expanded]="expanded()"
        [attr.aria-controls]="expanded() ? 'book-filters' : null"
        [attr.aria-describedby]="store.filtered() ? 'applied-filter-count' : null"
      >
        <nx-icon name="filter" /> Filtros
        @if (store.filtered()) {
          <span class="filter-count" aria-hidden="true">{{ filterCount() }}</span>
          <span class="sr-only" id="applied-filter-count">
            {{ filterCount() }} {{ filterCount() === 1 ? "filtro aplicado" : "filtros aplicados" }}
          </span>
        }</button
      ><ng-content />
    </div>
    @if (!dayMode() && (period() === "specific" || period() === "range")) {
      <div class="period-details">
        <span class="sr-only"
          >Editando un periodo. El selector de periodo indica las fechas aplicadas.</span
        >
        @if (period() === "specific") {
          <mat-form-field subscriptSizing="dynamic" appearance="outline"
            ><mat-label>Mes</mat-label
            ><input
              matInput
              type="month"
              [min]="minMonth"
              [max]="maxMonth"
              [aria-describedby]="rangeError() ? 'period-field-error' : ''"
              [value]="month()"
              (input)="specific($any($event.target).value)"
          /></mat-form-field>
        } @else {
          <mat-form-field subscriptSizing="dynamic" appearance="outline"
            ><mat-label>Desde</mat-label
            ><input
              matInput
              type="date"
              [min]="minDate"
              [max]="maxDate"
              [aria-describedby]="rangeError() ? 'period-field-error' : ''"
              [formControl]="from" /></mat-form-field
          ><mat-form-field subscriptSizing="dynamic" appearance="outline"
            ><mat-label>Hasta</mat-label
            ><input
              matInput
              type="date"
              [min]="minDate"
              [max]="maxDate"
              [aria-describedby]="rangeError() ? 'period-field-error' : ''"
              [formControl]="to"
          /></mat-form-field>
        }
        @if (rangeError()) {
          <p class="field-error" role="status" id="period-field-error">
            {{ rangeError() }}
          </p>
        }
      </div>
    }
    @if (expanded()) {
      <div class="filters-panel" id="book-filters">
        <fieldset class="filter-boxes">
          <legend>Procedencia</legend>
          @for (b of store.book()!.boxes; track b.id) {
            <mat-checkbox
              [checked]="store.requestedQuery().boxes.includes(b.id)"
              (change)="box(b.id)"
              >{{ b.name }}</mat-checkbox
            >
          }
        </fieldset>
        <form
          class="filter-fields"
          [formGroup]="form"
          (submit)="$event.preventDefault(); applyFilters()"
        >
          <mat-form-field subscriptSizing="dynamic" appearance="outline"
            ><mat-label>Clase</mat-label
            ><mat-select formControlName="kind"
              ><mat-option value="">Todas</mat-option>
              @for (k of kindKeys; track k) {
                <mat-option [value]="k">{{ labels[k] }}</mat-option>
              }
            </mat-select></mat-form-field
          ><mat-form-field subscriptSizing="dynamic" appearance="outline"
            ><mat-label>Categoría</mat-label
            ><input
              matInput
              formControlName="category"
              list="filter-categories" /></mat-form-field
          ><datalist id="filter-categories">
            @for (c of store.book()!.categories; track c) {
              <option [value]="c"></option>
            }</datalist
          ><mat-form-field subscriptSizing="dynamic" appearance="outline"
            ><mat-label>Importe mínimo</mat-label
            ><input matInput inputmode="decimal" formControlName="min" />
            @if (form.controls.min.errors) {
              <mat-error>{{ form.controls.min.getError("amount") }}</mat-error>
            }</mat-form-field
          ><mat-form-field subscriptSizing="dynamic" appearance="outline"
            ><mat-label>Importe máximo</mat-label
            ><input matInput inputmode="decimal" formControlName="max" />
            @if (form.controls.max.errors) {
              <mat-error>{{ form.controls.max.getError("amount") }}</mat-error>
            }
          </mat-form-field>
        </form>
        <mat-checkbox
          [checked]="store.requestedQuery().include_voided"
          (change)="store.load({ include_voided: $event.checked })"
          >Mostrar anulados</mat-checkbox
        ><span class="automatic-hint"
          >Los filtros se aplican automáticamente.</span
        >
      </div>
    }`,
})
export class QueryControlsComponent {
  store = inject(BookService);
  readonly dayMode = input(false);
  readonly blocked = input(false);
  private readonly periodSelect = viewChild<MatSelect>("periodSelect");
  private readonly filterButton = viewChild.required("filterButton", { read: MatButton });
  dateLabel = dateLabel;
  readonly minDate = MIN_BOOK_DATE;
  readonly maxDate = MAX_BOOK_DATE;
  readonly minMonth = MIN_BOOK_DATE.slice(0, 7);
  readonly maxMonth = MAX_BOOK_DATE.slice(0, 7);
  period = signal<PeriodPreset>("month");
  private editingPeriod = false;
  private periodEditRevision = 0;
  month = signal(today().slice(0, 7));
  expanded = signal(false);
  rangeError = signal("");
  from = new FormControl("", { nonNullable: true });
  to = new FormControl("", { nonNullable: true });
  labels = kindLabels;
  kindKeys = Object.keys(kindLabels) as Kind[];
  presets = [
    ["today", "Hoy"],
    ["yesterday", "Ayer"],
    ["week", "Esta semana"],
    ["month", "Este mes"],
    ["previous", "Mes anterior"],
    ["specific", "Mes concreto"],
    ["range", "Intervalo"],
    ["all", "Todo el historial"],
  ];
  form = new FormGroup({
    text: new FormControl("", { nonNullable: true }),
    kind: new FormControl("", { nonNullable: true }),
    category: new FormControl("", { nonNullable: true }),
    min: new FormControl("", { nonNullable: true }),
    max: new FormControl("", { nonNullable: true }),
  });
  private readonly smallWindow = toSignal(inject(BreakpointObserver).observe("(max-width: 599px)"));
  periodLabel() {
    const q = this.store.query();
    const applied = inferPeriod(q);
    if (["month", "previous", "specific"].includes(applied) && q.from)
      return new Intl.DateTimeFormat("es-ES", {
        month: this.smallWindow()?.matches ? "short" : "long",
        year: "numeric",
      }).format(new Date(q.from + "T12:00:00"));
    return this.presets.find((p) => p[0] === applied)?.[1] ?? "Periodo";
  }
  filterCount() {
    const q = this.store.query();
    return (
      q.boxes.length +
      [
        q.text,
        q.kind,
        q.category,
        q.min_cents,
        q.max_cents,
        q.include_voided,
      ].filter(Boolean).length
    );
  }
  openPeriodSelector() {
    const select = this.periodSelect();
    select?.focus();
    select?.open();
  }
  focusFilters() {
    this.filterButton().focus();
  }
  constructor() {
    effect(() => {
      const q = this.store.query();
      if (q !== this.store.requestedQuery()) return;
      untracked(() => {
        if (!this.editingPeriod && !this.from.dirty && !this.to.dirty) {
          this.period.set(inferPeriod(q));
          this.month.set((q.from || today()).slice(0, 7));
          this.from.setValue(q.from, { emitEvent: false });
          this.to.setValue(q.to, { emitEvent: false });
        }
        if (!this.form.dirty) this.syncFields(q);
      });
    });
    let navigation = this.store.navigation();
    let periodNavigation = this.store.periodNavigation();
    effect(() => {
      if (this.blocked()) return;
      const n = this.store.navigation();
      const p = this.store.periodNavigation();
      if (n === navigation) return;
      navigation = n;
      untracked(() => {
        const q = this.store.requestedQuery();
        this.syncFields(q);
        this.form.markAsPristine();
        if (p === periodNavigation) return;
        periodNavigation = p;
        this.periodEditRevision++;
        this.editingPeriod = false;
        this.rangeError.set("");
        this.period.set(inferPeriod(q));
        this.month.set((q.from || today()).slice(0, 7));
        this.from.setValue(q.from, { emitEvent: false });
        this.to.setValue(q.to, { emitEvent: false });
        this.from.markAsPristine();
        this.to.markAsPristine();
      });
    });
    this.form.valueChanges
      .pipe(debounceTime(300), takeUntilDestroyed())
      .subscribe(() => this.applyFilters());
    merge(this.from.valueChanges, this.to.valueChanges)
      .pipe(
        map(() => this.periodEditRevision),
        debounceTime(300),
        takeUntilDestroyed(),
      )
      .subscribe((revision) => {
        if (revision === this.periodEditRevision) this.range();
      });
  }
  async choosePeriod(p: PeriodPreset, select: MatSelect) {
    this.periodEditRevision++;
    this.rangeError.set("");
    this.editingPeriod = p === "specific" || p === "range";
    if (this.editingPeriod) {
      this.period.set(p);
      return;
    }
    const applied = inferPeriod(this.store.query());
    this.period.set(applied);
    select.writeValue(applied);
    this.from.markAsPristine();
    this.to.markAsPristine();
    await this.store.load(presetRange(p));
  }
  private shiftedMonth(delta: number) {
    return shiftMonth(
      (this.store.error() ? this.store.query() : this.store.requestedQuery())
        .from || today(),
      delta,
    );
  }
  canStepMonth(delta: number) {
    return isBookDate(this.shiftedMonth(delta) + "-01");
  }
  async step(delta: number) {
    const month = this.shiftedMonth(delta);
    if (!isBookDate(month + "-01")) return;
    this.periodEditRevision++;
    this.editingPeriod = false;
    this.period.set(inferPeriod(this.store.query()));
    this.from.markAsPristine();
    this.to.markAsPristine();
    this.rangeError.set("");
    this.month.set(month);
    await this.store.load(monthRange(month));
  }
  async specific(month: string) {
    this.from.markAsPristine();
    this.to.markAsPristine();
    this.month.set(month);
    if (!isBookDate(month + "-01")) {
      this.rangeError.set("Elige un mes entre 1900 y 9999.");
      return;
    }
    this.rangeError.set("");
    await this.store.load(monthRange(month));
  }
  syncFields(q: Query) {
    this.form.setValue(
      {
        text: q.text,
        kind: q.kind,
        category: q.category,
        min: q.min_cents ? inputMoney(q.min_cents) : "",
        max: q.max_cents ? inputMoney(q.max_cents) : "",
      },
      { emitEvent: false },
    );
  }
  range() {
    if (this.dayMode() || this.blocked() || this.period() !== "range") return;
    this.editingPeriod = true;
    const from = this.from.value,
      to = this.to.value;
    if (!from || !to) {
      this.rangeError.set("Completa las dos fechas para aplicar el intervalo.");
      return;
    }
    if (!isBookDate(from) || !isBookDate(to)) {
      this.rangeError.set("Elige fechas entre 1900 y 9999.");
      return;
    }
    if (from > to) {
      this.rangeError.set(
        "La fecha inicial debe ser anterior o igual a la final.",
      );
      return;
    }
    this.rangeError.set("");
    this.from.markAsPristine();
    this.to.markAsPristine();
    void this.store.load({ from, to });
  }
  applyFilters() {
    if (this.blocked()) return;
    const filters = this.readFilterDraft();
    if (!filters) return;
    this.form.markAsPristine();
    const requested = this.store.requestedQuery();
    const keys = Object.keys(filters) as (keyof typeof filters)[];
    if (!this.store.error() && keys.every((key) => filters[key] === requested[key]))
      return;
    void this.store.load(filters);
  }
  filtersForDayChange() {
    return this.form.dirty ? this.readFilterDraft() : null;
  }
  private readFilterDraft(): Pick<Query, "text" | "kind" | "category" | "min_cents" | "max_cents"> | null {
    const v = this.form.getRawValue();
    this.form.controls.min.setErrors(null, { emitEvent: false });
    this.form.controls.max.setErrors(null, { emitEvent: false });
    let min = "",
      max = "";
    let valid = true;
    for (const key of ["min", "max"] as const) {
      try {
        const cents = v[key] ? parseMoney(v[key], true) : "";
        if (key === "min") min = cents;
        else max = cents;
      } catch (e) {
        this.form.controls[key].setErrors(
          { amount: errorText(e) },
          { emitEvent: false },
        );
        this.form.controls[key].markAsTouched();
        valid = false;
      }
    }
    if (min && max && BigInt(min) > BigInt(max)) {
      this.form.controls.max.setErrors(
        {
          amount: "El máximo debe ser igual o mayor que el mínimo.",
        },
        { emitEvent: false },
      );
      this.form.controls.max.markAsTouched();
      valid = false;
    }
    return valid ? {
      text: v.text,
      kind: v.kind,
      category: v.category,
      min_cents: min,
      max_cents: max,
    } : null;
  }
  box(id: string) {
    const boxes = this.store.requestedQuery().boxes;
    void this.store.load({
      boxes: boxes.includes(id)
        ? boxes.filter((b) => b !== id)
        : [...boxes, id],
    });
  }
}
