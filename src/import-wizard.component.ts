import { profileIdentity, readMapping } from "./import-profile";
import {
  columnCode,
  ambiguousHeaders,
  importFields,
  suggestImportMapping,
  type DateFormat,
  type Mapping,
} from "./import-mapping";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import {
  MatCheckboxModule,
  type MatCheckboxChange,
} from "@angular/material/checkbox";
import { MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import {
  MatSelectModule,
  type MatSelectChange,
} from "@angular/material/select";
import { call } from "./api";
import { BookService, errorText } from "./book.service";
import { errorCode } from "./ipc-error";
import { LicensingService } from "./licensing.service";
import { ErrorMessage } from "./ui";
import { money } from "./money";

type DetectedDates =
  | "unknown"
  | "iso"
  | "day_first"
  | "month_first"
  | "ambiguous"
  | "mixed"
  | "same_day_and_month";
interface ImportSource {
  path: string;
  sheet?: string;
  separator?: string;
}
interface Sheet {
  samples?: string[];
  headers: string[];
  sheets: string[];
  rows: number;
  separator: string | null;
  separator_ambiguous: boolean;
  sheet: string | null;
}
interface PreviewRow {
  duplicate?: boolean;
  matched?: string;
  row: number;
  concept: string | null;
  date: string | null;
  cents: string | null;
  problem: string | null;
  category_change?: [string, string] | null;
  above_limit?: boolean;
  included?: boolean;
}
interface Preview {
  source_digest?: string;
  before_cents?: string;
  after_cents?: string;
  income_cents?: string;
  outgoing_cents?: string;
  fingerprint: string;
  valid: number;
  invalid: number;
  duplicates: number;
  previously_imported: number;
  rows: PreviewRow[];
  detected_dates: DetectedDates;
}
interface ImportBatch {
  id: string;
  label: string;
  created_at: string;
  reversed_at: string | null;
  movements: number;
}

@Component({
  imports: [
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatProgressBarModule,
    MatSelectModule,
    ErrorMessage,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./book-workflows.scss",
  template: `
    <h2 mat-dialog-title id="workflow-title">Importar movimientos</h2>
    <mat-dialog-content>
      @if (busy()) {
        <mat-progress-bar
          mode="indeterminate"
          aria-label="Procesando importación"
        />
      }
      <nx-error [message]="error()" />
      <div class="workflow-actions">
        @if (!readOnly()) {
          <button mat-flat-button [disabled]="busy()" (click)="choose()">
            Elegir archivo CSV o Excel
          </button>
        }
        <button mat-button [disabled]="busy()" (click)="showHistory()">
          Historial de importación
        </button>
      </div>
      @if (history(); as batches) {
        <ul class="workflow-list">
          @for (batch of batches; track batch.id) {
            <li>
              <span
                ><strong>{{ batch.label }}</strong>
                <small
                  >{{ batch.movements }} movimientos ·
                  {{
                    batch.reversed_at ? "Revertido" : date(batch.created_at)
                  }}</small
                >
              </span>
              @if (batch.reversed_at && !readOnly()) {
                <button
                  mat-stroked-button
                  [disabled]="busy()"
                  (click)="remove.set(batch)"
                >
                  Revisar recuperación
                </button>
              }
              @if (!batch.reversed_at && !readOnly()) {
                <button
                  mat-stroked-button
                  [disabled]="busy()"
                  (click)="remove.set(batch)"
                >
                  Revertir lote
                </button>
              }
            </li>
          } @empty {
            <li>Aún no hay importaciones.</li>
          }
        </ul>
        @if (remove(); as batch) {
          @if (batch.reversed_at) {
            <p>
              Volverán a tener efecto los {{ batch.movements }} movimientos
              originales de {{ batch.label }}. Se comprobarán sus versiones,
              compensaciones y jornadas antes de recuperarlos.
            </p>
          } @else {
            <p>
              Se anularán los {{ batch.movements }} movimientos de
              {{ batch.label }}. La reversión quedará en el historial.
            </p>
          }
          <div class="workflow-actions">
            <button mat-button [disabled]="busy()" (click)="remove.set(null)">
              Cancelar
            </button>
            <button
              mat-flat-button
              [disabled]="busy()"
              (click)="reverse(batch)"
            >
              {{ batch.reversed_at ? "Recuperar lote" : "Confirmar reversión" }}
            </button>
          </div>
        }
      } @else if (sheet(); as file) {
        <div class="workflow-heading">
          <strong>{{ filename() }}</strong
          ><span
            >{{ file.rows }} {{ file.rows === 1 ? "fila" : "filas" }} de
            datos</span
          >
        </div>
        @if (!review()) {
          <div class="workflow-grid" [attr.inert]="busy() ? '' : null">
            @if (file.sheets.length) {
              <mat-form-field appearance="outline">
                <mat-label>Hoja</mat-label>
                <mat-select
                  [value]="file.sheet"
                  (selectionChange)="changeSource('sheet', $event)"
                >
                  @for (value of file.sheets; track value) {
                    <mat-option [value]="value">{{ value }}</mat-option>
                  }
                </mat-select>
              </mat-form-field>
            } @else {
              <mat-form-field appearance="outline">
                <mat-label>Separador de columnas</mat-label>
                <mat-select
                  [value]="source?.separator ?? ''"
                  (selectionChange)="changeSource('separator', $event)"
                >
                  <mat-option value="">Detectar</mat-option>
                  <mat-option value=";">Punto y coma</mat-option>
                  <mat-option value=",">Coma</mat-option>
                  <mat-option [value]="'	'">Tabulador</mat-option>
                </mat-select>
                @if (file.separator_ambiguous) {
                  <mat-hint>Elige el separador del archivo.</mat-hint>
                } @else if (file.separator && !source?.separator) {
                  <mat-hint
                    >Detectado · {{ separatorName(file.separator) }}</mat-hint
                  >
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
                  @for (header of file.headers; track $index) {
                    <mat-option [value]="$index"
                      >{{ code($index) }} · {{ header
                      }}{{
                        file.samples?.[$index]
                          ? " · " + file.samples[$index]
                          : ""
                      }}</mat-option
                    >
                  }
                </mat-select>
              </mat-form-field>
            }
          </div>
          @if (ambiguous().length) {
            <p class="import-notice" role="status">
              Hay cabeceras repetidas en {{ ambiguous().join(", ") }}. Comprueba
              los ejemplos y elige la columna que representa el efectivo.
            </p>
          }
          @if (profileKey) {
            <div class="workflow-actions">
              <button
                mat-button
                [disabled]="busy() || !mappingComplete()"
                (click)="saveProfile()"
              >
                Guardar formato en este equipo
              </button>
              @if (savedProfile()) {
                <button
                  mat-button
                  [disabled]="busy() || ambiguous().length > 0"
                  (click)="mapping = copyProfile()"
                >
                  Aplicar formato guardado
                </button>
                <button
                  mat-button
                  [disabled]="busy()"
                  (click)="saveProfile(true)"
                >
                  Olvidar formato
                </button>
              }
            </div>
            <p role="status" class="hint">{{ profileNote() }}</p>
          }
          <mat-checkbox [(ngModel)]="mapping.cents" [disabled]="busy()"
            >El archivo expresa importes en céntimos</mat-checkbox
          >
          <mat-checkbox [(ngModel)]="mapping.decimal_comma" [disabled]="busy()"
            >El texto usa coma decimal</mat-checkbox
          >
          <p class="hint">
            Asigna fecha, concepto y una columna de importe, o bien Debe y
            Haber. Las recaudaciones necesitan una caja activa.
          </p>
          <button
            mat-flat-button
            id="import-review-button"
            [disabled]="
              busy() || file.separator_ambiguous || !mappingComplete()
            "
            (click)="preview()"
          >
            Revisar filas
          </button>
        } @else if (review(); as result) {
          <h3 id="import-review-heading" class="hint" tabindex="-1">
            Revisión de movimientos
          </h3>
          <p class="hint">
            @if (file.separator) {
              {{ separatorName(file.separator) }} ·
            }
            @if (mapping.cents) {
              Importes en céntimos
            } @else if (mapping.decimal_comma) {
              Coma decimal en texto
            } @else {
              Punto decimal en texto
            }
          </p>
          @if (
            mapping.date_format === "auto" &&
              dateDetection[result.detected_dates];
            as detection
          ) {
            <p class="hint" role="status">{{ detection }}</p>
          } @else if (mapping.date_format !== "auto") {
            <p class="hint">
              Formato de fecha ·
              {{ dateFormats[mapping.date_format ?? "auto"] }}
            </p>
          }
          <dl class="workflow-totals import-totals">
            <div>
              <dt>Para importar</dt>
              <dd>{{ result.valid }}</dd>
            </div>
            <div>
              <dt>Excluidas</dt>
              <dd>{{ result.rows.length - result.valid }}</dd>
            </div>
            @if (result.income_cents && result.outgoing_cents) {
              <div>
                <dt>Entradas incluidas</dt>
                <dd>{{ money(result.income_cents) }}</dd>
              </div>
              <div>
                <dt>Salidas incluidas</dt>
                <dd>{{ money(result.outgoing_cents) }}</dd>
              </div>
            }
            @if (result.before_cents && result.after_cents) {
              <div>
                <dt>Fondo actual</dt>
                <dd>{{ money(result.before_cents) }}</dd>
              </div>
              <div>
                <dt>Variación neta</dt>
                <dd>{{ money(net(result)) }}</dd>
              </div>
              <div>
                <dt>Fondo previsto</dt>
                <dd>{{ money(result.after_cents) }}</dd>
              </div>
            }
            <div>
              <dt>Incidencias</dt>
              <dd>{{ result.invalid }}</dd>
            </div>
            <div>
              <dt>Posibles duplicados</dt>
              <dd>{{ result.duplicates }}</dd>
            </div>
            <div>
              <dt>Ya importadas desde este archivo</dt>
              <dd>{{ result.previously_imported }}</dd>
            </div>
          </dl>
          @if (result.duplicates || result.previously_imported) {
            <p class="import-notice">
              Las coincidencias se omiten salvo que confirmes cada venta. Las
              filas ya importadas solo se pueden recuperar desde su lote.
            </p>
          }
          @if (result.invalid) {
            <mat-checkbox
              [(ngModel)]="skipInvalid"
              [disabled]="busy() || staleReview()"
              >Excluir las filas con incidencias</mat-checkbox
            >
          }
          @if (limitCount(); as count) {
            <mat-checkbox
              [(ngModel)]="approveLimit"
              [disabled]="busy() || staleReview()"
              >Confirmo los importes superiores al límite ({{
                count
              }})</mat-checkbox
            >
          }
          <mat-form-field appearance="outline">
            <mat-label>Filtrar vista previa</mat-label>
            <mat-select
              [value]="subset()"
              (selectionChange)="subset.set($event.value); page.set(0)"
            >
              <mat-option value="all">Todas las filas</mat-option>
              <mat-option value="in">Incluidas</mat-option>
              <mat-option value="out">Excluidas</mat-option>
              <mat-option value="issues">Incidencias y duplicados</mat-option>
              <mat-option value="limit">Superan el límite</mat-option>
            </mat-select>
            <mat-hint
              >{{ visibleRows().length }}
              {{ visibleRows().length === 1 ? "fila" : "filas" }} · El filtro
              solo cambia la vista.</mat-hint
            >
          </mat-form-field>
          <ul
            class="workflow-list workflow-reveal"
            aria-label="Vista previa de movimientos"
          >
            @for (
              row of visibleRows().slice(page() * 20, page() * 20 + 20);
              track row.row
            ) {
              <li>
                <span
                  ><strong
                    >Fila {{ row.row
                    }}{{ row.concept ? " · " + row.concept : "" }}</strong
                  >
                  <small
                    >{{ row.date }}
                    {{ row.cents ? money(row.cents) : "" }}</small
                  >
                  @if (row.category_change; as change) {
                    <small>Categoría · {{ change[0] }} → {{ change[1] }}</small>
                  }
                  @if (row.above_limit) {
                    <small>Supera el límite configurado</small>
                  }
                  @if (row.problem) {
                    <small>{{ row.problem }}</small>
                  }
                  @if (row.matched) {
                    <small>{{ row.matched }}</small>
                  }
                  @if (row.duplicate) {
                    <mat-checkbox
                      [id]="'sale-' + row.row"
                      [checked]="!!row.included"
                      [disabled]="busy() || staleReview() || readOnly()"
                      (change)="decide(row, $event)"
                      >Es otra venta · incluir fila {{ row.row }}</mat-checkbox
                    >
                  }
                  <small>{{ row.included ? "Incluida" : "Excluida" }}</small>
                </span>
              </li>
            }
          </ul>
          <div class="workflow-actions">
            <button
              mat-button
              [disabled]="busy() || page() === 0"
              (click)="page.update(previous)"
            >
              Anterior
            </button>
            <button
              mat-button
              [disabled]="busy() || (page() + 1) * 20 >= visibleRows().length"
              (click)="page.update(next)"
            >
              Siguiente
            </button>
            <span role="status"
              >Página {{ page() + 1 }} de
              {{ Math.ceil(visibleRows().length / 20) || 1 }}</span
            >
          </div>
          <div class="workflow-actions">
            @if (staleReview()) {
              <button
                mat-flat-button
                id="import-recheck"
                [disabled]="busy()"
                (click)="reloadColumns()"
              >
                Volver a comprobar el archivo
              </button>
            } @else {
              <button mat-button [disabled]="busy()" (click)="backToColumns()">
                Volver a las columnas
              </button>
              <button
                mat-flat-button
                [disabled]="
                  busy() ||
                  readOnly() ||
                  !result.valid ||
                  (result.invalid > 0 && !skipInvalid) ||
                  (limitCount() > 0 && !approveLimit)
                "
                (click)="commit(result)"
              >
                Importar {{ result.valid }}
                {{ result.valid === 1 ? "movimiento" : "movimientos" }}
              </button>
            }
          </div>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button
        mat-button
        [disabled]="busy() && !cancellable()"
        (click)="ref.close(changed())"
      >
        {{ cancellable() ? "Cancelar preparación" : "Cerrar" }}
      </button>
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
  private readonly store = inject(BookService);
  readonly code = columnCode;
  readonly ambiguous = computed(() =>
    ambiguousHeaders(this.sheet()?.headers ?? []),
  );
  readonly profileNote = signal("");
  readonly savedProfile = signal<Mapping | null>(null);
  profileKey = "";
  private signature = "";
  private approved: number[] = [];
  net(p: Preview) {
    return BigInt(p.after_cents!) - BigInt(p.before_cents!);
  }
  copyProfile() {
    return { ...this.savedProfile() };
  }

  saveProfile(remove = false) {
    try {
      if (remove) localStorage.removeItem(this.profileKey);
      else
        localStorage.setItem(
          this.profileKey,
          JSON.stringify({ format: this.signature, mapping: this.mapping }),
        );
      this.savedProfile.set(remove ? null : { ...this.mapping });
      this.profileNote.set(
        remove
          ? "Formato eliminado."
          : "Formato guardado. Revisa las muestras antes de reutilizarlo.",
      );
    } catch {
      this.profileNote.set("No se pudo actualizar el formato en este equipo.");
    }
  }

  private async profile(data: Sheet, source: ImportSource) {
    this.profileKey = "";
    this.savedProfile.set(null);
    this.profileNote.set("");
    const book = this.store.book()?.book_id;
    if (!book || !crypto.subtle) return;
    try {
      const identity = await profileIdentity(book, source.path, data);
      this.signature = identity.signature;
      this.profileKey = identity.key;
      this.profileNote.set(
        "Se guarda la asignación por libro, carpeta, extensión y hoja. Las muestras quedan fuera del perfil.",
      );
      const raw = localStorage.getItem(this.profileKey);
      if (!raw) return;
      const saved = readMapping(raw, this.signature, data.headers.length);
      if (!saved)
        this.profileNote.set(
          "Cambió el orden, el separador o las cabeceras. Revisa la asignación.",
        );
      else {
        this.savedProfile.set(saved);
        this.profileNote.set(
          this.ambiguous().length
            ? "Formato repetido. Las columnas ambiguas deben elegirse manualmente."
            : "Formato compatible. Comprueba las unidades y muestras antes de aplicarlo.",
        );
      }
    } catch {
      this.profileNote.set("No se pudo leer el formato local.");
    }
  }

  decide(row: PreviewRow, event: MatCheckboxChange) {
    event.source.checked = !!row.included;
    const approved = this.approved.filter((n) => n !== row.row);
    if (!row.included) approved.push(row.row);
    return this.preview(approved, row.row);
  }
  readonly sheet = signal<Sheet | null>(null);
  readonly review = signal<Preview | null>(null);
  readonly subset = signal("all");
  readonly visibleRows = computed(() => {
    const rows = this.review()?.rows ?? [];
    switch (this.subset()) {
      case "in":
        return rows.filter((row) => row.included);
      case "out":
        return rows.filter((row) => !row.included);
      case "issues":
        return rows.filter((row) => row.problem);
      case "limit":
        return rows.filter((row) => row.above_limit);
      default:
        return rows;
    }
  });
  readonly limitCount = computed(
    () =>
      this.review()?.rows.filter(
        (row) => row.above_limit && row.included !== false,
      ).length ?? 0,
  );
  approveLimit = false;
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
    ambiguous:
      "El orden de algunas fechas es ambiguo. Vuelve a las columnas y elige su formato.",
    mixed:
      "El archivo mezcla fechas con el día y con el mes al principio. Revisa las filas con incidencias.",
    same_day_and_month:
      "Las fechas con barras tienen el mismo número para el día y el mes.",
  };
  readonly dateFormats: Record<DateFormat, string> = {
    auto: "Detectar",
    iso: "AAAA-MM-DD",
    day_first: "Día/mes/año",
    month_first: "Mes/día/año",
  };
  readonly separatorName = (separator: string) =>
    separator === ";"
      ? "Punto y coma"
      : separator === "\t"
        ? "Tabulador"
        : "Coma";
  source?: ImportSource;
  mapping: Mapping = {};
  skipInvalid = false;
  private operation = crypto.randomUUID();

  readonly fields = importFields;

  private async run(task: () => Promise<void>, cancellable = false) {
    if (this.busy()) return;
    this.busy.set(true);
    this.cancellable.set(cancellable);
    this.ref.disableClose = !cancellable;
    this.error.set("");
    try {
      await task();
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
      this.cancellable.set(false);
      this.ref.disableClose = false;
    }
  }

  choose() {
    return this.run(async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        filters: [{ name: "Excel y CSV", extensions: ["xlsx", "csv"] }],
      });
      if (typeof path !== "string" || this.destroy.destroyed) return;
      await this.fetchColumns({ path });
    }, true);
  }

  async changeSource(key: "sheet" | "separator", event: MatSelectChange) {
    const source = this.source;
    if (!source) return;
    event.source.value = source[key] ?? "";
    await this.run(
      () => this.fetchColumns({ ...source, [key]: event.value || undefined }),
      true,
    );
    if (!this.destroy.destroyed)
      afterNextRender(() => event.source.focus(), { injector: this.injector });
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
    this.mapping = suggestImportMapping(data.headers);
    this.approved = [];
    await this.profile(data, source);
    this.skipInvalid = false;
  }

  mappingComplete() {
    return (
      this.mapping.date !== undefined &&
      this.mapping.concept !== undefined &&
      (this.mapping.amount !== undefined) !==
        (this.mapping.debit !== undefined || this.mapping.credit !== undefined)
    );
  }

  async preview(approved: number[] = [], row?: number) {
    await this.run(async () => {
      const review = await call<Preview>("preview_import", {
        source: this.source,
        mapping: this.mapping,
        approved,
      });
      if (row && this.review()?.source_digest !== review.source_digest) {
        this.staleReview.set(true);
        throw Error("El archivo ha cambiado. Vuelve a comprobarlo.");
      }
      if (this.destroy.destroyed) return;
      if (review.fingerprint !== this.review()?.fingerprint) {
        this.approveLimit = false;
        this.operation = crypto.randomUUID();
        this.skipInvalid = false;
      }
      this.approved = approved;
      if (!row) this.subset.set("all");
      this.review.set(review);
      this.page.set(
        row
          ? Math.max(
              0,
              Math.min(
                this.page(),
                Math.ceil(this.visibleRows().length / 20) - 1,
              ),
            )
          : 0,
      );
    }, true);
    if (row && this.visibleRows().some((r) => r.row === row))
      return this.focus("#sale-" + row + " input");
    this.focus(
      this.review() ? "#import-review-heading" : "#import-review-button",
    );
  }

  backToColumns() {
    this.review.set(null);
    this.approved = [];
    this.skipInvalid = false;
    this.focus("#import-review-button");
  }

  async reloadColumns() {
    const source = this.source;
    if (!source) return;
    await this.run(() => this.fetchColumns(source), true);
    this.focus(
      this.staleReview() ? "#import-recheck" : "#import-review-button",
    );
  }

  private focus(selector: string) {
    if (!this.destroy.destroyed)
      afterNextRender(
        () => {
          this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
        },
        { injector: this.injector },
      );
  }

  commit(result: Preview) {
    const source = this.source;
    if (
      !source ||
      this.staleReview() ||
      this.readOnly() ||
      result !== this.review() ||
      !result.valid ||
      (result.invalid > 0 && !this.skipInvalid) ||
      (this.limitCount() && !this.approveLimit)
    )
      return;
    return this.run(async () => {
      try {
        await call("commit_import", {
          request: {
            source,
            mapping: this.mapping,
            operation: this.operation,
            fingerprint: result.fingerprint,
            approved: this.approved,
            skip_invalid: this.skipInvalid,
          },
        });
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

  showHistory() {
    return this.run(async () => {
      this.remove.set(null);
      this.history.set(await call("import_batches"));
    });
  }

  reverse(batch: ImportBatch) {
    if (this.readOnly() || this.remove() !== batch) return;
    return this.run(async () => {
      const key = batch.id + ":" + (batch.reversed_at ?? "active");
      const operation = this.reversalOperations.get(key) ?? crypto.randomUUID();
      this.reversalOperations.set(key, operation);
      await call("mutate", {
        action: batch.reversed_at
          ? {
              type: "recover_batch",
              operation,
              id: batch.id,
              reversed_at: batch.reversed_at,
            }
          : { type: "reverse_import", operation, id: batch.id },
      });
      this.reversalOperations.delete(key);
      this.changed.set(true);
      this.remove.set(null);
      try {
        this.history.set(await call("import_batches"));
      } catch {
        this.history.set(null);
        this.error.set(
          "Lote actualizado. Pulsa Historial de importación para actualizar la lista.",
        );
      }
    });
  }
}
