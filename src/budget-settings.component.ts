import { MatButtonToggleModule } from "@angular/material/button-toggle";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  output,
  untracked,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatCardModule } from "@angular/material/card";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MonthFieldComponent } from "./month-field.component";
import { Icon } from "./ui";
import { shiftMonth } from "./query-state";
import { MatInputModule } from "@angular/material/input";
import { api, call, previewOnly } from "./api";
import { BookService, errorText } from "./book.service";
import { LicensingService } from "./licensing.service";
import {
  budgetRows,
  budgetTotals,
  keepBudgetEdits,
  type BudgetRow,
  type MonthlyBudget,
} from "./budget-model";
import { categoryName } from "./category-model";
import { inputMoney, isBookDate, money, today } from "./money";
import { MoneyInputDirective } from "./money-input.directive";

@Component({
  selector: "nx-budget-settings",
  standalone: true,
  imports: [
    MatButtonToggleModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatCardModule,
    MatProgressBarModule,
    MatTooltipModule,
    MonthFieldComponent,
    Icon,
    MoneyInputDirective,
  ],
  templateUrl: "./budget-settings.component.html",
  styleUrl: "./budget-settings.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BudgetSettingsComponent {
  readonly createCategory = output<void>();
  readonly excessOnly = signal(false);
  readonly filteredRows = computed(() =>
    this.excessOnly()
      ? this.rows().filter(
          (row) =>
            row.input !== row.saved ||
            (row.remaining !== null && row.remaining < 0n),
        )
      : this.rows(),
  );
  private readonly store = inject(BookService);
  private readonly license = inject(LicensingService);
  private readonly destroy = inject(DestroyRef);
  private readonly draft = signal<BudgetRow[]>([]);
  private revision = 0;
  readonly month = signal(today().slice(0, 7));
  readonly busy = signal(false);
  readonly loaded = signal(false);
  readonly message = signal("");
  readonly error = signal("");
  readonly readOnly = computed(
    () =>
      previewOnly || this.license.readOnly() || this.store.refreshRequired(),
  );
  readonly corrected = signal(true);
  readonly rows = computed(() =>
    this.draft().map((row) => {
      const current = this.corrected() ? row : { ...row, spent: row.original };
      return { ...current, ...budgetTotals(current) };
    }),
  );
  readonly hasChanges = computed(() =>
    this.draft().some((row) => row.input !== row.saved),
  );
  readonly invalid = computed(() => this.rows().some((row) => row.invalid));
  readonly monthLocked = computed(() => this.busy() || this.hasChanges());
  readonly previous = computed(() => shiftMonth(this.month(), -1));
  readonly next = computed(() => shiftMonth(this.month(), 1));
  readonly summary = computed(() => {
    const rows = this.rows();
    return {
      spent: rows.reduce((total, row) => total + row.spent, 0n),
      limited: rows.filter((row) => row.limit !== null).length,
      over: rows.filter((row) => row.remaining !== null && row.remaining < 0n)
        .length,
    };
  });
  readonly money = money;

  // The panel stays mounted while categories are edited in another section.
  private readonly categories = computed(
    () => this.store.book()?.category_settings?.revision,
  );
  private loadedCategories?: number;

  constructor() {
    void this.load(this.month());
    effect(() => {
      if (this.categories() === this.loadedCategories || this.busy()) return;
      untracked(() => void this.read());
    });
  }

  async load(month: string) {
    if (this.busy() || this.hasChanges()) return;
    this.error.set("");
    this.message.set("");
    this.month.set(month);
    this.loaded.set(false);
    this.draft.set([]);
    if (!isBookDate(month + "-01")) {
      this.error.set("Elige un mes entre enero de 1900 y diciembre de 9999.");
      return;
    }
    await this.read();
  }

  private async read() {
    this.busy.set(true);
    this.error.set("");
    this.message.set("");
    this.loadedCategories = this.categories();
    try {
      const result = await call<MonthlyBudget>("monthly_budget", {
        month: this.month(),
      });
      if (this.destroy.destroyed) return;
      const book = this.store.book();
      const catalog = book?.category_settings;
      const names = (book?.categories ?? []).map((name) =>
        categoryName(name, catalog),
      );
      const archived = new Set(
        catalog?.items.filter((item) => item.archived).map((item) => item.name),
      );
      const available = [
        ...names,
        ...(catalog?.items.map((item) => item.name) ?? []),
      ].filter((name) => !archived.has(name));
      const { rows, dropped } = keepBudgetEdits(
        budgetRows(result, available),
        this.draft(),
        (name) => categoryName(name, catalog),
      );
      this.draft.set(rows);
      if (dropped)
        this.message.set(
          "Las categorías han cambiado. Revisa los límites que no habías guardado.",
        );
      this.revision = result.revision;
      this.loaded.set(true);
    } catch (error) {
      this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
    }
  }

  edit(category: string, input: string) {
    if (this.busy() || this.readOnly()) return;
    this.message.set("");
    this.error.set("");
    this.draft.update((rows) =>
      rows.map((row) => (row.category === category ? { ...row, input } : row)),
    );
  }

  discard() {
    if (this.busy()) return;
    this.draft.update((rows) =>
      rows.map((row) => ({ ...row, input: row.saved })),
    );
    this.error.set("");
    this.message.set("");
  }

  async save() {
    if (!this.hasChanges() || this.busy() || this.readOnly() || this.invalid())
      return;
    const items = this.rows().flatMap(({ category, limit }) =>
      limit === null ? [] : [{ category, cents: limit.toString() }],
    );
    this.busy.set(true);
    this.error.set("");
    try {
      const revision = await api.mutate({
        type: "save_monthly_budget",
        month: this.month(),
        revision: this.revision,
        operation: crypto.randomUUID(),
        items,
      });
      if (this.destroy.destroyed) return;
      this.revision = Number(revision);
      this.draft.set(
        this.draft().map((row) => {
          const { limit } = budgetTotals(row);
          const saved = limit === null ? "" : inputMoney(limit.toString());
          return { ...row, input: saved, saved };
        }),
      );
      this.message.set("Presupuesto mensual guardado.");
    } catch (error) {
      this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
    }
  }
}
