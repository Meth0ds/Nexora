import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
  OnDestroy,
} from "@angular/core";
import { FormControl, FormGroup } from "@angular/forms";
import { MatDialogRef } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { DomSanitizer, SafeResourceUrl } from "@angular/platform-browser";
import { UI, Icon, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import {
  ReportsService,
  reportLabels,
  PreparedReport,
} from "./reports.service";
import { api, call } from "./api";
import { dateLabel } from "./money";
import type { ReportKind, ReportOptions } from "./reportDocument";
@Component({
  standalone: true,
  host: { class: "report-panel" },
  imports: [...UI, Icon, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./reports.component.scss",
  template: ` <header class="panel-header">
      <div>
        <p class="eyebrow">DOCUMENTOS</p>
        <h2>Preparar informe</h2>
      </div>
      <button
        mat-icon-button
        aria-label="Cerrar ventana"
        [disabled]="exporting()"
        (click)="close()"
      >
        <nx-icon name="close" />
      </button>
    </header>
    <div
      class="report-mobile-tabs"
      role="group"
      aria-label="Sección del informe"
    >
      <button
        mat-button
        [attr.aria-pressed]="mobileSection() === 'options'"
        (click)="mobileSection.set('options')"
      >
        Opciones
      </button>
      <button
        mat-button
        [attr.aria-pressed]="mobileSection() === 'preview'"
        (click)="mobileSection.set('preview')"
      >
        Vista previa
      </button>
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
          <p class="scope-description">{{ scopeText() }}</p>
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
            ><mat-checkbox formControlName="corporate"
              >Estilo corporativo</mat-checkbox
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
        <div class="report-actions">
          <button
            mat-flat-button
            [disabled]="!report() || busy() || exporting() || changed()"
            (click)="print()"
          >
            <nx-icon name="print" /> Imprimir</button
          ><button
            mat-stroked-button
            [disabled]="!report() || busy() || exporting() || changed()"
            (click)="exportFile('pdf')"
          >
            Guardar PDF</button
          ><button
            mat-button
            [disabled]="!report() || busy() || exporting() || changed()"
            [matMenuTriggerFor]="exportMenu"
          >
            Exportar datos</button
          ><mat-menu #exportMenu="matMenu"
            ><button mat-menu-item (click)="exportFile('xlsx')">
              Exportar Excel</button
            ><button mat-menu-item (click)="exportFile('csv')">
              Exportar CSV
            </button></mat-menu
          >
        </div>
      </aside>
      <section class="report-preview">
        <nx-error [message]="error()" />
        @if (changed()) {
          <p class="notice">
            Actualizando la vista previa con las opciones elegidas.
          </p>
        }
        @if (busy() || exporting()) {
          <mat-progress-bar mode="indeterminate" />
        }
        @if (report(); as r) {
          <p class="report-summary" aria-live="polite">
            {{ r.options.scope }} · {{ r.snapshot.entries.length }} movimientos
            <span class="report-dates">{{ reportDates() }}</span>
          </p>
          @if (r.options.partial) {
            <p class="pending-note">
              Informe parcial. Sus totales no representan el efectivo disponible
              y se omite la cadena de saldos.
            </p>
          }
          <iframe
            [src]="safeUrl()"
            title="Vista previa del informe PDF"
          ></iframe>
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
    </div>`,
})
export class ReportsComponent implements OnDestroy {
  store = inject(BookService);
  service = inject(ReportsService);
  ref = inject(MatDialogRef<ReportsComponent>);
  snack = inject(MatSnackBar);
  sanitizer = inject(DomSanitizer);
  selected = Array.from(this.store.selected());
  query = { ...this.store.query(), boxes: [...this.store.query().boxes] };
  labels = reportLabels;
  kinds = Object.keys(reportLabels) as ReportKind[];
  mobileSection = signal<"options" | "preview">("options");
  busy = signal(false);
  exporting = signal(false);
  error = signal("");
  report = signal<PreparedReport | null>(null);
  safeUrl = signal<SafeResourceUrl | null>(null);
  changed = signal(false);
  url = "";
  generation = 0;
  form = new FormGroup({
    scope: new FormControl(this.selected.length ? "selection" : "query", {
      nonNullable: true,
    }),
    kind: new FormControl<ReportKind>(
      this.selected.length ? "custom" : "detailed",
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
  private queued = false;
  private destroyed = false;
  private sub = this.form.valueChanges.subscribe(() => {
    this.changed.set(true);
    ++this.generation;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.generate(), 500);
  });
  constructor() {
    void this.initialize();
  }
  async initialize() {
    try {
      const p = await call<Partial<ReportOptions> | null>("report_preferences");
      if (p && !this.destroyed && this.form.pristine) {
        const { paper, landscape, corporate, notes, breakdown } = p;
        this.form.patchValue(
          {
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
  reportDates() {
    const entries = this.report()?.snapshot.entries ?? [];
    const dates = entries.map(e => e.date).sort();
    if (!dates.length) return 'Sin movimientos en este alcance';
    return dates[0] === dates.at(-1) ? dateLabel(dates[0]) : dateLabel(dates[0]) + ' — ' + dateLabel(dates.at(-1)!);
  }
  scopeText() {
    const q = this.query;
    return this.form.controls.scope.value === "selection"
      ? `${this.selected.length} registros seleccionados · varios periodos si procede`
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
    this.error.set("");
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
        partial:
          v.scope === "selection" ||
          !!(
            q.text ||
            q.boxes.length ||
            q.kind ||
            q.category ||
            q.min_cents ||
            q.max_cents
          ) ||
          ["boxes", "outgoing", "income", "custom"].includes(v.kind),
      };
      const r = await this.service.prepare(
        q,
        v.scope === "selection" ? this.selected : null,
        options,
      );
      if (id !== this.generation || this.destroyed) return;
      this.releaseUrl();
      this.url = URL.createObjectURL(r.blob);
      this.safeUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.url));
      this.report.set(r);
      this.changed.set(
        JSON.stringify(v) !== JSON.stringify(this.form.getRawValue()),
      );
    } catch (e) {
      if (id === this.generation && !this.destroyed)
        this.error.set(errorText(e));
    } finally {
      this.rendering = false;
      this.busy.set(false);
      if (this.queued && !this.destroyed) {
        this.queued = false;
        void this.generate();
      }
    }
  }
  async exportFile(type: "pdf" | "csv" | "xlsx") {
    const r = this.report();
    if (!r || this.busy() || this.exporting() || this.changed()) return;
    this.exporting.set(true);
    this.error.set("");
    try {
      if (await this.service.export(r, type))
        this.snack.open(`Archivo ${type.toUpperCase()} guardado.`, "", {
          duration: 3500,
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
  async print() {
    const r = this.report();
    if (!r || this.busy() || this.exporting() || this.changed()) return;
    this.exporting.set(true);
    try {
      if (await this.service.print(r, this.url))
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
    if (this.exporting()) return;
    const { scope, ...preferences } = this.form.getRawValue();
    try {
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
    this.releaseUrl();
    this.sub.unsubscribe();
  }
}
