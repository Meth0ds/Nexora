import { MatInputModule } from "@angular/material/input";
import { previewOnly } from "./api";
import { ReportProfiles } from "./report-profiles";
import { MatExpansionModule } from "@angular/material/expansion";
import { MatRadioModule } from "@angular/material/radio";
import { MatSelectModule } from "@angular/material/select";
import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatButtonModule } from "@angular/material/button";
import {
  Component,
  ChangeDetectionStrategy,
  computed,
  inject,
  signal,
  OnDestroy,
} from "@angular/core";
import { ReactiveFormsModule } from "@angular/forms";
import { MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { DomSanitizer } from "@angular/platform-browser";
import { Icon, ErrorMessage } from "./ui";
import { BookService } from "./book.service";
import { ReportsService, reportLabels } from "./reports.service";
import { LicensingService } from "./licensing.service";
import { ReportExport } from "./report-export";
import { ReportGeneration } from "./report-generation";
import { ReportPreferences, type ReportScope } from "./report-preferences";
import { ReportPreviewComponent } from "./report-preview.component";
import { ReportSession } from "./report-session";
import { dateLabel } from "./money";
import { reportOpeningCash, type ReportKind } from "./report-model";

@Component({
  standalone: true,
  host: { class: "report-panel" },
  imports: [
    MatButtonModule,
    MatInputModule,
    MatButtonToggleModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatProgressBarModule,
    MatTooltipModule,
    MatMenuModule,
    MatRadioModule,
    MatSelectModule,
    MatExpansionModule,
    ReactiveFormsModule,
    Icon,
    ErrorMessage,
    ReportPreviewComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./reports.component.scss",
  templateUrl: "./reports.component.html",
})
export class ReportsComponent implements OnDestroy {
  private readonly store = inject(BookService);
  private readonly service = inject(ReportsService);
  private readonly ref = inject(MatDialogRef<ReportsComponent>);
  private readonly snack = inject(MatSnackBar);
  private readonly licensing = inject(LicensingService);
  protected readonly data = inject<{
    scope: ReportScope;
    filters?: string[];
    day?: boolean;
  }>(MAT_DIALOG_DATA);
  private readonly query = {
    ...this.store.query(),
    boxes: [...this.store.query().boxes],
  };
  private readonly nativeSelection = this.store.nativeSelection();
  private readonly selectedOutside = this.store.selectedOutside();
  readonly selectedCount = this.store.selectedCount();
  readonly labels = reportLabels;
  readonly kinds = Object.keys(reportLabels) as ReportKind[];
  readonly hints: Record<ReportKind, string> = {
    detailed: "Cada movimiento, uno a uno",
    daily: "Los totales de cada día",
    monthly: "Los totales de cada mes",
    boxes: "Lo recaudado en cada caja",
    outgoing: "Solo el dinero que sale",
    income: "Solo el dinero que entra",
    custom: "Una lista, sin los saldos",
  };
  /** What each document looks like from afar. */
  readonly sketches: Record<ReportKind, string> = {
    detailed: "M6 14h18M6 18h18M6 22h18M6 26h18M6 30h18",
    daily: "M6 14h7M18 14h6M6 20h7M18 20h6M6 26h7M18 26h6M6 32h7M18 32h6",
    monthly: "M7 31v-6M12 31v-11M17 31v-8M22 31v-15",
    boxes: "M6 14h8v7H6ZM17 14h7v7h-7ZM6 25h8v7H6ZM17 25h7v7h-7Z",
    outgoing: "M15 31V16M9.5 21.5 15 16l5.5 5.5",
    income: "M15 15v15M9.5 24.5 15 30l5.5-5.5",
    custom: "M6 16l2 2 3-4M15 16h9M6 24l2 2 3-4M15 24h9M6 32h5M15 32h9",
  };
  readonly mobileSection = signal<"options" | "preview">("options");
  readonly session = new ReportSession(this.service, inject(DomSanitizer));
  private readonly preferences = new ReportPreferences(
    this.data.scope,
    this.session,
  );
  readonly form = this.preferences.form;
  readonly previewOnly = previewOnly;
  readonly profiles = new ReportProfiles(
    this.preferences,
    this.session,
    () =>
      previewOnly ||
      this.licensing.readOnly() ||
      this.store.refreshRequired() ||
      this.store.backupBlocked(),
  );
  readonly deleting = signal(false);
  readonly report = this.session.report;
  readonly generation = new ReportGeneration(
    this.session,
    this.service,
    this.preferences,
    {
      query: this.query,
      selected: Array.from(this.store.selected()),
      selectionVersion: this.nativeSelection?.version,
      paged: !!this.store.ledgerPage() && this.store.movementCount() >= 1_000,
      scopeText: () => this.scopeText(),
    },
  );
  readonly exports = new ReportExport(this.session, this.generation);

  get activeFilters() {
    const scope = this.report()?.options.scope;
    const isSelection = scope
      ? scope.startsWith("Movimientos seleccionados")
      : this.form.controls.scope.value === "selection";
    return isSelection ? [] : (this.data.filters ?? []);
  }
  readonly openingCash = computed(() => {
    const report = this.report();
    return report ? reportOpeningCash(report.snapshot, report.options) : null;
  });
  readonly reportDates = computed(() => {
    const report = this.report();
    const first = report?.pages?.first_date;
    const last = report?.pages?.last_date;
    if (first && last)
      return first === last
        ? dateLabel(first)
        : dateLabel(first) + " — " + dateLabel(last);
    const entries = report?.snapshot.entries ?? [];
    if (!entries.length) return "Sin movimientos en este alcance";
    let from = entries[0].date;
    let to = from;
    for (const { date } of entries) {
      if (date < from) from = date;
      if (date > to) to = date;
    }
    return from === to
      ? dateLabel(from)
      : dateLabel(from) + " — " + dateLabel(to);
  });
  readonly reportOutsideCount = computed(() => {
    const report = this.report();
    if (report?.pages)
      return report.pages.count === this.nativeSelection?.total
        ? this.nativeSelection.outside
        : 0;
    return (
      report?.snapshot.entries.filter(({ id }) => this.selectedOutside.has(id))
        .length ?? 0
    );
  });
  scopeText() {
    const q = this.query;
    if (this.form.controls.scope.value === "selection")
      return this.selectedCount === 1
        ? "Movimientos seleccionados · 1 registro seleccionado"
        : `Movimientos seleccionados · ${this.selectedCount} registros seleccionados`;
    if (this.data.day)
      return `Consulta de la jornada · ${dateLabel(q.from, {
        day: "numeric",
        month: "long",
        year: "numeric",
      })}`;
    return `Consulta completa · ${q.from ? dateLabel(q.from) : "Inicio del libro"} — ${q.to ? dateLabel(q.to) : "Último movimiento"}`;
  }

  constructor() {
    this.ref.beforeClosed().subscribe(() => this.dispose());
    this.ref.keydownEvents().subscribe((event) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        void this.close();
      }
    });
    void this.generation.initialize();
  }

  async close() {
    if (
      this.session.exporting() ||
      this.session.closing() ||
      this.profiles.saving()
    )
      return;
    const warning = await this.preferences.save(this.licensing.readOnly());
    if (!this.session.active) return;
    if (warning) this.snack.open(warning, "Cerrar", { duration: 6000 });
    this.ref.close();
  }

  ngOnDestroy() {
    this.dispose();
  }

  private dispose() {
    this.generation.dispose();
    this.exports.dispose();
    this.session.dispose();
  }
}
