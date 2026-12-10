import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  inject,
  input,
  output,
  viewChild,
  ElementRef,
} from "@angular/core";
import { FormControl, FormGroup, ReactiveFormsModule } from "@angular/forms";
import {
  MatDatepickerToggle,
  MatDateRangeInput,
  MatDateRangePicker,
  MatEndDate,
  MatStartDate,
} from "@angular/material/datepicker";
import { ErrorStateMatcher } from "@angular/material/core";
import { MatFormFieldModule } from "@angular/material/form-field";
import {
  CalendarLayout,
  calendarAnimations,
  calendarDate,
  calendarIso,
  earliestDate,
  latestDate,
} from "./calendar";

let nextMessageId = 0;

export function dateRangeForm(from = "", to = "") {
  return new FormGroup({
    from: new FormControl(calendarDate(from)),
    to: new FormControl(calendarDate(to)),
  });
}

export function dateRangeValue(form: ReturnType<typeof dateRangeForm>) {
  const { from, to } = form.getRawValue();
  return {
    from: from ? calendarIso(from) : "",
    to: to ? calendarIso(to) : "",
  };
}

@Component({
  selector: "nx-date-range",
  imports: [
    MatFormFieldModule,
    MatDatepickerToggle,
    MatDateRangeInput,
    MatDateRangePicker,
    MatEndDate,
    MatStartDate,
    ReactiveFormsModule,
  ],
  providers: [
    calendarAnimations,
    {
      provide: ErrorStateMatcher,
      useValue: {
        isErrorState: (control: FormControl | null) => !!control?.invalid,
      } satisfies ErrorStateMatcher,
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    mat-form-field {
      width: 100%;
    }
  `,
  template: `
    @let message = errorMessage();
    @let showHint =
      hint() && (!form().controls.from.value || !form().controls.to.value);
    <mat-form-field appearance="outline" subscriptSizing="dynamic">
      <mat-label>{{ label() }}</mat-label>
      <mat-date-range-input
        [formGroup]="form()"
        [rangePicker]="picker"
        [min]="min"
        [max]="max"
      >
        <input
          #start
          matStartDate
          formControlName="from"
          [attr.aria-label]="startLabel()"
          [attr.aria-invalid]="form().controls.from.invalid || null"
          [attr.aria-describedby]="message || showHint ? messageId : null"
          placeholder="DD/MM/AAAA"
          autocomplete="off"
          (dateChange)="finishCalendarSelection(picker)"
        />
        <input
          matEndDate
          formControlName="to"
          [attr.aria-label]="endLabel()"
          [attr.aria-invalid]="form().controls.to.invalid || null"
          [attr.aria-describedby]="message || showHint ? messageId : null"
          placeholder="DD/MM/AAAA"
          autocomplete="off"
          (dateChange)="finishCalendarSelection(picker)"
        />
      </mat-date-range-input>
      <mat-datepicker-toggle
        matIconSuffix
        [for]="picker"
        [aria-label]="'Abrir calendario: ' + label()"
      />
      <mat-date-range-picker
        #picker
        [touchUi]="layout.compact().matches"
        [restoreFocus]="false"
        (opened)="rememberCalendarOpener()"
        (closed)="calendarDismissed()"
      />
      @if (message) {
        <mat-error [id]="messageId">{{ message }}</mat-error>
      } @else if (showHint) {
        <mat-hint [id]="messageId">{{ hint() }}</mat-hint>
      }
    </mat-form-field>
  `,
})
export class DateRangeComponent {
  readonly form = input.required<ReturnType<typeof dateRangeForm>>();
  readonly label = input.required<string>();
  readonly startLabel = input("Desde");
  readonly endLabel = input("Hasta");
  readonly hint = input("");
  readonly calendarClosed = output<void>();
  protected readonly layout = inject(CalendarLayout);
  protected readonly min = earliestDate;
  protected readonly max = latestDate;
  protected readonly messageId = "nx-date-range-message-" + nextMessageId++;
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly start =
    viewChild.required<ElementRef<HTMLInputElement>>("start");
  private calendarOpener: HTMLElement | null = null;

  focusStart() {
    this.start().nativeElement.focus();
  }

  protected rememberCalendarOpener() {
    const active = this.document.activeElement;
    this.calendarOpener =
      active instanceof HTMLElement && this.host.nativeElement.contains(active)
        ? active
        : null;
  }

  protected calendarDismissed() {
    // Restore focus with the overlay close rather than leaving a deferred close
    // callback that can also close the state of a calendar that just reopened.
    if (
      this.document.activeElement === this.document.body &&
      this.calendarOpener?.isConnected
    )
      this.calendarOpener.focus({ preventScroll: true });
    this.calendarOpener = null;
    this.calendarClosed.emit();
  }

  protected finishCalendarSelection(picker: MatDateRangePicker<Date>) {
    if (!picker.opened) return;
    // Material sends one event per endpoint and leaves the calendar open after a drag.
    queueMicrotask(() => {
      const form = this.form();
      const { from, to } = form.getRawValue();
      if (picker.opened && form.valid && from && to) picker.close();
    });
  }

  protected errorMessage() {
    const { from, to } = this.form().controls;
    if (
      from.hasError("matDatepickerParse") ||
      to.hasError("matDatepickerParse")
    )
      return "Introduce una fecha válida (DD/MM/AAAA).";
    if (
      [from, to].some(
        (control) =>
          control.hasError("matDatepickerMin") ||
          control.hasError("matDatepickerMax"),
      )
    )
      return "Elige fechas entre 1900 y 9999.";
    if (
      from.hasError("matStartDateInvalid") ||
      to.hasError("matEndDateInvalid")
    )
      return "La fecha inicial debe ser anterior o igual a la final.";
    return "";
  }
}
