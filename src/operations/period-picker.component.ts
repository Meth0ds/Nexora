import {
  ChangeDetectionStrategy,
  Component,
  computed,
  type OnChanges,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from "@angular/core";
import { BreakpointObserver } from "@angular/cdk/layout";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatSelectModule } from "@angular/material/select";
import { MatTooltipModule } from "@angular/material/tooltip";
import { debounceTime } from "rxjs";
import { calendarDate } from "../calendar";
import { DateRangeComponent } from "../date-range.component";
import { dateRangeForm, dateRangeValue } from "../date-range-form";
import { dateLabel, isBookDate, monthRange } from "../money";
import { MonthFieldComponent } from "../month-field.component";
import { Icon } from "../ui";
import type { Period } from "./model";
import {
  choosePeriod,
  describePeriod,
  periodChoices,
  stepPeriod,
  type PeriodChoice,
} from "./period-steps";

/** The period of a section, chosen as in the ledger and applied at once. */
@Component({
  selector: "nx-period-picker",
  imports: [
    DateRangeComponent,
    MonthFieldComponent,
    MatButtonModule,
    MatFormFieldModule,
    MatSelectModule,
    MatTooltipModule,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./period-picker.component.scss",
  template: `
    <div class="picker">
      <div class="steps">
        <button
          mat-icon-button
          [attr.aria-label]="stepName(-1)"
          [matTooltip]="stepName(-1)"
          [disabled]="!canStep(-1)"
          (click)="step(-1)"
        >
          <nx-icon name="chevron" class="back" />
        </button>
        <mat-form-field
          appearance="outline"
          subscriptSizing="dynamic"
          floatLabel="always"
        >
          <mat-label>Periodo</mat-label>
          <mat-select
            aria-describedby="section-period"
            [value]="shown()"
            [placeholder]="name().label"
            (selectionChange)="choose($event.value)"
          >
            <mat-select-trigger>{{ name().label }}</mat-select-trigger>
            @for (option of choices; track option[0]) {
              <mat-option [value]="option[0]">{{ option[1] }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        <button
          mat-icon-button
          [attr.aria-label]="stepName(1)"
          [matTooltip]="stepName(1)"
          [disabled]="!canStep(1)"
          (click)="step(1)"
        >
          <nx-icon name="chevron" />
        </button>
      </div>
      <span id="section-period" class="dates" role="status"
        >{{ dateLabel(current().from) }} — {{ dateLabel(current().to) }}</span
      >
    </div>
    @if (shown() === "specific") {
      <nx-month-field
        class="editor"
        [month]="current().from.slice(0, 7)"
        (monthChange)="chooseMonth($event)"
      />
    } @else if (shown() === "range") {
      <nx-date-range class="editor" [form]="range" label="Fechas" />
    }
  `,
})
export class PeriodPickerComponent implements OnChanges {
  readonly value = input.required<Period>();
  readonly changed = output<Period>();
  /** Known at once: a second quick step starts from the first, not from before. */
  protected readonly current = linkedSignal(this.value);
  protected readonly choices = periodChoices;
  protected readonly dateLabel = dateLabel;
  protected readonly range = dateRangeForm();
  private readonly editing = signal<PeriodChoice | null>(null);
  private readonly small = toSignal(
    inject(BreakpointObserver).observe("(max-width: 850px)"),
  );
  protected readonly name = computed(() =>
    describePeriod(this.current(), this.small()?.matches),
  );
  protected readonly shown = computed(
    () => this.editing() ?? this.name().choice,
  );

  constructor() {
    this.range.valueChanges
      .pipe(debounceTime(300), takeUntilDestroyed())
      .subscribe(() => {
        const next = dateRangeValue(this.range);
        const now = this.current();
        if (
          this.shown() !== "range" ||
          this.range.invalid ||
          !isBookDate(next.from) ||
          !isBookDate(next.to) ||
          next.from > next.to ||
          (next.from === now.from && next.to === now.to)
        )
          return;
        this.editing.set("range");
        this.apply(next);
      });
  }
  ngOnChanges() {
    const { from, to } = this.current();
    const typed = dateRangeValue(this.range);
    if (typed.from !== from || typed.to !== to)
      this.range.setValue(
        { from: calendarDate(from), to: calendarDate(to) },
        { emitEvent: false },
      );
  }
  private apply(period: Period) {
    this.current.set(period);
    this.changed.emit(period);
  }
  protected stepName(delta: -1 | 1) {
    return (
      (this.name().month ? "Mes " : "Periodo ") +
      (delta < 0 ? "anterior" : "siguiente")
    );
  }
  protected canStep(delta: -1 | 1) {
    const { from, to } = stepPeriod(this.current(), delta);
    return isBookDate(from) && isBookDate(to);
  }
  protected step(delta: -1 | 1) {
    this.editing.set(null);
    this.apply(stepPeriod(this.current(), delta));
  }
  protected choose(choice: PeriodChoice) {
    if (choice === "range" || choice === "specific") {
      this.editing.set(choice);
      return;
    }
    this.editing.set(null);
    this.apply(choosePeriod(choice));
  }
  protected chooseMonth(month: string) {
    if (isBookDate(month + "-01")) this.apply(monthRange(month));
  }
}
