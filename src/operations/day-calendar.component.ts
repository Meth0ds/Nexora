import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  model,
  output,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatTooltipModule } from "@angular/material/tooltip";
import { DeviceSettings } from "../device-preferences";
import { money, today } from "../money";
import { motionAllowed } from "../motion";
import { Icon } from "../ui";
import {
  dayMark,
  dayStates,
  firstDay,
  lookable,
  monthWeeks,
  shiftMonth,
  type DayMark,
  type DayState,
} from "./day-marks";
import { net, type Summary } from "./model";

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat("es-ES", {
    ...options,
    timeZone: "UTC",
  });
  return (iso: string) => formatter.format(new Date(iso + "T00:00:00Z"));
};
const longDay = format({ weekday: "long", day: "numeric", month: "long" });
const longMonth = format({ month: "long", year: "numeric" });

/** The month at a glance, with the chosen day next to it. */
@Component({
  selector: "nx-day-calendar",
  imports: [Icon, MatButtonModule, MatTooltipModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./day-calendar.component.html",
  styleUrls: ["./shared.scss", "./day-calendar.component.scss"],
})
export class DayCalendarComponent {
  readonly summary = input.required<Summary>();
  readonly opening = input("");
  /** The day being looked at; it survives a reload of the period. */
  readonly day = model("");
  readonly review = output<string>();
  readonly movements = output<string>();

  protected readonly weekdays = [
    ["L", "lunes"],
    ["M", "martes"],
    ["X", "miércoles"],
    ["J", "jueves"],
    ["V", "viernes"],
    ["S", "sábado"],
    ["D", "domingo"],
  ];
  protected readonly states = dayStates;
  protected readonly legend: DayState[] = [
    "balanced",
    "adjusted",
    "difference",
    "review",
    "open",
  ];
  protected readonly icons: Partial<Record<DayState, string>> = {
    balanced: "check",
    adjusted: "edit",
    difference: "error",
    review: "history",
  };
  protected readonly longDay = longDay;
  private readonly today = today();
  private readonly device = inject(DeviceSettings);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly detail =
    viewChild.required<ElementRef<HTMLElement>>("detail");

  protected readonly range = computed(() =>
    lookable(this.summary(), this.opening(), this.today),
  );
  protected readonly selected = computed(() => {
    const range = this.range();
    if (!range) return "";
    const day = this.day();
    if (day >= range.from && day <= range.to) return day;
    const { days, closures } = this.summary();
    return firstDay(range, days, closures, this.today);
  });
  protected readonly month = linkedSignal(() =>
    (this.selected() || this.summary().from).slice(0, 7),
  );
  protected readonly monthName = computed(() =>
    longMonth(this.month() + "-01"),
  );
  protected readonly weeks = computed(() => {
    const { days, closures } = this.summary();
    return monthWeeks(this.month()).map((week) =>
      week.map((date) =>
        date ? dayMark(date, days, closures, this.today) : null,
      ),
    );
  });
  protected readonly mark = computed(() => {
    const { days, closures } = this.summary();
    const day = this.selected();
    return day ? dayMark(day, days, closures, this.today) : null;
  });
  protected readonly canGoBack = computed(
    () => !!this.range() && this.month() > this.range()!.from.slice(0, 7),
  );
  protected readonly canGoOn = computed(
    () => !!this.range() && this.month() < this.range()!.to.slice(0, 7),
  );
  protected readonly severalMonths = computed(() => {
    const range = this.range();
    return !!range && range.from.slice(0, 7) !== range.to.slice(0, 7);
  });
  /** One stop for the Tab key: the chosen day, or the first one in sight. */
  protected readonly entry = computed(() => {
    const marks = this.weeks()
      .flat()
      .filter((mark): mark is DayMark => !!mark && this.within(mark.date));
    return (marks.find((mark) => mark.date === this.selected()) ?? marks[0])
      ?.date;
  });

  protected within(date: string) {
    const range = this.range();
    return !!range && date >= range.from && date <= range.to;
  }

  protected amount(value: string | bigint) {
    return this.device.value().privacy ? "••••" : money(value);
  }

  protected netOf(mark: DayMark) {
    return mark.metric ? net(mark.metric) : 0n;
  }

  protected describe(mark: DayMark) {
    const count = mark.metric?.count;
    return [
      longDay(mark.date),
      this.states[mark.state],
      mark.state === "difference" && this.amount(mark.closure!.residual),
      count && `${count} ${count === 1 ? "movimiento" : "movimientos"}`,
    ]
      .filter(Boolean)
      .join(", ");
  }

  protected choose(date: string) {
    this.day.set(date);
    // Stacked, the day may be below the fold: bring it into view.
    afterNextRender(
      () => {
        const detail = this.detail().nativeElement;
        const month = detail.previousElementSibling!;
        if (
          detail.getBoundingClientRect().top <
          month.getBoundingClientRect().bottom
        )
          return;
        detail.scrollIntoView({
          block: "nearest",
          behavior: motionAllowed() ? "smooth" : "auto",
        });
      },
      { injector: this.injector },
    );
  }

  protected step(delta: number) {
    this.month.update((month) => shiftMonth(month, delta));
  }

  protected move(event: KeyboardEvent, date: string) {
    const day = new Date(date + "T00:00:00Z");
    const weekday = (day.getUTCDay() + 6) % 7;
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -weekday,
      End: 6 - weekday,
    };
    if (
      !(event.key in steps) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    event.preventDefault();
    day.setUTCDate(day.getUTCDate() + steps[event.key]);
    const next = day.toISOString().slice(0, 10);
    if (!this.within(next)) return;
    this.day.set(next);
    const focus = () => {
      const cell = this.host.nativeElement.querySelector<HTMLElement>(
        `[data-day="${next}"]`,
      );
      cell?.focus();
      return !!cell;
    };
    // At once, so a second quick key starts from the new day.
    if (focus()) return;
    this.month.set(next.slice(0, 7));
    afterNextRender(focus, { injector: this.injector });
  }
}
