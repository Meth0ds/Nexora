import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, Injector, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule, type MatCheckboxChange } from "@angular/material/checkbox";
import { MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule, type MatSelectChange } from "@angular/material/select";
import { call } from "./api";
import { errorText } from "./book.service";
import { errorCode } from "./ipc-error";
import { LicensingService } from "./licensing.service";
import { ErrorMessage } from "./ui";
import { money } from "./money";

type Column = "date" | "concept" | "amount" | "debit" | "credit" | "kind" | "cash_box" | "category" | "notes" | "reference";
type DateFormat = "auto" | "iso" | "day_first" | "month_first";
type DetectedDates = "unknown" | "iso" | "day_first" | "month_first" | "ambiguous" | "mixed" | "same_day_and_month";
type Mapping = Partial<Record<Column, number>> & { cents?: boolean; decimal_comma?: boolean; date_format?: DateFormat };
interface ImportSource { path: string; sheet?: string; separator?: string }
interface Sheet { headers: string[]; sheets: string[]; rows: number; separator: string | null; separator_ambiguous: boolean; sheet: string | null }
interface PreviewRow { row: number; concept: string | null; date: string | null; cents: string | null; problem: string | null }
interface Preview { fingerprint: string; valid: number; invalid: number; duplicates: number; previously_imported: number; rows: PreviewRow[]; detected_dates: DetectedDates }
interface ImportBatch { id: string; label: string; created_at: string; reversed_at: string | null; movements: number }

