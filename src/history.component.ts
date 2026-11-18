import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
} from "@angular/core";
import { MAT_DIALOG_DATA } from "@angular/material/dialog";
import { UI, ErrorMessage } from "./ui";
import { api } from "./api";
import { BookService, errorText } from "./book.service";
import { kindLabels } from "./domain";
import { dateLabel, money } from "./money";
import type { Audit, Kind } from "./types";
import { reportLabels, type ReportKind } from "./report-model";
@Component({
  standalone: true,
  imports: [...UI, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./history.component.scss",
  template: `<h2 mat-dialog-title>
      {{ data.id ? "Historial del movimiento" : "Historial del libro" }}
    </h2>
    <mat-dialog-content
      ><p class="muted">
        Los cambios se conservan aunque corrijas fechas anteriores.
      </p>
      <nx-error [message]="error()" />
      @if (loading()) {
        <mat-progress-bar
          mode="indeterminate"
          aria-label="Cargando historial"
        />
      }
      @for (item of items(); track item.id) {
        <article class="history-item">
          <div>
            <strong>{{ actionLabel(item.action) }}</strong
            ><time [attr.datetime]="item.occurred_at"
              ><span class="sr-only">Fecha del cambio: </span
              >{{ date(item.occurred_at) }}</time
            >
          </div>
          @for (change of changes(item); track change.key) {
            <dl class="history-change">
              <dt>{{ change.label }}</dt>
              <dd>
                <span class="before"
                  ><small>Antes</small>{{ change.before }}</span
                >
                <span class="after"
                  ><small>Después</small>{{ change.after }}</span
                >
              </dd>
            </dl>
          } @empty {
            <p class="help">Operación registrada en el libro.</p>
          }
        </article>
      } @empty {
        @if (!loading() && !error()) {
          <p>No hay cambios que mostrar.</p>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (hasMore() || error() || historyActionUsed()) {
        <button
          mat-stroked-button
          disabledInteractive
          [disabled]="loading() || (!hasMore() && !error())"
          (click)="loadEarlier()"
        >
          {{
            loading()
              ? "Cargando cambios…"
              : error()
                ? "Reintentar historial"
                : hasMore()
                  ? "Ver cambios anteriores"
                  : "No hay más cambios"
          }}
        </button>
      }
      <button mat-button mat-dialog-close>Cerrar</button>
    </mat-dialog-actions>`,
})
export class HistoryComponent {
  data = inject<{ id: string | null }>(MAT_DIALOG_DATA);
  store = inject(BookService);
  items = signal<Audit[]>([]);
  error = signal("");
  loading = signal(false);
  hasMore = signal(false);
  historyActionUsed = signal(false);
  labels: Record<string, string> = {
    date: "Fecha contable",
    position: "Orden",
    kind: "Clase",
    concept: "Concepto",
    cents: "Importe",
    category: "Categoría",
    notes: "Observaciones",
    boxes: "Cajas",
    allocations: "Desglose",
    voided: "Anulado",
    business: "Negocio",
    opening_date: "Fecha de apertura",
    opening_cents: "Efectivo inicial",
    backup_dir: "Carpeta de copias",
    retention: "Copias conservadas",
    check_updates: "Buscar actualizaciones",
    name: "Nombre de caja",
    active: "Activa",
    source: "Archivo de copia",
    paper: "Papel",
    landscape: "Orientación horizontal",
    corporate: "Estilo corporativo (preferencia antigua)",
    breakdown: "Mostrar desglose por caja",
  };
  constructor() {
    void this.load();
  }
  loadEarlier() {
    if (this.loading() || (!this.hasMore() && !this.error())) return;
    this.historyActionUsed.set(true);
    void this.load();
  }
  private async load() {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set("");
    try {
      const page = await api.history(
        this.data.id,
        this.items().at(-1)?.id ?? null,
      );
      this.items.update((items) => [...items, ...page]);
      this.hasMore.set(page.length === 100);
    } catch (error) {
      this.error.set(errorText(error));
    } finally {
      this.loading.set(false);
    }
  }
  date = (v: string) => new Date(v).toLocaleString("es-ES");
  actions: Record<string, string> = {
    creación: "Movimiento creado",
    edición: "Movimiento editado",
    anulación: "Movimiento anulado",
    recuperación: "Movimiento recuperado",
    orden: "Orden modificado",
    ajustes: "Ajustes modificados",
    apertura: "Apertura del libro",
    caja: "Caja modificada",
    restauración: "Copia restaurada",
    "preferencias de informe": "Preferencias de informe",
    "recuperación al iniciar": "Recuperación al iniciar",
  };
  actionLabel = (v: string) => this.actions[v] ?? v;
  display(key: string, value: unknown): string {
    if (value === null || value === undefined || value === "") return "—";
    if (typeof value === "boolean") return value ? "Sí" : "No";
    if (key === "date" || key === "opening_date")
      return dateLabel(String(value));
    if (key === "cents" || key === "opening_cents") return money(String(value));
    if (key === "kind") return kindLabels[value as Kind] ?? String(value);
    if (key === "boxes" && Array.isArray(value))
      return value
        .map(
          (id) => this.store.book()?.boxes.find((b) => b.id === id)?.name ?? id,
        )
        .join(" + ");
    if (key === "allocations" && Array.isArray(value))
      return (
        value
          .map(
            (a) =>
              `${this.store.book()?.boxes.find((b) => b.id === a.box_id)?.name ?? a.box_id}: ${money(a.cents)}`,
          )
          .join(" · ") || "Sin desglose"
      );
    return String(value);
  }
  changes(item: Audit) {
    let before: Record<string, unknown>, after: Record<string, unknown>;
    try {
      before = JSON.parse(item.before_json ?? "{}") ?? {};
      after = JSON.parse(item.after_json ?? "{}") ?? {};
    } catch {
      return [
        {
          key: "invalid",
          label: "Detalle del evento",
          before: "—",
          after: "El detalle de este evento no se puede interpretar.",
        },
      ];
    }
    const preferences = item.action === "preferencias de informe";
    const display = (key: string, value: unknown) =>
      preferences && key === "kind"
        ? (reportLabels[value as ReportKind] ?? String(value ?? "—"))
        : this.display(key, value);
    return Object.keys(this.labels)
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      .map((key) => ({
        key,
        label:
          preferences && key === "kind"
            ? "Tipo de informe"
            : preferences && key === "notes"
              ? "Mostrar observaciones"
              : this.labels[key],
        before: display(key, before[key]),
        after: display(key, after[key]),
      }));
  }
}
