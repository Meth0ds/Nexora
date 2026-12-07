import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injectable,
  input,
  output,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { BreakpointObserver } from "@angular/cdk/layout";
import type { MatButton } from "@angular/material/button";
import {
  DateAdapter,
  MATERIAL_ANIMATIONS,
  MAT_DATE_LOCALE,
  NativeDateAdapter,
  provideNativeDateAdapter,
} from "@angular/material/core";
import {
  MatDatepicker,
  MatDatepickerIntl,
  MatDatepickerModule,
} from "@angular/material/datepicker";
import {
  dateLabel,
  debitMoney,
  isNegative,
  localBookDate,
  MAX_BOOK_DATE,
  money,
  shiftBookDay,
  today,
} from "./money";
import type { Book } from "./types";
import { Icon, UI } from "./ui";

@Injectable()
class BookDateAdapter extends NativeDateAdapter {
  override getFirstDayOfWeek() {
    return 1;
  }
}

function spanishCalendar() {
  return Object.assign(new MatDatepickerIntl(), {
    calendarLabel: "Calendario",
    openCalendarLabel: "Abrir calendario",
    closeCalendarLabel: "Cerrar calendario",
    prevMonthLabel: "Mes anterior",
    nextMonthLabel: "Mes siguiente",
    prevYearLabel: "Año anterior",
    nextYearLabel: "Año siguiente",
    prevMultiYearLabel: "24 años anteriores",
    nextMultiYearLabel: "24 años siguientes",
    switchToMonthViewLabel: "Elegir día",
    switchToMultiYearViewLabel: "Elegir mes y año",
    formatYearRangeLabel: (start: string, end: string) =>
      `De ${start} a ${end}`,
  });
}

@Component({
  selector: "nx-day-view",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [...UI, Icon, MatDatepickerModule],
  providers: [
    provideNativeDateAdapter(),
    { provide: MAT_DATE_LOCALE, useValue: "es-ES" },
    { provide: DateAdapter, useClass: BookDateAdapter },
    { provide: MatDatepickerIntl, useFactory: spanishCalendar },
    // The calendar should accept Escape immediately, including while it opens.
    { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
  ],
  template: `
    <header class="day-heading">
      <h2 id="book-day-title">
        <time [attr.datetime]="date()">{{ label(date()) }}</time>
      </h2>
      <div class="day-navigation" role="group" aria-label="Cambiar de día">
        <button
          mat-icon-button
          disabledInteractive
          type="button"
          aria-label="Día anterior"
          matTooltip="Día anterior"
          [disabled]="blocked() || !previous()"
          (click)="stepDay.emit(-1)"
        >
          <nx-icon name="chevron" class="previous-day" />
        </button>
        <div class="calendar-anchor">
          <span id="book-day-calendar-label" class="sr-only">Calendario</span>
          <input
            class="calendar-input"
            [matDatepicker]="calendar"
            [value]="calendarDate()"
            [min]="calendarMin()"
            [max]="calendarMax"
            aria-hidden="true"
            aria-labelledby="book-day-calendar-label"
            tabindex="-1"
            readonly
            (dateChange)="go($event.value ? localBookDate($event.value) : null)"
          />
          <button
            #calendarButton
            mat-stroked-button
            disabledInteractive
            type="button"
            [disabled]="blocked()"
            aria-haspopup="dialog"
            [attr.aria-expanded]="calendar.opened"
            (click)="openCalendar(calendar, calendarButton)"
          >
            Elegir fecha
          </button>
          <mat-datepicker
            #calendar
            [startAt]="calendarDate()"
            [touchUi]="compactWindow()?.matches ?? false"
          />
        </div>
        <button
          mat-icon-button
          disabledInteractive
          type="button"
          aria-label="Día siguiente"
          matTooltip="Día siguiente"
          [disabled]="blocked() || !next()"
          (click)="stepDay.emit(1)"
        >
          <nx-icon name="chevron" />
        </button>
        <button
          mat-button
          disabledInteractive
          type="button"
          [disabled]="blocked() || todayDate() === cursor()"
          (click)="go(todayDate())"
        >
          {{
            todayDate() === opening() && opening() > today()
              ? "Apertura"
              : "Hoy"
          }}
        </button>
      </div>
    </header>
    <p class="sr-only" role="status" aria-atomic="true">
      {{ label(date()) }} · {{ count() }}
      {{ count() === 1 ? "movimiento" : "movimientos" }}
    </p>
    <dl class="day-totals" aria-label="Totales de la jornada">
      <div>
        <dt>Saldo inicial</dt>
        <dd>{{ money(totals().opening_cents) }}</dd>
      </div>
      <div>
        <dt>Entradas</dt>
        <dd>{{ money(totals().income_cents) }}</dd>
      </div>
      <div>
        <dt>Salidas</dt>
        <dd>{{ debitMoney(totals().outgoing_cents) }}</dd>
      </div>
      @if (totals().adjustment_cents !== "0") {
        <div>
          <dt>Ajustes</dt>
          <dd>{{ money(totals().adjustment_cents) }}</dd>
        </div>
      }
      <div class="closing">
        <dt>Saldo al cierre</dt>
        <dd [class.negative]="isNegative(totals().closing_cents)">
          {{ money(totals().closing_cents) }}
        </dd>
      </div>
    </dl>
  `,
  styleUrl: "./day-view.component.scss",
})
export class DayViewComponent {
  readonly date = input.required<string>();
  readonly requestedDate = input("");
  readonly opening = input.required<string>();
  readonly totals = input.required<Book["totals"]>();
  readonly count = input.required<number>();
  readonly blocked = input(false);
  readonly chooseDay = output<string>();
  readonly stepDay = output<-1 | 1>();
  protected readonly compactWindow = toSignal(
    inject(BreakpointObserver).observe(
      "(max-width: 620px), (max-height: 580px)",
    ),
  );
  readonly cursor = computed(() => this.requestedDate() || this.date());
  protected readonly previous = computed(() => {
    const date = shiftBookDay(this.cursor(), -1);
    return date && date >= this.opening() ? date : null;
  });
  protected readonly next = computed(() => shiftBookDay(this.cursor(), 1));
  protected readonly todayDate = () => {
    const now = today();
    return now < this.opening() ? this.opening() : now;
  };
  protected readonly today = today;
  protected readonly localBookDate = localBookDate;
  protected readonly money = money;
  protected readonly debitMoney = debitMoney;
  protected readonly isNegative = isNegative;
  protected readonly calendarMin = computed(() =>
    this.calendarValue(this.opening()),
  );
  protected readonly calendarMax = this.calendarValue(MAX_BOOK_DATE);
  protected readonly calendarDate = computed(() =>
    this.calendarValue(this.cursor()),
  );

  protected label(date: string) {
    return dateLabel(date, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  }

  protected go(date: string | null) {
    if (date && date !== this.cursor() && !this.blocked())
      this.chooseDay.emit(date);
  }

  protected openCalendar(
    calendar: MatDatepicker<Date>,
    button: MatButton,
  ) {
    if (this.blocked()) return;
    button.focus(undefined, { preventScroll: true });
    calendar.open();
  }

  private calendarValue(date: string) {
    return new Date(date + "T12:00:00");
  }
}
