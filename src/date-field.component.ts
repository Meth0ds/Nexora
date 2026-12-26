import { calendarProviders } from "./calendar-providers";
import { DateOverwriteDirective } from "./date-overwrite.directive";
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  Injector,
  booleanAttribute,
  computed,
  inject,
  input,
  viewChild,
  type AfterViewInit,
  type OnChanges,
  type SimpleChanges,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  AbstractControl,
  ControlValueAccessor,
  FormControl,
  NG_VALIDATORS,
  NG_VALUE_ACCESSOR,
  NgControl,
  ReactiveFormsModule,
  Validator,
} from "@angular/forms";
import { ErrorStateMatcher } from "@angular/material/core";
import {
  MatDatepicker,
  MatDatepickerInput,
  MatDatepickerToggle,
} from "@angular/material/datepicker";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import {
  CalendarLayout,
  calendarDate,
  calendarIso,
  parseCalendarDate,
} from "./calendar";
import { isBookDate, MAX_BOOK_DATE, MIN_BOOK_DATE } from "./money";

@Component({
  selector: "nx-date-field",
  imports: [
    DateOverwriteDirective,
    MatFormFieldModule,
    MatInputModule,
    MatDatepicker,
    MatDatepickerInput,
    MatDatepickerToggle,
    ReactiveFormsModule,
  ],
  providers: [
    ...calendarProviders,
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: DateFieldComponent,
      multi: true,
    },
    { provide: NG_VALIDATORS, useExisting: DateFieldComponent, multi: true },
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
    <mat-form-field appearance="outline" subscriptSizing="dynamic">
      <mat-label>{{ label() }}</mat-label>
      <input
        #field
        matInput
        nxDateOverwrite
        [matDatepicker]="picker"
        [formControl]="date"
        [min]="calendarMin()"
        [max]="calendarMax()"
        [required]="required()"
        [errorStateMatcher]="matcher"
        [aria-describedby]="describedBy()"
        [attr.aria-invalid]="matcher.isErrorState(null, null) ? 'true' : null"
        autocomplete="off"
        (input)="change(field.value)"
        (dateChange)="change(field.value)"
        (blur)="touch()"
      />
      <mat-datepicker-toggle
        matIconSuffix
        [for]="picker"
        [aria-label]="'Abrir calendario: ' + label()"
      />
      <mat-datepicker #picker [touchUi]="layout.compact().matches" />
      @if (errorMessage(); as message) {
        <mat-error>{{ message }}</mat-error>
      }
    </mat-form-field>
  `,
})
export class DateFieldComponent 
  implements ControlValueAccessor, Validator, OnChanges, AfterViewInit
{
  readonly label = input.required<string>();
  readonly min = input(MIN_BOOK_DATE);
  readonly max = input(MAX_BOOK_DATE);
  readonly required = input(false, { transform: booleanAttribute });
  readonly describedBy = input("");
  protected readonly layout = inject(CalendarLayout);
  protected readonly calendarMin = computed(() => calendarDate(this.min()));
  protected readonly calendarMax = computed(() => calendarDate(this.max()));
  protected readonly date = new FormControl<Date | null>(null);
  private readonly pickerInput =
    viewChild<MatDatepickerInput<Date>>(MatDatepickerInput);
  private readonly injector = inject(Injector);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  private value = "";
  private onChange = (_value: string) => {};
  private onTouched = () => {};
  private onValidatorChange = () => {};

  private get control() {
    return this.injector.get(NgControl, null, { self: true })?.control;
  }

  protected readonly matcher: ErrorStateMatcher = {
    isErrorState: () => !!(this.control?.invalid && this.control.touched),
  };

  protected errorMessage() {
    const errors = this.control?.errors;
    if (!errors) return "";
    return (
      errors["message"] ??
      errors["field"] ??
      (errors["required"] ? "Introduce una fecha." : (errors["bookDate"] ?? ""))
    );
  }

  writeValue(value: string | null) {
    this.value = value ?? "";
    const date = calendarDate(this.value);
    if (date === null && this.date.value === null) {
      // An invalid edit can leave text in an input whose calendar value is null.
      const pickerInput = this.pickerInput();
      if (pickerInput) pickerInput.value = null;
    }
    this.date.setValue(date, { emitEvent: false });
  }

  registerOnChange(fn: (value: string) => void) {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void) {
    this.onTouched = fn;
  }

  setDisabledState(disabled: boolean) {
    if (disabled) this.date.disable({ emitEvent: false });
    else this.date.enable({ emitEvent: false });
    this.changeDetector.markForCheck();
  }

  registerOnValidatorChange(fn: () => void) {
    this.onValidatorChange = fn;
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes["min"] || changes["max"] || changes["required"])
      this.onValidatorChange();
  }

  ngAfterViewInit() {
    this.control?.events
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe(() => this.changeDetector.markForCheck());
  }

  validate(control: AbstractControl) {
    const value: string = control.value ?? "";
    if (!value) return this.required() ? { required: true } : null;
    if (!calendarDate(value))
      return { bookDate: "Introduce una fecha válida (DD/MM/AAAA)." };
    if (!isBookDate(value))
      return { bookDate: "Elige una fecha entre 1900 y 9999." };
    if (value < this.min() || value > this.max())
      return { bookDate: "Elige una fecha dentro del periodo permitido." };
    return null;
  }

  protected change(raw: string) {
    const date = parseCalendarDate(raw);
    const value = date ? calendarIso(date) : raw.trim();
    if (value === this.value) return;
    this.value = value;
    this.onChange(value);
  }

  protected touch() {
    this.onTouched();
  }
}
