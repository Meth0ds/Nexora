import { MatExpansionModule } from "@angular/material/expansion";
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
import { ReactiveFormsModule, FormControl, FormGroup } from "@angular/forms";
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from "@angular/material/dialog";
import type { MatButton, MatIconButton } from "@angular/material/button";
import { MatSnackBar } from "@angular/material/snack-bar";
import { DomSanitizer, SafeResourceUrl } from "@angular/platform-browser";
import { Icon, ErrorMessage } from "./ui";
import { BookService, errorText, hasMovementFilters } from "./book.service";
import {
  ReportsService,
  reportLabels,
  PreparedReport,
} from "./reports.service";
import { api, call, currentBookSession, desktop, previewOnly } from "./api";
import { BookSecurity } from "./book-security.service";
import { LicensingService } from "./licensing.service";
import { ConfirmComponent } from "./confirm.component";
import {
  PdfExportDialogComponent,
  type PdfExportChoice,
  type PdfExportDialogData,
} from "./pdf-export-dialog.component";
import { ReportPreviewComponent } from "./report-preview.component";
import { firstValueFrom } from "rxjs";
import { dateLabel } from "./money";
import { reportOpeningCash, type ReportKind, type ReportOptions } from "./report-model";

const preferenceFields = ["kind", "paper", "landscape", "corporate", "notes", "breakdown"] as const;

