import { DeviceSettings } from "./device-preferences";
import { inject as injectDevice } from "@angular/core";
import { calendarProviders } from "./calendar-providers";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatButtonModule } from "@angular/material/button";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  inject,
  input,
  output,
  viewChild,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { MatButton } from "@angular/material/button";
import {
  MatDatepicker,
  type MatDateSelectionModel,
} from "@angular/material/datepicker";
import { EMPTY } from "rxjs";
import {
  CalendarLayout,
  calendarDate,
  calendarIso,
  latestDate,
} from "./calendar";
import {
  dateLabel,
  debitMoney,
  isNegative,
  money,
  shiftBookDay,
  today,
} from "./money";
import type { Book } from "./types";
import { Icon } from "./ui";

@Component({
  selector: "nx-day-view",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatTooltipModule, Icon, MatDatepicker],
  providers: [...calendarProviders],
  template: `
    <header class="day-heading">
      <div class="day-identity">
        <h2 id="book-day-title">
          <time [attr.datetime]="date()">{{ label(date()) }}</time>
        </h2>
        @if (closure() === "closed" || closure() === "review") {
          <span
            role="status"
            class="day-status"
            [class.review]="closure() === 'review'"
          >
            {{
              closure() === "review"
                ? "Cierre pendiente de revisión"
                : "Jornada cerrada"
            }}
          </span>
        }
      </div>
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
        <div>
          <span id="book-day-calendar-label" class="sr-only">Calendario</span>
          <button
            #calendarButton
            mat-stroked-button
            disabledInteractive
            type="button"
            [disabled]="blocked()"
            aria-haspopup="dialog"
            [attr.aria-expanded]="calendar.opened"
            [attr.aria-controls]="calendar.opened ? calendar.id : null"
            (click)="openCalendar(calendar, calendarButton)"
          >
            <nx-icon name="calendar" /> Elegir fecha
          </button>
          <mat-datepicker
            #calendar
            [startAt]="calendarDate()"
            [restoreFocus]="false"
            (closed)="restoreCalendarFocus(calendarButton)"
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
      @if (closure()) {
        <button
          class="day-closure"
          mat-stroked-button
          type="button"
          [disabled]="closureDisabled()"
          (click)="manageClosure.emit(date())"
        >
          <nx-icon name="lock" />
          {{ closure() === "open" ? "Cerrar jornada" : "Revisar cierre" }}
        </button>
      }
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
        <dt><nx-icon name="down" /> Entradas</dt>
        <dd class="income">{{ money(totals().income_cents) }}</dd>
      </div>
      <div>
        <dt><nx-icon name="up" /> Salidas</dt>
        <dd class="negative">{{ debitMoney(totals().outgoing_cents) }}</dd>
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
  readonly device = injectDevice(DeviceSettings);
  private readonly document = inject(DOCUMENT);
  readonly date = input.required<string>();
  readonly requestedDate = input("");
  readonly opening = input.required<string>();
  readonly totals = input.required<Book["totals"]>();
  readonly count = input.required<number>();
  readonly blocked = input(false);
  readonly closure = input<"open" | "closed" | "review" | null>(null);
  readonly closureDisabled = input(false);
  readonly manageClosure = output<string>();
  readonly chooseDay = output<string>();
  readonly stepDay = output<-1 | 1>();
  protected readonly layout = inject(CalendarLayout);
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
  private readonly destroy = inject(DestroyRef);
  private readonly calendarButton = viewChild.required("calendarButton", {
    read: ElementRef<HTMLElement>,
  });
  private calendarSelection?: MatDateSelectionModel<Date | null>;
  protected readonly money = (value: Parameters<typeof money>[0]) =>
    this.device.value().privacy ? "••••" : money(value);
  protected readonly debitMoney = (value: Parameters<typeof debitMoney>[0]) =>
    this.device.value().privacy ? "••••" : debitMoney(value);
  protected readonly isNegative = isNegative;
  protected readonly calendarMin = computed(() => calendarDate(this.opening()));
  protected readonly calendarMax = latestDate;
  protected readonly calendarDate = computed(() => calendarDate(this.cursor()));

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

  protected openCalendar(calendar: MatDatepicker<Date>, button: MatButton) {
    if (this.blocked()) return;
    if (!this.calendarSelection) {
      // Anchor the Material popup to the visible button. An input hidden
      // from assistive technology would also hide the grid it owns.
      // eslint-disable-next-line @typescript-eslint/no-this-alias -- the getters below have their own `this`
      const view = this;
      this.calendarSelection = calendar.registerInput({
        getStartValue: () => this.calendarDate(),
        getThemePalette: () => undefined,
        get min() {
          return view.calendarMin();
        },
        max: this.calendarMax,
        get disabled() {
          return view.blocked();
        },
        dateFilter: null,
        getConnectedOverlayOrigin: () => this.calendarButton(),
        getOverlayLabelId: () => "book-day-calendar-label",
        stateChanges: EMPTY,
      });
      this.calendarSelection.selectionChanged
        .pipe(takeUntilDestroyed(this.destroy))
        .subscribe(({ selection, source }) => {
          if (selection && source !== this) this.go(calendarIso(selection));
        });
    }
    this.calendarSelection.updateSelection(this.calendarDate(), this);
    button.focus(undefined, { preventScroll: true });
    // Resize notifications can arrive after a keyboard activation.
    calendar.touchUi = this.layout.isCompact();
    calendar.open();
  }

  protected restoreCalendarFocus(button: MatButton) {
    if (this.document.activeElement === this.document.body)
      button.focus(undefined, { preventScroll: true });
  }
}
