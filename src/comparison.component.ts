import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, Injector, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { firstValueFrom, merge } from "rxjs";
import { DateRangeComponent } from "./date-range.component";
import { dateRangeForm, dateRangeValue } from "./date-range-form";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { call, currentBookSession, saveFile, savePdfWithPassword } from "./api";
import { BookService, emptyQuery, errorText } from "./book.service";
import { BookSecurity } from "./book-security.service";
import { comparisonDocument, comparisonRanges, type ComparisonDocument, type ComparisonPeriod, type ComparisonRow } from "./comparison-model";
import { ConfirmComponent } from "./confirm.component";
import { PdfExportDialogComponent, type PdfExportChoice, type PdfExportDialogData } from "./pdf-export-dialog.component";
import { ErrorMessage } from "./ui";
import { isBookDate, money, today } from "./money";
import type { Query } from "./types";
import { renderReport } from "./report-engine";

type Format = "pdf" | "csv" | "xlsx";
type Range = [string, string];

@Component({
  imports: [FormsModule, MatButtonModule, MatButtonToggleModule, MatDialogModule, DateRangeComponent, MatProgressBarModule, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./book-workflows.scss",
  styles: [`
    .compare-table { inline-size: 100%; border-collapse: collapse; }
    .compare-table th, .compare-table td { border-block-end: 1px solid var(--line); padding: 8px; overflow-wrap: anywhere; }
    .compare-table th:first-child { text-align: start; }
    .compare-table td { text-align: end; font-variant-numeric: tabular-nums; }
    .compare-table td button { white-space: normal; text-align: end; }
    .compare-label { display: none; }
    .compare-ranges { margin: 0; display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); }
    .compare-ranges div { border: 1px solid var(--line); border-radius: 12px; padding: 8px 12px; }
    .compare-ranges dt { color: var(--muted); font-size: .85em; }
    .compare-ranges dd { margin: 2px 0 0; font-weight: 600; }
    @media (max-width: 575px) {
      .compare-table, .compare-table tbody, .compare-table tr { display: block; }
      .compare-table thead { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; }
      .compare-table tr { border-block-end: 1px solid var(--line); padding-block: 4px; }
      .compare-table tbody th { display: block; border: 0; }
      .compare-table td { display: flex; justify-content: space-between; gap: 8px; border: 0; }
      .compare-label { display: inline; }
    }
  `],
  template: `
    <h2 mat-dialog-title id="workflow-title">Comparar periodos</h2>
    <mat-dialog-content>
      @if (busy()) { <mat-progress-bar mode="indeterminate" aria-label="Procesando comparación" /> }
      <nx-error [message]="error()" />
      <div>
        <mat-button-toggle-group aria-label="Perspectiva de la comparación" [value]="corrected()" [disabled]="busy()" (change)="changePerspective($event.value)">
          <mat-button-toggle [value]="false">Original</mat-button-toggle>
          <mat-button-toggle [value]="true">Corregida</mat-button-toggle>
        </mat-button-toggle-group>
      </div>
      @if (corrected()) {
        <p class="hint">Las compensaciones se aplican al periodo original. El saldo conserva el cierre real. Para consultar los movimientos registrados, cambia a Original.</p>
      }
      @if (editing() || !report() && !busy()) {
      <p class="hint">Se aplican los filtros actuales a ambos periodos.</p>
      <form (ngSubmit)="compare(true)">
        <div class="workflow-grid" [attr.inert]="busy() ? '' : null">
          <nx-date-range id="compare-period-a" [form]="first" label="Periodo A" startLabel="Desde A" endLabel="Hasta A" />
          <nx-date-range [form]="second" label="Periodo B" startLabel="Desde B" endLabel="Hasta B" />
        </div>
        <button mat-flat-button type="submit" [disabled]="busy() || !periodsValid()">Comparar</button>
      </form>
      }
      @if (report(); as model) {
        <span class="hint" role="status">{{ model.perspective }}</span>
        @if (!editing()) {
          <dl class="compare-ranges" id="comparison-ranges" tabindex="-1" aria-label="Periodos comparados">
            <div><dt>Periodo A</dt><dd>{{ model.first }}</dd></div>
            <div><dt>Periodo B</dt><dd>{{ model.second }}</dd></div>
          </dl>
          <div class="workflow-actions">
            <button mat-button [disabled]="busy()" (click)="editPeriods()">Cambiar periodos</button>
            <span class="hint">Variación de A a B.</span>
          </div>
        }
        <table class="compare-table workflow-reveal">
          <thead><tr><th scope="col">Indicador</th><th scope="col">Periodo A</th><th scope="col">Periodo B</th><th scope="col">Diferencia</th><th scope="col">Variación</th></tr></thead>
          <tbody>
            @for (row of model.rows; track row.label) {
              <tr><th scope="row">{{ row.label }}</th>
                <td><span class="compare-label" aria-hidden="true">Periodo A</span>
                  @if (row.filter; as filter) {
                    <button mat-button [disabled]="busy()" (click)="detail(0, row, filter)" [attr.aria-label]="'Ver ' + row.label + ' del periodo A'">{{ money(row.first) }}</button>
                  } @else { {{ money(row.first) }} }
                </td>
                <td><span class="compare-label" aria-hidden="true">Periodo B</span>
                  @if (row.filter; as filter) {
                    <button mat-button [disabled]="busy()" (click)="detail(1, row, filter)" [attr.aria-label]="'Ver ' + row.label + ' del periodo B'">{{ money(row.second) }}</button>
                  } @else { {{ money(row.second) }} }
                </td>
                <td><span class="compare-label" aria-hidden="true">Diferencia</span>{{ money(row.difference) }}</td>
                <td><span class="compare-label" aria-hidden="true">Variación</span>{{ row.variation }}</td>
              </tr>
            }
          </tbody>
        </table>
        <div class="workflow-actions">
          <button mat-stroked-button [disabled]="busy()" (click)="export('pdf')">Guardar PDF</button>
          <button mat-stroked-button [disabled]="busy()" (click)="export('xlsx')">Exportar Excel</button>
          <button mat-button [disabled]="busy()" (click)="export('csv')">Exportar CSV</button>
        </div>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end"><button mat-button [disabled]="busy()" (click)="ref.close()">Cerrar</button></mat-dialog-actions>
  `,
})
export class ComparisonComponent {
  readonly ref = inject(MatDialogRef<ComparisonComponent, Query>);
  readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly security = inject(BookSecurity);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly session = currentBookSession();
  private readonly filter = this.store.query();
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
  private readonly initialRanges = comparisonRanges(this.filter, this.store.book()?.settings?.opening_date);
  readonly first = dateRangeForm(...this.initialRanges[0]);
  readonly second = dateRangeForm(...this.initialRanges[1]);

  constructor() {
    merge(this.first.valueChanges, this.second.valueChanges)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.report.set(null));
    this.destroy.onDestroy(() => this.abort.abort());
    void this.compare();
  }

  private active() { return !this.destroy.destroyed && currentBookSession() === this.session; }

  private async run(task: () => Promise<void>) {
    if (this.busy() || !this.active()) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set("");
    try { await task(); }
    catch (error) { if (this.active()) this.error.set(errorText(error)); }
    finally { this.busy.set(false); this.ref.disableClose = false; }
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
    this.editing.set(true);
    this.focus("#compare-period-a input");
  }
  private focus(selector: string) {
    afterNextRender(() => {
      if (this.active()) this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
    }, { injector: this.injector });
  }
  compare(manual = false) {
    if (!this.periodsValid()) {
      this.editing.set(true);
      return;
    }
    return this.run(async () => {
      this.report.set(null);
      const periods = await call<[ComparisonPeriod, ComparisonPeriod]>("compare_periods", {
        filters: this.corrected() ? { ...this.filter, corrected: true } : this.filter, first: this.range(this.first), second: this.range(this.second),
      });
      if (this.active()) {
        this.report.set(comparisonDocument(periods, this.store.book()?.settings?.business ?? ""));
        this.editing.set(false);
        if (manual) this.focus("#comparison-ranges");
      }
    });
  }

  detail(index: number, row: ComparisonRow, patch: Partial<Query>) {
    const [from, to] = this.range(index === 0 ? this.first : this.second);
    const query = row.showBalanceHistory
      ? { ...emptyQuery(), from: this.store.book()?.settings?.opening_date ?? "", to }
      : { ...this.filter, ...patch, include_voided: false, show_empty: false, from, to };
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
        const choice = await firstValueFrom(this.dialogs.open<PdfExportDialogComponent, PdfExportDialogData, PdfExportChoice>(
          PdfExportDialogComponent, { data: { protected: protectedBook }, ariaLabelledBy: "pdf-export-title" },
        ).afterClosed());
        if (!choice || choice.kind === "print") return;
        if (choice.kind === "protected") password = choice.password;
      } else if (protectedBook) {
        const confirmed = await firstValueFrom(this.dialogs.open(ConfirmComponent, { data: {
          title: "¿Guardar un informe sin cifrar?",
          message: "El archivo se guardará fuera del libro y podrá abrirse sin su contraseña.", action: "Continuar",
        } }).afterClosed());
        if (!confirmed) return;
      }
      if (!this.active()) return;
      const bytes = await renderReport({ comparison, format }, this.abort.signal);
      try {
        if (!this.active()) return;
        const filename = "Nexora-Comparacion-" + today() + "." + format;
        if (password !== undefined) await savePdfWithPassword(filename, bytes, password, this.session);
        else await saveFile(filename, bytes, this.session);
      } finally { bytes.fill(0); }
    });
  }
}
