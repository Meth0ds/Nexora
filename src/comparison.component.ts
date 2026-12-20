import { MatCardModule } from "@angular/material/card";
import { MatMenuModule } from "@angular/material/menu";
import { MatTableModule } from "@angular/material/table";
import { periods as periodPair } from "./operations/model";
import { calendarDate } from "./calendar";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { firstValueFrom, merge } from "rxjs";
import { DateRangeComponent } from "./date-range.component";
import { dateRangeForm, dateRangeValue } from "./date-range-form";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatButtonModule } from "@angular/material/button";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from "@angular/material/dialog";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { call, currentBookSession, saveFile, savePdfWithPassword } from "./api";
import { BookService, emptyQuery, errorText } from "./book.service";
import { BookSecurity } from "./book-security.service";
import {
  comparisonDocument,
  comparisonRanges,
  type ComparisonDocument,
  type ComparisonPeriod,
  type ComparisonRow,
} from "./comparison-model";
import { ConfirmComponent } from "./confirm.component";
import {
  PdfExportDialogComponent,
  type PdfExportChoice,
  type PdfExportDialogData,
} from "./pdf-export-dialog.component";
import { ErrorMessage, Icon } from "./ui";
import { isBookDate, money, today } from "./money";
import type { Query } from "./types";
import { renderReport } from "./report-engine";

type Format = "pdf" | "csv" | "xlsx";
type Range = [string, string];