@Component({
  standalone: true,
  host: { class: "report-panel" },
  imports: [
    MatButtonModule,
    MatButtonToggleModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatProgressBarModule,
    MatTooltipModule,
    MatMenuModule,
    MatSelectModule,
    MatExpansionModule,
    ReactiveFormsModule,
    Icon,
    ErrorMessage,
    ReportPreviewComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./reports.component.scss",
  template: ` <header class="panel-header">
      <div>
        <h2 id="report-title">Preparar informe</h2>
        @if (closing()) {
          <p class="preview-state" role="status">Guardando preferencias…</p>
        }
      </div>
      <button
        mat-icon-button
        aria-label="Cerrar ventana"
        disabledInteractive
        [disabled]="exporting() || closing()"
        (click)="close()"
      >
        <nx-icon name="close" />
      </button>
    </header>
    <div class="report-context" aria-live="polite">
      @if (report(); as r) {
        <strong>{{ labels[r.options.kind] }}</strong>
        @if (r.options.scope.startsWith("Movimientos seleccionados")) {
          <p class="report-summary">
            {{ r.pages?.count ?? r.snapshot.entries.length }} de {{ selectedCount }} movimientos seleccionados
          </p>
          <span class="report-dates">
            {{ reportDates() }}
            @if (reportOutsideCount(); as outside) {
              · {{ outside }} fuera de la consulta actual
            }
          </span>
        } @else {
          <p class="report-summary">
            {{ r.options.scope }} · {{ r.pages?.count ?? r.snapshot.entries.length }}
            {{ (r.pages?.count ?? r.snapshot.entries.length) === 1 ? "movimiento" : "movimientos" }}
          </p>
        }
      } @else {
        <strong>{{ labels[form.controls.kind.value] }}</strong>
        <p class="report-summary">{{ scopeText() }}</p>
      }
      @if (activeFilters.length) {
        <details class="report-filters">
          <summary>
            {{ activeFilters.length }}
            {{
              activeFilters.length === 1 ? "filtro activo" : "filtros activos"
            }}
          </summary>
          <ul>
            @for (filter of activeFilters; track $index) {
              <li>{{ filter }}</li>
            }
          </ul>
        </details>
      }
      @if (openingCash(); as opening) {
        <p class="report-opening-note">{{ opening.description }}</p>
      }
      @if (changed() && !busy() && !previewBusy()) {
        <p class="preview-state">
          {{
            error()
              ? "Genera de nuevo la vista previa para continuar."
              : "Las opciones han cambiado. Actualizando la vista previa…"
          }}
        </p>
      }
    </div>
    @if (error()) {
      <nx-error
        class="report-error"
        tabindex="0"
        role="region"
        aria-label="Error del informe"
        [message]="error()"
        [heading]="errorTitle()"
      />
    }
    <div class="report-mobile-tabs">
      <mat-button-toggle-group
        class="view-switch"
        aria-label="Vista del informe"
        [value]="mobileSection()"
        (change)="mobileSection.set($event.value)"
      >
        <mat-button-toggle value="options">Opciones</mat-button-toggle>
        <mat-button-toggle value="preview">Vista previa</mat-button-toggle>
      </mat-button-toggle-group>
    </div>
    <div
      class="report-layout"
      [class.show-options]="mobileSection() === 'options'"
      [class.show-preview]="mobileSection() === 'preview'"
    >
      <aside class="report-options">
        <form [formGroup]="form" (ngSubmit)="generate()" [attr.inert]="closing() ? '' : null">
          <h3>¿Qué quieres incluir?</h3>
          <mat-form-field appearance="outline" subscriptSizing="dynamic"
            ><mat-label>Contenido</mat-label
            ><mat-select formControlName="scope"
              ><mat-option value="query">{{ data.day ? "Movimientos de la jornada" : "Consulta completa" }}</mat-option
              ><mat-option value="selection" [disabled]="!selectedCount"
                >Movimientos seleccionados ({{ selectedCount }})</mat-option
              ></mat-select
            ></mat-form-field
          ><mat-form-field appearance="outline" subscriptSizing="dynamic"
            ><mat-label>Tipo de informe</mat-label
            ><mat-select formControlName="kind">
              @for (k of kinds; track k) {
                <mat-option [value]="k">{{ labels[k] }}</mat-option>
              }
            </mat-select></mat-form-field
          >
          <mat-expansion-panel
            ><mat-expansion-panel-header
              ><mat-panel-title
                >Presentación y detalle</mat-panel-title
              ></mat-expansion-panel-header
            ><mat-form-field appearance="outline" subscriptSizing="dynamic"
              ><mat-label>Papel</mat-label
              ><mat-select formControlName="paper"
                ><mat-option value="A4">A4</mat-option
                ><mat-option value="A3">A3</mat-option></mat-select
              ></mat-form-field
            ><mat-checkbox formControlName="landscape"
              >Orientación horizontal</mat-checkbox
            ><mat-checkbox formControlName="notes"
              >Mostrar observaciones</mat-checkbox
            ><mat-checkbox formControlName="breakdown"
              >Mostrar desglose por caja</mat-checkbox
            ></mat-expansion-panel
          ><button
            mat-stroked-button
            class="generate-report"
            [disabled]="busy() || exporting()"
          >
            {{
              busy()
                ? "Preparando…"
                : report()
                  ? "Actualizar vista previa"
                  : "Generar vista previa"
            }}
          </button>
        </form>
      </aside>
      <section class="report-preview">
        @if (busy() || previewBusy() || exporting() || (changed() && !error())) {
          <mat-progress-bar mode="indeterminate"
            [attr.aria-label]="exporting() ? 'Procesando el archivo' : 'Preparando el informe'" />
        }
        @if (report(); as r) {
          @if (r.options.partial) {
            <p class="pending-note">
              Informe parcial. Sus totales no representan el efectivo disponible
              y se omite la cadena de saldos.
            </p>
          }
          @if (r.blob; as blob) {
            @if (safeUrl(); as url) {
              <nx-report-preview [blob]="blob" [systemUrl]="url" />
            }
          } @else {
            <p class="report-preview-status" role="status">
              {{
                previewBusy()
                  ? "Preparando vista previa PDF… Puedes exportar los datos."
                  : "Puedes exportar los datos en Excel o CSV."
              }}
            </p>
          }
        } @else {
          <div class="empty-state">
            <nx-icon name="file" />
            <h3>
              {{
                busy()
                  ? "Preparando tu documento…"
                  : "Elige el contenido de tu informe"
              }}
            </h3>
            <p>Podrás revisar el mismo PDF que se imprimirá o guardará.</p>
          </div>
        }
      </section>
    </div>
    <div class="report-actions" role="group" aria-label="Acciones del informe" [attr.inert]="closing() ? '' : null">
      <button
        #printButton mat-button class="print-action" disabledInteractive
        [disabled]="!report()?.blob || busy() || exporting() || changed()"
        (click)="exportFile('print', printButton)"
      >
        <nx-icon name="print" /> Imprimir</button
      ><button
        #savePdf mat-flat-button disabledInteractive
        [disabled]="!report()?.blob || busy() || exporting() || changed()"
        (click)="exportFile('pdf', savePdf)"
      >
        Guardar PDF</button
      ><button matButton="tonal"
        [disabled]="!report() || busy() || exporting() || changed()"
        (click)="exportFile('xlsx')">Exportar Excel</button>
      <button mat-button class="csv-action"
        [disabled]="!report() || busy() || exporting() || changed()"
        (click)="exportFile('csv')">Exportar CSV</button>
      <button #moreActions mat-icon-button class="more-exports" [matMenuTriggerFor]="exportsMenu"
        aria-label="Más acciones del informe" matTooltip="Más acciones del informe">
        <nx-icon name="more" />
      </button>
      <mat-menu #exportsMenu="matMenu">
        <button mat-menu-item [disabled]="!report()?.blob || busy() || exporting() || changed()" (click)="exportFile('print', moreActions)">Imprimir</button>
        <button mat-menu-item [disabled]="!report() || busy() || exporting() || changed()" (click)="exportFile('csv')">Exportar CSV</button>
      </mat-menu>
      @if (canCancelExport()) {
        <button mat-button type="button" class="cancel-export" (click)="cancelExport()">
          Cancelar exportación
        </button>
      }
    </div>`,
})
export class ReportsComponent implements OnDestroy {
  store = inject(BookService);
  service = inject(ReportsService);
  ref = inject(MatDialogRef<ReportsComponent>);
  snack = inject(MatSnackBar);
  sanitizer = inject(DomSanitizer);
  selected = Array.from(this.store.selected());
  readonly selectedCount = this.store.selectedCount();
  private readonly nativeSelection = this.store.nativeSelection();

  private readonly selectedOutside = this.store.selectedOutside();
  protected data = inject<{ scope: "query" | "selection"; filters?: string[]; day?: boolean }>(
    MAT_DIALOG_DATA,
  );
  private initialScope = this.data.scope;
  get activeFilters() {
    const scope = this.report()?.options.scope;
    const isSelection = scope
      ? scope.startsWith("Movimientos seleccionados")
      : this.form.controls.scope.value === "selection";
    return isSelection ? [] : (this.data.filters ?? []);
  }
  query = { ...this.store.query(), boxes: [...this.store.query().boxes] };
  labels = reportLabels;
  kinds = Object.keys(reportLabels) as ReportKind[];
  mobileSection = signal<"options" | "preview">("options");
  busy = signal(false);
  previewBusy = signal(false);
  exporting = signal(false);
  error = signal("");
  errorTitle = signal("No se ha preparado el informe");
  report = signal<PreparedReport | null>(null);
  readonly openingCash = computed(() => {
    const report = this.report();
    return report ? reportOpeningCash(report.snapshot, report.options) : null;
  });
  safeUrl = signal<SafeResourceUrl | null>(null);
  changed = signal(false);
  url = "";
  generation = 0;
  form = new FormGroup({
    scope: new FormControl(this.initialScope, {
      nonNullable: true,
    }),
    kind: new FormControl<ReportKind>(
      this.initialScope === "selection" ? "custom" : "detailed",
      { nonNullable: true },
    ),
    paper: new FormControl<"A4" | "A3">("A4", { nonNullable: true }),
    landscape: new FormControl(false, { nonNullable: true }),
    corporate: new FormControl(true, { nonNullable: true }),
    notes: new FormControl(false, { nonNullable: true }),
    breakdown: new FormControl(false, { nonNullable: true }),
  });
  private timer?: ReturnType<typeof setTimeout>;
  private rendering = false;
  private pdfAbort?: AbortController;
  private exportAbort?: AbortController;
  readonly canCancelExport = signal(false);
  private queued = false;
  private disposed = false;
  private readonly session = currentBookSession();
  private readonly licensing = inject(LicensingService);
  readonly closing = signal(false);
  private sub = this.form.valueChanges.subscribe(() => {
    this.changed.set(true);
    ++this.generation;
    this.pdfAbort?.abort();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.generate(), 500);
  });
  constructor() {
    this.ref.beforeClosed().subscribe(() => this.dispose());
    this.ref.keydownEvents().subscribe((event) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        void this.close();
      }
    });
    void this.initialize();
  }
  private sessionCurrent(): boolean {
    return !this.disposed && this.session === currentBookSession();
  }
  async initialize() {
    try {
      const p = await call<Partial<ReportOptions> | null>("report_preferences");
      if (p && this.sessionCurrent() && !this.closing()) {
        const available = {
          ...p,
          kind: this.initialScope === "query" && p.kind && this.kinds.includes(p.kind) ? p.kind : undefined,
          paper: p.paper === "A4" || p.paper === "A3" ? p.paper : undefined,
        };
        const updates = preferenceFields.filter((field) =>
          !this.form.controls[field].dirty && available[field] !== undefined &&
          available[field] !== this.form.controls[field].value,
        );
        if (updates.length)
          this.form.patchValue(Object.fromEntries(updates.map((field) => [field, available[field]])));
      }
    } catch {
      /* preferences are optional */
    }
    await this.generate();
  }
  readonly reportDates = computed(() => {
    const report = this.report();
    const first = report?.pages?.first_date;
    const last = report?.pages?.last_date;
    if (first && last) return first === last ? dateLabel(first) : dateLabel(first) + " — " + dateLabel(last);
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
  readonly reportOutsideCount = computed(
    () => {
      const report = this.report();
      if (report?.pages) return report.pages.count === this.nativeSelection?.total ? this.nativeSelection.outside : 0;
      return report?.snapshot.entries.filter(({ id }) => this.selectedOutside.has(id)).length ?? 0;
    },
  );
  scopeText() {
    const q = this.query;
    if (this.form.controls.scope.value === "selection")
      return `Movimientos seleccionados · ${this.selectedCount} registros seleccionados`;
    if (this.data.day)
      return `Consulta de la jornada · ${dateLabel(q.from, {
        day: "numeric", month: "long", year: "numeric",
      })}`;
    return `Consulta completa · ${q.from ? dateLabel(q.from) : "Inicio del libro"} — ${q.to ? dateLabel(q.to) : "Último movimiento"}`;
  }
  async generate() {
    if (!this.sessionCurrent() || this.closing()) return;
    if (this.exporting()) {
      this.queued = true;
      return;
    }
    clearTimeout(this.timer);
    if (this.rendering) {
      this.queued = true;
      return;
    }
    this.rendering = true;
    const id = ++this.generation;
    this.busy.set(true);
    this.releaseUrl();
    this.safeUrl.set(null);
    void this.service.release(this.report()).catch(() => undefined);
    this.report.set(null);
    this.errorTitle.set("No se ha preparado el informe");
    this.error.set("");
    const controller = new AbortController();
    this.pdfAbort = controller;
    let generatingPdf = false;
    try {
      const v = this.form.getRawValue();
      const q = this.query;
      const boxIds = q.attributed_box ? [q.attributed_box] : q.boxes;
      const options: ReportOptions = {
        kind: v.kind,
        paper: v.paper,
        landscape: v.landscape,
        corporate: v.corporate,
        notes: v.notes,
        breakdown: v.breakdown,
        scope: this.scopeText(),
        ...(v.scope === "query" && boxIds.length ? { boxIds } : {}),
        partial:
          v.scope === "selection" ||
          hasMovementFilters(q) ||
          ["boxes", "outgoing", "income", "custom"].includes(v.kind),
      };
      const r = await this.service.prepare(
        q,
        v.scope === "selection" ? this.selected : null,
        options,
        !!this.store.ledgerPage() && this.store.movementCount() >= 1_000,
        controller.signal,
        v.scope === "selection" ? this.nativeSelection?.version : undefined,
      );
      if (id !== this.generation || !this.sessionCurrent()) {
        if (this.sessionCurrent()) await this.service.release(r);
        return;
      }
      this.report.set(r);
      this.busy.set(false);
      this.changed.set(
        JSON.stringify(v) !== JSON.stringify(this.form.getRawValue()),
      );
      this.previewBusy.set(true);
      generatingPdf = true;
      const blob = await this.service.pdf(r, controller.signal);
      if (id !== this.generation || !this.sessionCurrent()) return;
      this.url = URL.createObjectURL(blob);
      this.safeUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.url));
      this.report.set({ ...r, blob });
    } catch (e) {
      if (id === this.generation && this.sessionCurrent()) {
        if (generatingPdf)
          this.errorTitle.set("No se ha preparado la vista previa PDF");
        this.error.set(errorText(e));
      }
    } finally {
      this.rendering = false;
      this.busy.set(false);
      this.previewBusy.set(false);
      if (this.queued && this.sessionCurrent()) {
        this.queued = false;
        void this.generate();
      }
    }
  }
  private readonly security = inject(BookSecurity);
  private readonly dialogs = inject(MatDialog);

  private async confirmUnencryptedExport() {
    return firstValueFrom(this.dialogs.open(ConfirmComponent, {
      data: {
        title: "¿Guardar un informe sin cifrar?",
        message: "El archivo exportado se podrá abrir sin la contraseña del libro. Elige una carpeta en la que puedas protegerlo.",
        action: "Continuar",
      },
      width: "460px", maxWidth: "calc(100vw - 24px)",
    }).afterClosed());
  }

  private choosePdfAction(data: PdfExportDialogData) {
    return firstValueFrom(
      this.dialogs
        .open<PdfExportDialogComponent, PdfExportDialogData, PdfExportChoice>(
          PdfExportDialogComponent,
          {
            data,
            width: "500px",
            maxWidth: "calc(100vw - 24px)",
            maxHeight: "calc(100dvh - 24px)",
            ariaLabelledBy: "pdf-export-title",
            autoFocus: data.printing ? "#pdf-print-cancel" : "#pdf-primary",
            delayFocusTrap: false,
            restoreFocus: false,
          },
        )
        .afterClosed(),
    );
  }

  async exportFile(type: "pdf" | "csv" | "xlsx" | "print", trigger?: MatButton | MatIconButton) {
    const r = this.report();
    if (
      !r ||
      !this.sessionCurrent() ||
      this.closing() ||
      this.busy() ||
      this.exporting() ||
      this.changed() ||
      ((type === "pdf" || type === "print") && !r.blob)
    )
      return;
    this.exporting.set(true);
    const session = this.session;
    const controller = new AbortController();
    this.exportAbort = controller;
    this.errorTitle.set(
      type === "print"
        ? "No se ha enviado el documento a la impresora"
        : "No se ha guardado el archivo",
    );
    this.error.set("");
    try {
      const protectedBook = this.security.state()?.protected === true;
      let pdfPassword: string | undefined;
      if (desktop && (type === "pdf" || (type === "print" && protectedBook))) {
        const choice = await this.choosePdfAction({
          protected: protectedBook,
          printing: type === "print",
        });
        if (!choice) return;
        if (choice.kind === "protected") {
          pdfPassword = choice.password;
          type = "pdf";
          this.errorTitle.set("No se ha guardado el archivo");
        }
      } else if (type !== "print" && protectedBook && !(await this.confirmUnencryptedExport())) {
        return;
      }
      if (!this.sessionCurrent()) return;
      if (type === "print") {
        const printed = await this.service.print(r, this.url, session, controller.signal);
        if (printed && this.sessionCurrent())
          this.snack.open("Trabajo de impresión enviado.", "", { duration: 4000 });
        return;
      }
      this.canCancelExport.set(type !== "pdf");
      if (
        (await this.service.export(
          r,
          type,
          controller.signal,
          () => this.canCancelExport.set(false),
          session,
          pdfPassword,
        )) &&
        this.sessionCurrent()
      )
        this.snack.open(
          pdfPassword === undefined
            ? `Archivo ${type.toUpperCase()} guardado.`
            : "PDF guardado con contraseña.",
          "",
          { duration: 3500 },
        );
    } catch (e) {
      if (!controller.signal.aborted && this.sessionCurrent())
        this.error.set(errorText(e));
    } finally {
      this.exportAbort = undefined;
      this.canCancelExport.set(false);
      this.exporting.set(false);
      if (trigger && this.dialogs.openDialogs.at(-1) === this.ref) {
        const focused = document.activeElement;
        if (focused === document.body || focused?.id === this.ref.id) {
          trigger.focus(undefined, { preventScroll: true });
        }
      }
      if (this.queued && this.sessionCurrent()) {
        this.queued = false;
        void this.generate();
      }
    }
  }
  cancelExport() {
    if (this.canCancelExport()) {
      this.canCancelExport.set(false);
      this.exportAbort?.abort();
    }
  }
  async close() {
    if (this.exporting() || this.closing()) return;
    const changed = preferenceFields.filter((field) => this.form.controls[field].dirty);
    if (!changed.length || !this.sessionCurrent() || previewOnly) {
      this.ref.close();
      return;
    }
    if (this.licensing.readOnly()) {
      this.snack.open("Las preferencias del informe no se guardaron. El libro está en solo lectura.", "Cerrar", { duration: 6000 });
      this.ref.close();
      return;
    }
    this.closing.set(true);
    const preferences = Object.fromEntries(changed.map((field) => [field, this.form.controls[field].value]));
    try {
      await api.mutate({ type: "save_report_preferences", preferences });
    } catch {
      if (this.sessionCurrent())
        this.snack.open("No se han guardado las preferencias del informe.", "Cerrar", { duration: 6000 });
    }
    if (!this.disposed) this.ref.close();
  }
  releaseUrl() {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = "";
  }
  ngOnDestroy() {
    if (this.sessionCurrent()) void this.service.release(this.report()).catch(() => undefined);
    this.dispose();
  }
  private dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    ++this.generation;
    this.pdfAbort?.abort();
    this.exportAbort?.abort();
    this.report.set(null);
    this.safeUrl.set(null);
    this.releaseUrl();
    this.sub.unsubscribe();
  }
}
