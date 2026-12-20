import { calendarProviders } from "./calendar-providers";
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  viewChild,
} from "@angular/core";
import { MAT_DATE_FORMATS } from "@angular/material/core";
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
  earliestDate,
  latestDate,
  monthFormats,
} from "./calendar";

@Component({
  selector: "nx-month-field",
  imports: [
    MatFormFieldModule,
    MatInputModule,
    MatDatepicker,
    MatDatepickerInput,
    MatDatepickerToggle,
  ],
  providers: [
    ...calendarProviders,
    { provide: MAT_DATE_FORMATS, useValue: monthFormats },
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
        readonly
        [disabled]="disabled()"
        [matDatepicker]="picker"
        [value]="date()"
        [min]="min"
        [max]="max"
        (click)="open()"
        (keydown.enter)="open($event)"
        (keydown.alt.arrowdown)="open($event)"
      />
      <mat-datepicker-toggle
        matIconSuffix
        [for]="picker"
        aria-label="Elegir mes y año"
      />
      <mat-datepicker
        #picker
        startView="multi-year"
        [touchUi]="layout.compact().matches"
        (monthSelected)="select($event, picker)"
      />
    </mat-form-field>
  `,
})
export class MonthFieldComponent {
  readonly label = input("Mes");
  readonly disabled = input(false);
  readonly month = input.required<string>();
  readonly monthChange = output<string>();
  protected readonly layout = inject(CalendarLayout);
  protected readonly min = earliestDate;
  protected readonly max = latestDate;
  protected readonly date = computed(() => calendarDate(this.month() + "-01"));
  private readonly field =
    viewChild.required<ElementRef<HTMLInputElement>>("field");
  private readonly picker =
    viewChild.required<MatDatepicker<Date>>(MatDatepicker);

  open(event?: Event) {
    if (this.disabled()) return;
    event?.preventDefault();
    this.field().nativeElement.focus();
    this.picker().open();
  }

  protected select(date: Date, picker: MatDatepicker<Date>) {
    this.monthChange.emit(calendarIso(date).slice(0, 7));
    picker.close();
  }
}
