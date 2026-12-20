import { BreakpointObserver } from "@angular/cdk/layout";
import { Injectable, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import {
  DateAdapter,
  MAT_DATE_LOCALE,
  MAT_NATIVE_DATE_FORMATS,
  NativeDateAdapter,
  provideNativeDateAdapter,
} from "@angular/material/core";
import { MAX_BOOK_DATE, MIN_BOOK_DATE, today } from "./money";

export function calendarIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function calendarDate(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(iso + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && calendarIso(date) === iso
    ? date
    : null;
}

export function parseCalendarDate(text: string): Date | null {
  const value = text.trim();
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (!parts) return calendarDate(value);
  const [, day, month, year] = parts;
  return calendarDate(
    `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
  );
}

export const earliestDate = calendarDate(MIN_BOOK_DATE)!;
export const latestDate = calendarDate(MAX_BOOK_DATE)!;

const dateInput = { year: "numeric", month: "2-digit", day: "2-digit" };
export const monthFormats = {
  ...MAT_NATIVE_DATE_FORMATS,
  display: {
    ...MAT_NATIVE_DATE_FORMATS.display,
    dateInput: { year: "numeric", month: "long" },
  },
};

@Injectable()
class BookDateAdapter extends NativeDateAdapter {
  // Store calendar days in UTC so a historical day remains selectable even
  // where the local zone skipped that day when its offset changed.
  private utcDate(year: number, month: number, day: number): Date {
    const date = new Date(0);
    date.setUTCFullYear(year, month, day);
    return date;
  }

  override getYear(date: Date) {
    return date.getUTCFullYear();
  }

  override getMonth(date: Date) {
    return date.getUTCMonth();
  }

  override getDate(date: Date) {
    return date.getUTCDate();
  }

  override getDayOfWeek(date: Date) {
    return date.getUTCDay();
  }

  override getFirstDayOfWeek() {
    return 1;
  }

  override createDate(year: number, month: number, day: number) {
    const date = this.utcDate(year, month, day);
    if (date.getUTCMonth() !== month || date.getUTCDate() !== day)
      throw new RangeError("Fecha de calendario inválida.");
    return date;
  }

  override getNumDaysInMonth(date: Date) {
    return this.utcDate(
      this.getYear(date),
      this.getMonth(date) + 1,
      0,
    ).getUTCDate();
  }

  override addCalendarMonths(date: Date, months: number) {
    const year = this.getYear(date);
    const month = this.getMonth(date) + months;
    const last = this.utcDate(year, month + 1, 0).getUTCDate();
    return this.utcDate(year, month, Math.min(this.getDate(date), last));
  }

  override addCalendarDays(date: Date, days: number) {
    return this.utcDate(
      this.getYear(date),
      this.getMonth(date),
      this.getDate(date) + days,
    );
  }

  override format(date: Date, displayFormat: Intl.DateTimeFormatOptions) {
    return date.toLocaleDateString(this.locale, {
      ...displayFormat,
      timeZone: "UTC",
    });
  }

  override getYearName(date: Date) {
    return this.format(date, { year: "numeric" });
  }

  override today() {
    // “Hoy” still follows the local civil date.
    return calendarDate(today())!;
  }

  override parse(value: unknown): Date | null {
    if (typeof value !== "string" || !value.trim()) return null;
    return parseCalendarDate(value) ?? this.invalid();
  }

  override deserialize(value: unknown): Date | null {
    if (typeof value === "string")
      return value ? (calendarDate(value) ?? this.invalid()) : null;
    return super.deserialize(value);
  }
}

export const bookCalendarProviders = [
  provideNativeDateAdapter({
    ...MAT_NATIVE_DATE_FORMATS,
    display: { ...MAT_NATIVE_DATE_FORMATS.display, dateInput },
  }),
  { provide: MAT_DATE_LOCALE, useValue: "es-ES" },
  { provide: DateAdapter, useClass: BookDateAdapter },
];

@Injectable({ providedIn: "root" })
export class CalendarLayout {
  private readonly observer = inject(BreakpointObserver);
  private readonly query = "(max-width: 599px)";
  isCompact() { return this.observer.isMatched(this.query); }
  readonly compact = toSignal(
    this.observer.observe(this.query),
    { requireSync: true },
  );
}
