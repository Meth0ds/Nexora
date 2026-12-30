import { previewOnly } from "./api";
import { normalizeSearch } from "./search-text";
import { MatAutocompleteModule } from "@angular/material/autocomplete";
import { DeferredLoad } from "./deferred-load";
import { DateRangeComponent } from "./date-range.component";
import { dateRangeForm, dateRangeValue } from "./date-range-form";
import { MonthFieldComponent } from "./month-field.component";
import { calendarDate } from "./calendar";
import { MoneyInputDirective } from "./money-input.directive";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatInputModule } from "@angular/material/input";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatCheckboxModule } from "@angular/material/checkbox";
import {
  ChangeDetectionStrategy,
  afterRenderEffect,
  computed,
  Component,
  ElementRef,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { ReactiveFormsModule, FormControl, FormGroup } from "@angular/forms";
import { BreakpointObserver } from "@angular/cdk/layout";
import { MatButtonModule, MatButton } from "@angular/material/button";
import { MatSelectModule, MatSelect } from "@angular/material/select";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { debounceTime, map } from "rxjs";
import { BookService, errorText } from "./book.service";
import { Icon } from "./ui";
import { kindFilterLabels } from "./domain";
import {
  dateLabel,
  inputMoney,
  isBookDate,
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
import type { Query } from "./types";
@Component({
  selector: "nx-query-controls",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DeferredLoad,
    MoneyInputDirective,
    DateRangeComponent,
    MonthFieldComponent,
    MatButtonModule,
    MatAutocompleteModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatTooltipModule,
    MatSelectModule,
    ReactiveFormsModule,
    Icon,
  ],
  styleUrl: "./query-controls.component.scss",
  template: ` @if (!dayMode()) {
      <div class="period-summary" [attr.inert]="blocked() ? '' : null">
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
                @if (period() === "range") {
                  <mat-option value="range" disabled
                    >Rango de fechas</mat-option
                  >
                }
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
          <div class="effective-period" [class.told]="wholeMonth()">
            <span id="applied-period">
              {{
                store.query().from
                  ? dateLabel(store.query().from)
                  : "Inicio del libro"
              }}
              —
              {{
                store.query().to
                  ? dateLabel(store.query().to)
                  : "Último movimiento"
              }}
            </span>
            @if (store.loading()) {
              <span role="status">Actualizando consulta…</span>
            }
          </div>
        </div>
        <ng-content select="nx-financial-summary" />
      </div>
    }
    @if (!dayMode() && monthOpen() && !rangeOpen()) {
      <div class="period-details" [attr.inert]="blocked() ? '' : null">
        <nx-deferred-load #monthLoad feature="month" />
        @defer (when monthLoad.ready()) {
          <nx-month-field
            #monthEditor
            [month]="month()"
            (monthChange)="specific($event)"
          />
        }
      </div>
    }
    <div class="query-toolbar">
      <ng-content select="[ledger-toolbar]" />
      <form
        class="search-form"
        [attr.inert]="blocked() ? '' : null"
        (submit)="$event.preventDefault(); applyFilters()"
      >
        <mat-form-field subscriptSizing="dynamic" appearance="outline"
          ><mat-label>Buscar</mat-label
          ><nx-icon matPrefix name="search" /><input
            matInput
            #searchBox
            aria-label="Buscar movimientos"
            (keydown.escape)="clearSearch($event)"
            [formControl]="form.controls.text"
            placeholder="Concepto u observaciones"
          />
          @if (
            !store.error() &&
            form.controls.text.value.trim() !== store.query().text.trim()
          ) {
            <mat-hint role="status">{{
              store.loading() ? "Buscando…" : "Búsqueda pendiente"
            }}</mat-hint>
          }
          @if (form.controls.text.value) {
            <button
              mat-icon-button
              matSuffix
              type="button"
              (click)="clearSearch()"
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
        class="filter-toggle"
        matTooltip="Filtros"
        mat-button
        aria-label="Filtros"
        [attr.inert]="blocked() ? '' : null"
        (click)="toggleFilters()"
        [attr.aria-expanded]="expanded()"
        [attr.aria-controls]="expanded() ? 'book-filters' : null"
        [attr.aria-describedby]="
          store.filtered() ? 'applied-filter-count' : null
        "
      >
        <nx-icon name="filter" /><span class="filter-label"> Filtros</span>
        @if (store.filtered()) {
          @for (count of [filterCount()]; track count) {
            <span class="filter-count" aria-hidden="true">{{ count }}</span>
          }
          <span class="sr-only" id="applied-filter-count">
            {{ filterCount() }}
            {{ filterCount() === 1 ? "filtro aplicado" : "filtros aplicados" }}
          </span>
        }</button
      ><ng-content />
    </div>
    @if (expanded()) {
      <section
        class="filters-panel"
        id="book-filters"
        [attr.inert]="blocked() ? '' : null"
        aria-label="Filtros de movimientos"
        (keydown.escape)="dismissFilters($event)"
      >
        <div class="filter-scope">
          @if (!dayMode()) {
            <div class="filter-date-range">
              <div>
                <span class="filter-group-label">Fechas</span>
                <div class="filter-date-actions">
                  <button
                    #rangeButton
                    mat-button
                    type="button"
                    aria-describedby="applied-period"
                    [attr.aria-expanded]="rangeOpen()"
                    [attr.aria-controls]="
                      rangeOpen() ? 'book-date-range' : null
                    "
                    (click)="toggleRange()"
                  >
                    <nx-icon name="calendar" /> Rango de fechas
                  </button>
                  <button
                    #todayButton
                    mat-button
                    disabledInteractive
                    type="button"
                    aria-describedby="applied-period"
                    [disabled]="blocked() || todaySelected(localDay())"
                    (click)="goToday(todayButton)"
                  >
                    Hoy
                  </button>
                </div>
              </div>
              @if (rangeOpen()) {
                <div id="book-date-range" (keydown.escape)="closeRange($event)">
                  <nx-deferred-load #rangeLoad feature="range" />
                  @defer (when rangeLoad.ready()) {
                    <nx-date-range
                      #rangeEditor
                      [form]="rangeForm"
                      label="Rango de fechas"
                      hint="Completa ambas fechas para aplicar el rango."
                      (calendarClosed)="range()"
                    />
                  }
                </div>
              }
            </div>
          }
          @if (store.book()!.boxes.length) {
            <div
              class="filter-boxes"
              role="group"
              aria-labelledby="box-filter-label"
            >
              <span id="box-filter-label">Procedencia</span>
              @for (b of store.book()!.boxes; track b.id) {
                <mat-checkbox
                  [checked]="store.requestedQuery().boxes.includes(b.id)"
                  (change)="box(b.id)"
                  >{{ b.name }}</mat-checkbox
                >
              }
            </div>
          }
        </div>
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
              autocomplete="off"
              [matAutocomplete]="categoryOptions"
            />
            <mat-autocomplete #categoryOptions="matAutocomplete">
              @for (
                category of suggestions(form.controls.category.value);
                track category
              ) {
                <mat-option [value]="category">{{ category }}</mat-option>
              }
            </mat-autocomplete>
          </mat-form-field>
          @if (
            store.book()?.category_settings?.items?.length ||
            form.controls.category_group.value
          ) {
            <mat-form-field
              class="category-group"
              appearance="outline"
              subscriptSizing="dynamic"
            >
              <mat-label>Filtro de categoría</mat-label>
              <mat-select formControlName="category_group">
                <mat-option [value]="false">Categoría exacta</mat-option>
                <mat-option [value]="true">Grupo completo</mat-option>
              </mat-select>
            </mat-form-field>
          }
          <mat-form-field subscriptSizing="dynamic" appearance="outline"
            ><mat-label>Importe mínimo</mat-label
            ><input
              matInput
              inputmode="decimal"
              nxMoneyInput
              #minimum
              formControlName="min"
            />
            @if (form.controls.min.errors) {
              <mat-error>{{ form.controls.min.getError("amount") }}</mat-error>
            }</mat-form-field
          ><mat-form-field subscriptSizing="dynamic" appearance="outline"
            ><mat-label>Importe máximo</mat-label
            ><input
              matInput
              inputmode="decimal"
              nxMoneyInput
              #maximum
              formControlName="max"
            />
            @if (form.controls.max.errors) {
              <mat-error>{{ form.controls.max.getError("amount") }}</mat-error>
            }
          </mat-form-field>
        </form>
        <div class="filter-footer">
          <mat-checkbox
            [checked]="store.requestedQuery().include_voided"
            (change)="store.load({ include_voided: $event.checked })"
            >Mostrar anulados</mat-checkbox
          >
          @if (!previewOnly) {
            <button
              type="button"
              mat-button
              [disabled]="blocked()"
              (click)="recoverVoided.emit()"
            >
              <nx-icon name="restore" /> Recuperar anulados
            </button>
          }
          @if (form.invalid) {
            <button type="button" mat-button (click)="restoreAmounts()">
              Restaurar importes
            </button>
          } @else {
            <span class="automatic-hint"
              >Los filtros se aplican automáticamente.</span
            >
          }
          <button mat-button type="button" (click)="toggleFilters()">
            Ocultar filtros <nx-icon name="chevron" />
          </button>
        </div>
      </section>
    }`,
})
export class QueryControlsComponent {
  store = inject(BookService);
  readonly previewOnly = previewOnly;
  readonly recoverVoided = output<void>();
  readonly localDay = input.required<string>();
  readonly dayMode = input(false);
  readonly blocked = input(false);
  private readonly periodSelect = viewChild<MatSelect>("periodSelect");
  private readonly searchBox =
    viewChild.required<ElementRef<HTMLInputElement>>("searchBox");
  private readonly minimum = viewChild<ElementRef<HTMLInputElement>>("minimum");
  private readonly maximum = viewChild<ElementRef<HTMLInputElement>>("maximum");
  private filterRevision = 0;
  private readonly filterButton = viewChild.required("filterButton", {
    read: MatButton,
  });
  dateLabel = dateLabel;
  private readonly rangeButton = viewChild<MatButton>("rangeButton");
  private readonly rangeEditor = viewChild<DateRangeComponent>("rangeEditor");
  private readonly monthEditor = viewChild<MonthFieldComponent>("monthEditor");
  private readonly openMonthRequested = signal(false);
  private readonly editMonth = signal(false);
  readonly period = computed(() =>
    inferPeriod(this.store.query(), this.localDay()),
  );
  /** The field already names the month, so its first and last day add nothing. */
  readonly wholeMonth = computed(() => {
    const { from, to } = this.store.query();
    if (!from?.endsWith("-01") || !to) return false;
    const next = new Date(to + "T12:00:00");
    next.setDate(next.getDate() + 1);
    return from.slice(0, 7) === to.slice(0, 7) && next.getDate() === 1;
  });
  readonly monthOpen = computed(
    () => this.editMonth() || this.period() === "specific",
  );
  readonly rangeOpen = signal(false);
  private periodEditRevision = 0;
  readonly month = signal(today().slice(0, 7));
  readonly expanded = signal(false);
  readonly rangeForm = dateRangeForm();
  labels = kindFilterLabels;
  kindKeys = Object.keys(kindFilterLabels);
  presets = [
    ["today", "Hoy"],
    ["yesterday", "Ayer"],
    ["week", "Esta semana"],
    ["month", "Este mes"],
    ["previous", "Mes anterior"],
    ["specific", "Mes concreto"],
    ["all", "Todo el historial"],
  ];
  form = new FormGroup({
    text: new FormControl("", { nonNullable: true }),
    kind: new FormControl("", { nonNullable: true }),
    category_group: new FormControl(false, { nonNullable: true }),
    category: new FormControl("", { nonNullable: true }),
    min: new FormControl("", { nonNullable: true }),
    max: new FormControl("", { nonNullable: true }),
  });
  private readonly smallWindow = toSignal(
    inject(BreakpointObserver).observe("(max-width: 850px)"),
  );
  periodLabel() {
    const q = this.store.query();
    const applied = this.period();
    if (["month", "previous", "specific"].includes(applied) && q.from)
      return dateLabel(q.from, {
        month: this.smallWindow()?.matches ? "short" : "long",
        year: "numeric",
      });
    if (applied === "range") return "Rango de fechas";
    return this.presets.find((p) => p[0] === applied)?.[1] ?? "Periodo";
  }
  private readonly categoryNames = computed(() => {
    const book = this.store.book();
    const names = new Set([
      ...(book?.category_settings?.items ?? []).flatMap((item) => [
        item.name,
        ...item.aliases,
      ]),
      ...(book?.categories ?? []),
    ]);
    return [...names].map((name) => ({ name, search: normalizeSearch(name) }));
  });
  suggestions(value: string) {
    const search = normalizeSearch(value);
    return this.categoryNames()
      .filter((item) => item.search.includes(search))
      .map((item) => item.name);
  }
  filterCount() {
    const q = this.store.query();
    return (
      q.boxes.length +
      [
        q.text,
        q.kind,
        q.category,
        q.without_category,
        q.attributed_box,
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
    // The first render can precede the download of a calendar control.
    afterRenderEffect(() => {
      const range = this.rangeEditor();
      if (range) untracked(() => range.focusStart());
    });
    afterRenderEffect(() => {
      if (!this.openMonthRequested()) return;
      const month = this.monthEditor();
      if (month) {
        this.openMonthRequested.set(false);
        untracked(() => month.open());
      }
    });
    effect(() => {
      const q = this.store.query();
      if (q !== this.store.requestedQuery()) return;
      untracked(() => {
        if (!this.editMonth()) this.month.set((q.from || today()).slice(0, 7));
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
      this.filterRevision++;
      untracked(() => {
        const q = this.store.requestedQuery();
        this.syncFields(q);
        this.form.markAsPristine();
        if (p === periodNavigation) return;
        periodNavigation = p;
        this.closeRange();
        this.editMonth.set(false);
        this.month.set((q.from || today()).slice(0, 7));
      });
    });
    this.form.valueChanges
      .pipe(
        map(() => this.filterRevision),
        debounceTime(300),
        takeUntilDestroyed(),
      )
      .subscribe((revision) => {
        if (revision === this.filterRevision) this.applyFilters();
      });
    this.rangeForm.valueChanges
      .pipe(
        map(() => this.periodEditRevision),
        debounceTime(300),
        takeUntilDestroyed(),
      )
      .subscribe((revision) => {
        if (revision === this.periodEditRevision) this.range();
      });
  }
  clearSearch(event?: Event) {
    if (
      this.blocked() ||
      !this.form.controls.text.value ||
      event?.defaultPrevented ||
      (event instanceof KeyboardEvent && (event.isComposing || event.repeat))
    )
      return;
    event?.preventDefault();
    this.form.controls.text.setValue("", { emitEvent: false });
    this.form.markAsDirty();
    this.searchBox().nativeElement.focus();
    this.applyFilters();
  }

  restoreAmounts() {
    const query = this.store.query();
    this.form.patchValue(
      {
        min: query.min_cents ? inputMoney(query.min_cents) : "",
        max: query.max_cents ? inputMoney(query.max_cents) : "",
      },
      { emitEvent: false },
    );
    this.minimum()?.nativeElement.focus();
    this.applyFilters();
  }

  dismissFilters(event: Event) {
    if (
      event.defaultPrevented ||
      (event instanceof KeyboardEvent && (event.isComposing || event.repeat))
    )
      return;
    event.preventDefault();
    this.toggleFilters();
  }

  toggleFilters() {
    if (this.blocked()) return;
    if (!this.expanded()) {
      this.expanded.set(true);
      return;
    }
    // Never hide an invalid amount that would block later searches.
    if (this.form.dirty) this.applyFilters();
    if (this.form.invalid) {
      const field = this.form.controls.min.invalid
        ? this.minimum()
        : this.maximum();
      field?.nativeElement.focus();
      return;
    }
    if (this.rangeOpen()) {
      this.range();
      this.closeRange();
    }
    this.focusFilters();
    this.expanded.set(false);
  }

  toggleRange() {
    if (this.rangeOpen()) {
      this.range();
      this.closeRange();
      return;
    }
    const { from, to } = this.store.query();
    this.rangeForm.reset(
      { from: calendarDate(from), to: calendarDate(to) },
      { emitEvent: false },
    );
    this.rangeOpen.set(true);
  }

  closeRange(event?: Event) {
    if (event?.defaultPrevented) return;
    this.openMonthRequested.set(false);
    this.periodEditRevision++;
    this.rangeOpen.set(false);
    if (event) {
      event.preventDefault();
      this.rangeButton()?.focus();
    }
  }

  todaySelected(day: string) {
    const requested = this.store.requestedQuery();
    if (requested.from !== day || requested.to !== day) return false;
    const applied = this.store.query();
    return (
      this.store.loading() ||
      (!this.store.error() && applied.from === day && applied.to === day)
    );
  }

  goToday(trigger: MatButton) {
    const day = today();
    if (this.blocked() || this.dayMode() || this.todaySelected(day)) return;
    trigger.focus();
    void this.choosePeriod("today", undefined, day);
  }

  async choosePeriod(p: PeriodPreset, select?: MatSelect, day = today()) {
    this.closeRange();
    select?.writeValue(this.period());
    this.editMonth.set(p === "specific");
    if (p === "specific") {
      this.month.set((this.store.query().from || today()).slice(0, 7));
      this.openMonthRequested.set(true);
      return;
    }
    await this.store.load(presetRange(p, day));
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
    this.closeRange();
    this.editMonth.set(false);
    this.month.set(month);
    await this.store.load(monthRange(month));
  }
  async specific(month: string) {
    if (!isBookDate(month + "-01")) return;
    this.month.set(month);
    const range = monthRange(month);
    const { from, to } = this.store.requestedQuery();
    if (range.from === from && range.to === to && !this.store.error()) return;
    await this.store.load(range);
  }
  syncFields(q: Query) {
    this.form.setValue(
      {
        text: q.text,
        kind: q.kind,
        category: q.category,
        category_group: !!q.category_group,
        min: q.min_cents ? inputMoney(q.min_cents) : "",
        max: q.max_cents ? inputMoney(q.max_cents) : "",
      },
      { emitEvent: false },
    );
  }
  range() {
    if (
      this.dayMode() ||
      this.blocked() ||
      !this.rangeOpen() ||
      this.rangeForm.invalid
    )
      return;
    const { from, to } = dateRangeValue(this.rangeForm);
    if (!isBookDate(from) || !isBookDate(to) || from > to) return;
    const requested = this.store.requestedQuery();
    if (from === requested.from && to === requested.to) return;
    void this.store.load({ from, to });
  }
  applyFilters() {
    if (this.blocked()) return;
    this.filterRevision++;
    const filters = this.readFilterDraft();
    if (!filters) return;
    this.form.markAsPristine();
    const requested = this.store.requestedQuery();
    const keys = Object.keys(filters) as (keyof typeof filters)[];
    if (
      !this.store.error() &&
      keys.every((key) => filters[key] === requested[key])
    )
      return;
    void this.store.load(filters);
  }
  filtersForDayChange() {
    return this.form.dirty ? this.readFilterDraft() : null;
  }
  private readFilterDraft(): Pick<
    Query,
    | "text"
    | "kind"
    | "category"
    | "category_group"
    | "without_category"
    | "min_cents"
    | "max_cents"
  > | null {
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
    return valid
      ? {
          text: v.text,
          kind: v.kind,
          category: v.category,
          category_group: !!v.category && v.category_group,
          without_category:
            !v.category &&
            this.store.requestedQuery().without_category === true,
          min_cents: min,
          max_cents: max,
        }
      : null;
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
