import {
  Component,
  ChangeDetectionStrategy,
  computed,
  inject,
  signal,
  OnDestroy,
} from "@angular/core";
import { FormControl, FormGroup } from "@angular/forms";
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { DomSanitizer, SafeResourceUrl } from "@angular/platform-browser";
import { UI, Icon, ErrorMessage } from "./ui";
import { BookService, errorText, hasMovementFilters } from "./book.service";
import {
  ReportsService,
  reportLabels,
  PreparedReport,
} from "./reports.service";
import { api, call, currentBookSession, desktop } from "./api";
import { BookSecurity } from "./book-security.service";
import { ConfirmComponent } from "./confirm.component";
import { PdfExportDialogComponent } from "./pdf-export-dialog.component";
import { firstValueFrom } from "rxjs";
import { dateLabel } from "./money";
import type { ReportKind, ReportOptions } from "./report-model";
@Component({
  standalone: true,
  host: { class: "report-panel" },
  imports: [...UI, Icon, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./reports.component.scss",
  template: ` <header class="panel-header">
      <div>
        <h2 id="report-title">Preparar informe</h2>
      </div>
      <button
        mat-icon-button
        aria-label="Cerrar ventana"
        matTooltip="Cerrar ventana"
        [disabled]="exporting()"
        (click)="close()"
      >
        <nx-icon name="close" />
      </button>
    </header>
    <div class="report-context" aria-live="polite">
      @if (report(); as r) {
        <strong>{{ labels[r.options.kind] }}</strong>
        <p class="report-summary">
          {{ r.options.scope }} · {{ r.snapshot.entries.length }}
          {{ r.snapshot.entries.length === 1 ? "movimiento" : "movimientos" }}
          @if (
            r.options.scope.startsWith("Movimientos seleccionados") &&
            r.snapshot.entries.length !== selected.length
          ) {
            · {{ r.snapshot.entries.length }} de {{ selected.length }} registros
            incluidos según el tipo de informe
          }
        </p>
        @if (r.options.scope.startsWith("Movimientos seleccionados")) {
          <span class="report-dates">{{ reportDates() }}</span>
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
        <form [formGroup]="form" (ngSubmit)="generate()">
          <h3>¿Qué quieres incluir?</h3>
          <mat-form-field appearance="outline"
            ><mat-label>Contenido</mat-label
            ><mat-select formControlName="scope"
              ><mat-option value="query">Consulta completa</mat-option
              ><mat-option value="selection" [disabled]="!selected.length"
                >Movimientos seleccionados ({{ selected.length }})</mat-option
              ></mat-select
            ></mat-form-field
          ><mat-form-field appearance="outline"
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
            ><mat-form-field appearance="outline"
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
            mat-flat-button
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
        @if (busy() || previewBusy() || exporting()) {
          <mat-progress-bar mode="indeterminate" />
        }
        @if (report(); as r) {
          @if (r.options.partial) {
            <p class="pending-note">
              Informe parcial. Sus totales no representan el efectivo disponible
              y se omite la cadena de saldos.
            </p>
          }
          @if (safeUrl()) {
            <iframe
              [src]="safeUrl()"
              title="Vista previa del informe PDF"
            ></iframe>
          } @else {
            <p role="status">
              {{
                previewBusy()
                  ? "Preparando vista previa PDF… Puedes exportar los datos."
                  : "La instantánea está disponible para exportar datos."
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
    <div class="report-actions" role="group" aria-label="Acciones del informe">
      <button
        mat-button class="print-action"
        [disabled]="!report()?.blob || busy() || exporting() || changed()"
        (click)="print()"
      >
        <nx-icon name="print" /> Imprimir</button
      ><button
        mat-flat-button
        [disabled]="!report()?.blob || busy() || exporting() || changed()"
        (click)="exportFile('pdf')"
      >
        Guardar PDF</button
      ><button matButton="tonal"
        [disabled]="!report() || busy() || exporting() || changed()"
        (click)="exportFile('xlsx')">Exportar Excel</button>
      <button mat-button class="csv-action"
        [disabled]="!report() || busy() || exporting() || changed()"
        (click)="exportFile('csv')">Exportar CSV</button>
      <button mat-icon-button class="more-exports" [matMenuTriggerFor]="exportsMenu"
        aria-label="Más acciones del informe" matTooltip="Más acciones del informe">
        <nx-icon name="more" />
      </button>
      <mat-menu #exportsMenu="matMenu">
        <button mat-menu-item [disabled]="!report()?.blob || busy() || exporting() || changed()" (click)="print()">Imprimir</button>
        <button mat-menu-item [disabled]="!report() || busy() || exporting() || changed()" (click)="exportFile('csv')">Exportar CSV</button>
      </mat-menu>
      @if (canCancelExport()) {
        <button mat-button type="button" (click)="cancelExport()">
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
  private data = inject<{ scope: "query" | "selection"; filters?: string[] }>(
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
  private destroyed = false;
  private closing = false;
  private sub = this.form.valueChanges.subscribe(() => {
    this.changed.set(true);
    ++this.generation;
    this.pdfAbort?.abort();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.generate(), 500);
  });
  constructor() {
    this.ref.keydownEvents().subscribe((event) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        void this.close();
      }
    });
    void this.initialize();
  }
  async initialize() {
    try {
      const p = await call<Partial<ReportOptions> | null>("report_preferences");
      if (p && !this.destroyed && this.form.pristine) {
        const { kind, paper, landscape, corporate, notes, breakdown } = p;
        this.form.patchValue(
          {
            ...(this.initialScope === "query" && kind && this.kinds.includes(kind)
              ? { kind }
              : {}),
            ...(paper ? { paper } : {}),
            ...(landscape !== undefined ? { landscape } : {}),
            ...(corporate !== undefined ? { corporate } : {}),
            ...(notes !== undefined ? { notes } : {}),
            ...(breakdown !== undefined ? { breakdown } : {}),
          },
          { emitEvent: false },
        );
      }
    } catch {
      /* preferences are optional */
    }
    if (!this.destroyed) await this.generate();
  }
  readonly reportDates = computed(() => {
    const entries = this.report()?.snapshot.entries ?? [];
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
  scopeText() {
    const q = this.query;
    return this.form.controls.scope.value === "selection"
      ? `Movimientos seleccionados · ${this.selected.length} registros seleccionados`
      : `Consulta completa · ${q.from ? dateLabel(q.from) : "Inicio del libro"} — ${q.to ? dateLabel(q.to) : "Último movimiento"}`;
  }
  async generate() {
    if (this.destroyed) return;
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
    this.report.set(null);
    this.errorTitle.set("No se ha preparado el informe");
    this.error.set("");
    let generatingPdf = false;
    try {
      const v = this.form.getRawValue();
      const q = this.query;
      const options: ReportOptions = {
        kind: v.kind,
        paper: v.paper,
        landscape: v.landscape,
        corporate: v.corporate,
        notes: v.notes,
        breakdown: v.breakdown,
        scope: this.scopeText(),
        ...(v.scope === "query" && q.boxes.length ? { boxIds: [...q.boxes] } : {}),
        partial:
          v.scope === "selection" ||
          hasMovementFilters(q) ||
          ["boxes", "outgoing", "income", "custom"].includes(v.kind),
      };
      const r = await this.service.prepare(
        q,
        v.scope === "selection" ? this.selected : null,
        options,
      );
      if (id !== this.generation || this.destroyed) return;
      this.report.set(r);
      this.busy.set(false);
      this.changed.set(
        JSON.stringify(v) !== JSON.stringify(this.form.getRawValue()),
      );
      this.previewBusy.set(true);
      generatingPdf = true;
      this.pdfAbort = new AbortController();
      const blob = await this.service.pdf(r, this.pdfAbort.signal);
      if (id !== this.generation || this.destroyed) return;
      this.url = URL.createObjectURL(blob);
      this.safeUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.url));
      this.report.set({ ...r, blob });
    } catch (e) {
      if (id === this.generation && !this.destroyed) {
        if (generatingPdf)
          this.errorTitle.set("No se ha preparado la vista previa PDF");
        this.error.set(errorText(e));
      }
    } finally {
      this.rendering = false;
      this.busy.set(false);
      this.previewBusy.set(false);
      if (this.queued && !this.destroyed) {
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

  async exportFile(type: "pdf" | "csv" | "xlsx") {
    const r = this.report();
    if (
      !r ||
      this.busy() ||
      this.exporting() ||
      this.changed() ||
      (type === "pdf" && !r.blob)
    )
      return;
    this.exporting.set(true);
    const session = currentBookSession();
    const controller = new AbortController();
    this.exportAbort = controller;
    this.errorTitle.set("No se ha guardado el archivo");
    this.error.set("");
    try {
      const protectedBook = this.security.state()?.protected === true;
      let pdfPassword: string | undefined;
      if (type === "pdf" && desktop) {
        const choice = await firstValueFrom(
          this.dialogs
            .open(PdfExportDialogComponent, {
              data: { protected: protectedBook },
              width: "500px",
              maxWidth: "calc(100vw - 24px)",
              ariaLabelledBy: "pdf-export-title",
              autoFocus: "#pdf-primary",
            })
            .afterClosed(),
        );
        if (!choice) return;
        if (choice.kind === "protected") pdfPassword = choice.password;
      } else if (protectedBook && !(await this.confirmUnencryptedExport())) {
        return;
      }
      if (this.destroyed || session !== currentBookSession()) return;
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
        !this.destroyed
      )
        this.snack.open(
          pdfPassword === undefined
            ? `Archivo ${type.toUpperCase()} guardado.`
            : "PDF guardado con contraseña.",
          "",
          { duration: 3500 },
        );
    } catch (e) {
      if (!controller?.signal.aborted && !this.destroyed)
        this.error.set(errorText(e));
    } finally {
      this.exportAbort = undefined;
      this.canCancelExport.set(false);
      this.exporting.set(false);
      if (this.queued && !this.destroyed) {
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
  async print() {
    const r = this.report();
    if (!r?.blob || this.busy() || this.exporting() || this.changed()) return;
    this.exporting.set(true);
    const session = currentBookSession();
    this.errorTitle.set("No se ha enviado el documento a la impresora");
    this.error.set("");
    try {
      if (await this.service.print(r, this.url, session) && !this.destroyed)
        this.snack.open("Documento enviado a la impresora.", "", {
          duration: 4000,
        });
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.exporting.set(false);
      if (this.queued && !this.destroyed) {
        this.queued = false;
        void this.generate();
      }
    }
  }
  async close() {
    if (this.exporting() || this.closing) return;
    this.closing = true;
    const { scope, ...preferences } = this.form.getRawValue();
    try {
      if (this.form.dirty)
        await api.mutate({ type: "save_report_preferences", preferences });
    } catch {
      /* optional presentation preference */
    }
    this.ref.close();
  }
  releaseUrl() {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = "";
  }
  ngOnDestroy() {
    this.destroyed = true;
    clearTimeout(this.timer);
    ++this.generation;
    this.pdfAbort?.abort();
    this.exportAbort?.abort();
    this.report.set(null);
    this.releaseUrl();
    this.sub.unsubscribe();
  }
}