@Component({
  imports: [FormsModule, MatButtonModule, MatCheckboxModule, MatDialogModule, MatFormFieldModule, MatProgressBarModule, MatSelectModule, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./book-workflows.scss",
  template: `
    <h2 mat-dialog-title id="workflow-title">Importar movimientos</h2>
    <mat-dialog-content>
      @if (busy()) { <mat-progress-bar mode="indeterminate" aria-label="Procesando importación" /> }
      <nx-error [message]="error()" />
      <div class="workflow-actions">
        @if (!readOnly()) {
          <button mat-flat-button [disabled]="busy()" (click)="choose()">Elegir archivo CSV o Excel</button>
        }
        <button mat-button [disabled]="busy()" (click)="showHistory()">Historial de importación</button>
      </div>
      @if (history(); as batches) {
        <ul class="workflow-list">
          @for (batch of batches; track batch.id) {
            <li>
              <span><strong>{{ batch.label }}</strong>
                <small>{{ batch.movements }} movimientos · {{ batch.reversed_at ? "Revertido" : date(batch.created_at) }}</small>
              </span>
              @if (!batch.reversed_at && !readOnly()) {
                <button mat-stroked-button [disabled]="busy()" (click)="remove.set(batch)">Revertir lote</button>
              }
            </li>
          } @empty { <li>Aún no hay importaciones.</li> }
        </ul>
        @if (remove(); as batch) {
          <p>Se anularán los {{ batch.movements }} movimientos de {{ batch.label }}. La reversión quedará en el historial.</p>
          <div class="workflow-actions">
            <button mat-button [disabled]="busy()" (click)="remove.set(null)">Cancelar</button>
            <button mat-flat-button [disabled]="busy()" (click)="reverse(batch)">Confirmar reversión</button>
          </div>
        }
      } @else if (sheet(); as file) {
        <div class="workflow-heading"><strong>{{ filename() }}</strong><span>{{ file.rows }} filas de datos</span></div>
        @if (!review()) {
          <div class="workflow-grid" [attr.inert]="busy() ? '' : null">
            @if (file.sheets.length) {
              <mat-form-field appearance="outline">
                <mat-label>Hoja</mat-label>
                <mat-select [value]="file.sheet" (selectionChange)="changeSource('sheet', $event)">
                  @for (value of file.sheets; track value) { <mat-option [value]="value">{{ value }}</mat-option> }
                </mat-select>
              </mat-form-field>
            } @else {
              <mat-form-field appearance="outline">
                <mat-label>Separador de columnas</mat-label>
                <mat-select [value]="source?.separator ?? ''" (selectionChange)="changeSource('separator', $event)">
                  <mat-option value="">Detectar</mat-option>
                  <mat-option value=";">Punto y coma</mat-option>
                  <mat-option value=",">Coma</mat-option>
                  <mat-option [value]="'\t'">Tabulador</mat-option>
                </mat-select>
                @if (file.separator_ambiguous) {
                  <mat-hint>Elige el separador del archivo.</mat-hint>
                } @else if (file.separator && !source?.separator) {
                  <mat-hint>Detectado · {{ separatorName(file.separator) }}</mat-hint>
                }
              </mat-form-field>
            }
            <mat-form-field appearance="outline">
              <mat-label>Formato de fecha</mat-label>
              <mat-select [(ngModel)]="mapping.date_format">
                <mat-option value="auto">Detectar</mat-option>
                <mat-option value="iso">AAAA-MM-DD</mat-option>
                <mat-option value="day_first">Día/mes/año</mat-option>
                <mat-option value="month_first">Mes/día/año</mat-option>
              </mat-select>
            </mat-form-field>
            @for (field of fields; track field.key) {
              <mat-form-field appearance="outline">
                <mat-label>{{ field.label }}</mat-label>
                <mat-select [(ngModel)]="mapping[field.key]">
                  <mat-option [value]="undefined">Sin asignar</mat-option>
                  @for (header of file.headers; track $index) { <mat-option [value]="$index">{{ header }}</mat-option> }
                </mat-select>
              </mat-form-field>
            }
          </div>
          <mat-checkbox [(ngModel)]="mapping.cents" [disabled]="busy()">El archivo expresa importes en céntimos</mat-checkbox>
          <mat-checkbox [(ngModel)]="mapping.decimal_comma" [disabled]="busy()">El texto usa coma decimal</mat-checkbox>
          <p class="hint">Asigna fecha, concepto y una columna de importe, o bien Debe y Haber. Las recaudaciones necesitan una caja activa.</p>
          <button mat-flat-button id="import-review-button" [disabled]="busy() || file.separator_ambiguous || !mappingComplete()" (click)="preview()">Revisar filas</button>
        } @else if (review(); as result) {
          <h3 id="import-review-heading" class="hint" tabindex="-1">Revisión de movimientos</h3>
          <p class="hint">
            @if (file.separator) { {{ separatorName(file.separator) }} · }
            @if (mapping.cents) { Importes en céntimos } @else if (mapping.decimal_comma) { Coma decimal en texto } @else { Punto decimal en texto }
          </p>
          @if (mapping.date_format === 'auto' && dateDetection[result.detected_dates]; as detection) {
            <p class="hint" role="status">{{ detection }}</p>
          } @else if (mapping.date_format !== 'auto') {
            <p class="hint">Formato de fecha · {{ dateFormats[mapping.date_format ?? 'auto'] }}</p>
          }
          <dl class="workflow-totals">
            <div><dt>Para importar</dt><dd>{{ result.valid }}</dd></div>
            <div><dt>Incidencias</dt><dd>{{ result.invalid }}</dd></div>
            <div><dt>Posibles duplicados</dt><dd>{{ result.duplicates }}</dd></div>
            <div><dt>Ya importadas desde este archivo</dt><dd>{{ result.previously_imported }}</dd></div>
          </dl>
          @if (result.duplicates) {
            <mat-checkbox id="import-duplicates" [checked]="duplicates" (change)="setDuplicates($event)" [disabled]="busy() || staleReview()">Incluir posibles duplicados revisados</mat-checkbox>
          }
          @if (result.invalid) {
            <mat-checkbox [(ngModel)]="skipInvalid" [disabled]="busy() || staleReview()">Excluir las filas con incidencias</mat-checkbox>
          }
          <ul class="workflow-list workflow-reveal" aria-label="Vista previa de movimientos">
            @for (row of result.rows.slice(page() * 20, page() * 20 + 20); track row.row) {
              <li><span><strong>Fila {{ row.row }}{{ row.concept ? " · " + row.concept : "" }}</strong>
                <small>{{ row.date }} {{ row.cents ? money(row.cents) : "" }}</small>
                @if (row.problem) { <small>{{ row.problem }}</small> }
              </span></li>
            }
          </ul>
          <div class="workflow-actions">
            <button mat-button [disabled]="busy() || page() === 0" (click)="page.update(previous)">Anterior</button>
            <button mat-button [disabled]="busy() || (page() + 1) * 20 >= result.rows.length" (click)="page.update(next)">Siguiente</button>
            <span role="status">Página {{ page() + 1 }} de {{ Math.ceil(result.rows.length / 20) || 1 }}</span>
          </div>
          <div class="workflow-actions">
            @if (staleReview()) {
              <button mat-flat-button id="import-recheck" [disabled]="busy()" (click)="reloadColumns()">Volver a comprobar el archivo</button>
            } @else {
              <button mat-button [disabled]="busy()" (click)="backToColumns()">Volver a las columnas</button>
              <button mat-flat-button [disabled]="busy() || !result.valid || (result.invalid > 0 && !skipInvalid)" (click)="commit(result)">
                Importar {{ result.valid }} {{ result.valid === 1 ? "movimiento" : "movimientos" }}
              </button>
            }
          </div>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button [disabled]="busy() && !cancellable()" (click)="ref.close(changed())">{{ cancellable() ? "Cancelar preparación" : "Cerrar" }}</button>
    </mat-dialog-actions>
  `,
})
export class ImportWizardComponent {
  readonly ref = inject(MatDialogRef<ImportWizardComponent, boolean>);
  readonly readOnly = inject(LicensingService).readOnly;
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly busy = signal(false);
  readonly cancellable = signal(false);
  readonly error = signal("");
  readonly filename = signal("");
  readonly sheet = signal<Sheet | null>(null);
  readonly review = signal<Preview | null>(null);
  readonly staleReview = signal(false);
  readonly history = signal<ImportBatch[] | null>(null);
  readonly remove = signal<ImportBatch | null>(null);
  readonly page = signal(0);
  readonly changed = signal(false);
  private readonly reversalOperations = new Map<string, string>();
  readonly previous = (n: number) => n - 1;
  readonly next = (n: number) => n + 1;
  readonly money = money;
  readonly Math = Math;
  readonly date = (value: string) => new Date(value).toLocaleString("es-ES");
  readonly dateDetection: Record<DetectedDates, string> = {
    unknown: "",
    iso: "Formato de fecha detectado · AAAA-MM-DD",
    day_first: "Formato de fecha detectado · Día/mes/año",
    month_first: "Formato de fecha detectado · Mes/día/año",
    ambiguous: "El orden de algunas fechas es ambiguo. Vuelve a las columnas y elige su formato.",
    mixed: "El archivo mezcla fechas con el día y con el mes al principio. Revisa las filas con incidencias.",
    same_day_and_month: "Las fechas con barras tienen el mismo número para el día y el mes.",
  };
  readonly dateFormats: Record<DateFormat, string> = {
    auto: "Detectar", iso: "AAAA-MM-DD", day_first: "Día/mes/año", month_first: "Mes/día/año",
  };
  readonly separatorName = (separator: string) => separator === ";" ? "Punto y coma" : separator === "\t" ? "Tabulador" : "Coma";
  source?: ImportSource;
  mapping: Mapping = {};
  duplicates = false;
  skipInvalid = false;
  private operation = crypto.randomUUID();

  readonly fields: { key: Column; label: string }[] = [
    { key: "date", label: "Fecha" }, { key: "concept", label: "Concepto" },
    { key: "amount", label: "Importe" }, { key: "debit", label: "Debe" }, { key: "credit", label: "Haber" },
    { key: "kind", label: "Clase" }, { key: "cash_box", label: "Caja" }, { key: "category", label: "Categoría" },
    { key: "notes", label: "Observaciones" }, { key: "reference", label: "Referencia" },
  ];

  private async run(task: () => Promise<void>, cancellable = false) {
    if (this.busy()) return;
    this.busy.set(true);
    this.cancellable.set(cancellable);
    this.ref.disableClose = !cancellable;
    this.error.set("");
    try { await task(); }
    catch (error) { if (!this.destroy.destroyed) this.error.set(errorText(error)); }
    finally { this.busy.set(false); this.cancellable.set(false); this.ref.disableClose = false; }
  }

  choose() {
    return this.run(async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({ multiple: false, filters: [{ name: "Excel y CSV", extensions: ["xlsx", "csv"] }] });
      if (typeof path !== "string" || this.destroy.destroyed) return;
      await this.fetchColumns({ path });
    }, true);
  }

  async changeSource(key: "sheet" | "separator", event: MatSelectChange) {
    const source = this.source;
    if (!source) return;
    event.source.value = source[key] ?? "";
    await this.run(() => this.fetchColumns({ ...source, [key]: event.value || undefined }), true);
    if (!this.destroy.destroyed) afterNextRender(() => event.source.focus(), { injector: this.injector });
  }

  private async fetchColumns(source: ImportSource) {
    const data = await call<Sheet>("import_sheet", { source });
    if (this.destroy.destroyed) return;
    this.source = { ...source, sheet: data.sheet ?? undefined };
    this.filename.set(source.path.split(/[\\/]/).at(-1) ?? source.path);
    this.history.set(null);
    this.remove.set(null);
    this.sheet.set(data);
    this.review.set(null);
    this.staleReview.set(false);
    this.mapping = { decimal_comma: true, date_format: "auto" };
    for (const field of this.fields) {
      const index = data.headers.findIndex((header) => header.toLowerCase() === field.label.toLowerCase());
      if (index >= 0) this.mapping[field.key] = index;
    }
    const cents = data.headers.findIndex((header) => header.toLowerCase() === "importe céntimos");
    const provenance = data.headers.indexOf("Procedencia");
    if (provenance >= 0 && this.mapping.cash_box === undefined) this.mapping.cash_box = provenance;
    if (cents >= 0) {
      this.mapping.amount = cents;
      this.mapping.debit = undefined;
      this.mapping.credit = undefined;
      this.mapping.cents = true;
    }
    const external = data.headers.indexOf("ID");
    if (external >= 0 && cents >= 0) this.mapping.reference = external;
    this.duplicates = false;
    this.skipInvalid = false;
  }

  mappingComplete() {
    return this.mapping.date !== undefined && this.mapping.concept !== undefined &&
      ((this.mapping.amount !== undefined) !== (this.mapping.debit !== undefined || this.mapping.credit !== undefined));
  }

  async preview(duplicates = this.duplicates, fromCheckbox = false) {
    await this.run(async () => {
      const review = await call<Preview>("preview_import", { source: this.source, mapping: this.mapping, duplicates });
      if (this.destroy.destroyed) return;
      if (review.fingerprint !== this.review()?.fingerprint) {
        this.operation = crypto.randomUUID();
        this.skipInvalid = false;
      }
      this.duplicates = duplicates;
      this.review.set(review);
      this.page.set(0);
    }, true);
    this.focus(fromCheckbox ? "#import-duplicates input" : this.review() ? "#import-review-heading" : "#import-review-button");
  }

  setDuplicates(event: MatCheckboxChange) {
    event.source.checked = this.duplicates;
    return this.preview(event.checked, true);
  }

  backToColumns() {
    this.review.set(null);
    this.focus("#import-review-button");
  }

  async reloadColumns() {
    const source = this.source;
    if (!source) return;
    await this.run(() => this.fetchColumns(source), true);
    this.focus(this.staleReview() ? "#import-recheck" : "#import-review-button");
  }

  private focus(selector: string) {
    if (!this.destroy.destroyed) afterNextRender(() => {
      this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
    }, { injector: this.injector });
  }

  commit(result: Preview) {
    const source = this.source;
    if (!source || this.staleReview()) return;
    return this.run(async () => {
      try {
        await call("commit_import", { request: {
          source, mapping: this.mapping, operation: this.operation,
          fingerprint: result.fingerprint, duplicates: this.duplicates, skip_invalid: this.skipInvalid,
        } });
      } catch (error) {
        if (errorCode(error) === "CONFLICT") {
          this.staleReview.set(true);
          this.focus("#import-recheck");
        }
        throw error;
      }
      this.changed.set(true);
      this.ref.close(true);
    });
  }

  showHistory() { return this.run(async () => { this.history.set(await call("import_batches")); }); }

  reverse(batch: ImportBatch) {
    return this.run(async () => {
      const operation = this.reversalOperations.get(batch.id) ?? crypto.randomUUID();
      this.reversalOperations.set(batch.id, operation);
      await call("mutate", { action: { type: "reverse_import", operation, id: batch.id } });
      this.changed.set(true);
      this.remove.set(null);
      try {
        this.history.set(await call("import_batches"));
      } catch {
        this.history.update((batches) => batches?.map((item) => item.id === batch.id
          ? { ...item, reversed_at: new Date().toISOString() } : item) ?? null);
        this.error.set("Lote revertido. Pulsa Historial de importación para actualizar la lista.");
      }
    });
  }
}