@Component({
  imports: [
    Icon,
    MatCardModule,
    MatMenuModule,
    MatTableModule,
    FormsModule,
    MatButtonModule,
    MatButtonToggleModule,
    MatDialogModule,
    DateRangeComponent,
    MatProgressBarModule,
    ErrorMessage,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ["./book-workflows.scss", "./comparison.component.scss"],
  templateUrl: "./comparison.component.html",
})
export class ComparisonComponent {
  readonly counts = signal<[number, number] | null>(null);
  readonly presets = [
    "Ayer y hoy",
    "Semana anterior y actual",
    "Mes anterior y actual",
    "Mismo mes del año anterior",
    "Trimestre anterior y actual",
    "Año anterior y actual",
  ];
  readonly columns = ["label", "first", "second", "difference", "variation"];
  private previous?: {
    ranges: [Range, Range];
    corrected: boolean;
    report: ComparisonDocument;
  };
  cancelEdit() {
    if (!this.previous || this.busy()) return;
    const { ranges, corrected, report } = this.previous;
    [this.first, this.second].forEach((form, i) =>
      form.reset({
        from: calendarDate(ranges[i][0]),
        to: calendarDate(ranges[i][1]),
      }),
    );
    this.corrected.set(corrected);
    this.report.set(report);
    this.error.set("");
    this.previous = undefined;
    this.editing.set(false);
    this.focus("#comparison-ranges");
  }
  hasPrevious() {
    return !!this.previous;
  }
  share(amount: string, model: ComparisonDocument) {
    return Math.min(100, (Math.abs(Number(amount)) * 100) / this.peak(model));
  }
  peak = (m: ComparisonDocument) =>
    Math.max(
      1,
      ...m.rows
        .slice(0, 2)
        .flatMap((r) => [
          Math.abs(Number(r.first)),
          Math.abs(Number(r.second)),
        ]),
    );
  preset(i: number) {
    const periods = periodPair(i);
    [this.first, this.second].forEach((form, n) =>
      form.setValue({
        from: calendarDate(periods[n].from),
        to: calendarDate(periods[n].to),
      }),
    );
  }
  readonly ref = inject(MatDialogRef<ComparisonComponent, Query>);
  readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly security = inject(BookSecurity);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly session = currentBookSession();
  readonly overviewPeriod = inject<Pick<Query, "from" | "to"> | null>(
    MAT_DIALOG_DATA,
    { optional: true },
  );
  private readonly filter = this.overviewPeriod
    ? { ...emptyQuery(), ...this.overviewPeriod }
    : this.store.query();
  private readonly abort = new AbortController();
  readonly busy = signal(false);
  readonly error = signal("");
  readonly report = signal<ComparisonDocument | null>(null);
  readonly editing = signal(false);
  readonly corrected = signal(false);
  changePerspective(corrected: boolean) {
    if (this.busy() || this.corrected() === corrected) return;
    this.corrected.set(corrected);
    this.report.set(null);
    if (!this.editing()) void this.compare();
  }
  readonly money = money;
  private readonly initialRanges = comparisonRanges(
    this.filter,
    this.store.book()?.settings?.opening_date,
  );
  readonly first = dateRangeForm(...this.initialRanges[0]);
  readonly second = dateRangeForm(...this.initialRanges[1]);

  constructor() {
    merge(this.first.valueChanges, this.second.valueChanges)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.report.set(null));
    this.destroy.onDestroy(() => this.abort.abort());
    void this.compare();
  }

  private active() {
    return !this.destroy.destroyed && currentBookSession() === this.session;
  }

  private async run(task: () => Promise<void>) {
    if (this.busy() || !this.active()) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set("");
    try {
      await task();
    } catch (error) {
      if (this.active()) this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
      this.ref.disableClose = false;
    }
  }

  private range(form: ReturnType<typeof dateRangeForm>): Range {
    const { from, to } = dateRangeValue(form);
    return [from, to];
  }

  periodsValid() {
    return [this.first, this.second].every((form) => {
      const [from, to] = this.range(form);
      return form.valid && isBookDate(from) && isBookDate(to) && from <= to;
    });
  }
  editPeriods() {
    const report = this.report();
    if (!report || this.busy()) return;
    this.previous = {
      ranges: [this.range(this.first), this.range(this.second)],
      corrected: this.corrected(),
      report,
    };
    this.report.set(null);
    this.editing.set(true);
    this.focus("#compare-period-a input");
  }
  private focus(selector: string) {
    afterNextRender(
      () => {
        if (this.active())
          this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
      },
      { injector: this.injector },
    );
  }
  compare(manual = false) {
    if (!this.periodsValid()) {
      this.editing.set(true);
      return;
    }
    return this.run(async () => {
      this.report.set(null);
      const periods = await call<[ComparisonPeriod, ComparisonPeriod]>(
        "compare_periods",
        {
          filters: this.corrected()
            ? { ...this.filter, corrected: true }
            : this.filter,
          first: this.range(this.first),
          second: this.range(this.second),
        },
      );
      if (this.active()) {
        this.counts.set(
          periods[0].movements !== undefined &&
            periods[1].movements !== undefined
            ? [periods[0].movements, periods[1].movements]
            : null,
        );
        this.report.set(
          comparisonDocument(
            periods,
            this.store.book()?.settings?.business ?? "",
          ),
        );
        this.previous = undefined;
        this.editing.set(false);
        if (manual) this.focus("#comparison-ranges");
      }
    });
  }

  detail(index: number, row: ComparisonRow, patch: Partial<Query>) {
    const [from, to] = this.range(index === 0 ? this.first : this.second);
    const query = row.showBalanceHistory
      ? {
          ...emptyQuery(),
          from: this.store.book()?.settings?.opening_date ?? "",
          to,
        }
      : {
          ...this.filter,
          ...patch,
          include_voided: false,
          show_empty: false,
          from,
          to,
        };
    if (query.from > to) query.from = to;
    this.ref.close(query);
  }

  export(format: Format) {
    const comparison = this.report();
    if (!comparison) return;
    return this.run(async () => {
      const protectedBook = this.security.state()?.protected ?? false;
      let password: string | undefined;
      if (format === "pdf") {
        const choice = await firstValueFrom(
          this.dialogs
            .open<
              PdfExportDialogComponent,
              PdfExportDialogData,
              PdfExportChoice
            >(PdfExportDialogComponent, {
              data: { protected: protectedBook },
              ariaLabelledBy: "pdf-export-title",
            })
            .afterClosed(),
        );
        if (!choice || choice.kind === "print") return;
        if (choice.kind === "protected") password = choice.password;
      } else if (protectedBook) {
        const confirmed = await firstValueFrom(
          this.dialogs
            .open(ConfirmComponent, {
              data: {
                title: "¿Guardar un informe sin cifrar?",
                message:
                  "El archivo se guardará fuera del libro y podrá abrirse sin su contraseña.",
                action: "Continuar",
              },
            })
            .afterClosed(),
        );
        if (!confirmed) return;
      }
      if (!this.active()) return;
      const bytes = await renderReport(
        { comparison, format },
        this.abort.signal,
      );
      try {
        if (!this.active()) return;
        const filename = "Nexora-Comparacion-" + today() + "." + format;
        if (password !== undefined)
          await savePdfWithPassword(filename, bytes, password, this.session);
        else await saveFile(filename, bytes, this.session);
      } finally {
        bytes.fill(0);
      }
    });
  }
}
