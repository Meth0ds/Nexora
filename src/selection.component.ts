import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonModule } from "@angular/material/button";
import {
  Component,
  ChangeDetectionStrategy,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  signal,
} from "@angular/core";
import { MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { api } from "./api";
import { kindLabels, sign } from "./domain";
import { dateLabel, money } from "./money";
import type { EntryView } from "./types";
import { SelectionTotalsComponent } from "./selection-totals.component";
import { sameDaySelectionTotals } from "./selection-totals";
@Component({
  standalone: true,
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatProgressBarModule,
    ErrorMessage,
    SelectionTotalsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./selection.component.scss",
  template: `<h2 class="dialog-heading" mat-dialog-title id="selection-title" tabindex="-1">Revisar selección</h2>
    <mat-dialog-content
      ><div class="selection-summary" role="status">
        <strong>
          {{ store.selected().size }}
          {{ store.selected().size === 1 ? "movimiento seleccionado" : "movimientos seleccionados" }}
        </strong>
        @if (outsideCount(); as count) {
          <span>
            {{ count }} fuera de la consulta actual.
            {{ count === 1 ? "Sigue en la selección." : "Siguen en la selección." }}
          </span>
        }
      </div>
      <nx-error [message]="error()" heading="No se ha podido cargar la selección" />
      @if (error()) {
        <button mat-stroked-button (click)="load()">Reintentar</button>
      }
      @if (loading()) {
        <mat-progress-bar
          mode="indeterminate"
          aria-label="Cargando selección"
        />
      }
      @for (group of groups(); track group.date) {
        <section class="selection-group">
          <h3>{{ dateLabel(group.date) }}</h3>
          @for (e of group.entries; track e.id) {
            <div class="selection-row" [attr.data-selection-id]="e.id">
              <mat-checkbox
                [checked]="true"
                [aria-label]="'Quitar de la selección ' + e.concept"
                (change)="remove(e.id)"
              /><span
                >{{ e.concept
                }}<small class="selection-kind"
                  >{{ labels[e.kind]
                  }}{{
                      e.voided ? " · Anulado · Sin efecto en el fondo" : ""
                  }}</small
                >@if (store.selectedOutside().has(e.id)) {
                  <small class="selection-location">Fuera de la consulta actual</small>
                }</span
              ><strong
                [class.negative]="!e.voided && sign(e.kind) < 0"
                [class.voided]="e.voided"
                >{{ money(BigInt(e.cents) * BigInt(sign(e.kind))) }}</strong
              >
            </div>
          }
        </section>
      }
      @if (!store.selected().size) {
        <p class="selection-empty">Selecciona movimientos en el libro para preparar un informe.</p>
      }
      @if (!loading() && !error() && unavailable()) {
        <p class="notice">
          {{ unavailable() }} registros ya no están disponibles para el informe.
        </p>
        <button mat-button (click)="removeUnavailable()">
          Quitar registros no disponibles
        </button>
      }</mat-dialog-content
    ><mat-dialog-actions align="end">
      @if (totals(); as summary) { <nx-selection-totals [totals]="summary" /> }
      <button mat-button data-selection-return (click)="ref.close()">
        Volver al libro</button
      ><button
        mat-flat-button
        [disabled]="
          loading() || !!error() || !store.selected().size || !!unavailable()
        "
        (click)="ref.close('report')"
      >
        Preparar informe
      </button></mat-dialog-actions
    >`,
})
export class SelectionComponent {
  store = inject(BookService);
  ref = inject(MatDialogRef<SelectionComponent>);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroy = inject(DestroyRef);
  loading = signal(false);
  error = signal("");
  entries = signal<EntryView[]>([]);
  money = money;
  labels = kindLabels;
  sign = sign;
  BigInt = BigInt;
  dateLabel = dateLabel;
  groups = computed(() => {
    const map = new Map<string, EntryView[]>();
    for (const e of this.entries()) {
      if (!this.store.selected().has(e.id)) continue;
      const list = map.get(e.date) ?? [];
      list.push(e);
      map.set(e.date, list);
    }
    return [...map]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, entries]) => ({ date, entries }));
  });
  availableIds = computed(() => new Set(this.entries().map((e) => e.id)));
  readonly totals = computed(() => this.loading() || this.error() ? null : sameDaySelectionTotals(
    this.store.selected(),
    new Map(this.entries().map((entry) => [entry.id, entry])),
  ));
  outsideCount = computed(() => {
    const available = this.availableIds();
    return [...this.store.selectedOutside()].filter((id) => available.has(id)).length;
  });
  unavailable = computed(
    () =>
      [...this.store.selected()].filter((id) => !this.availableIds().has(id))
        .length,
  );
  constructor() {
    void this.load();
  }
  remove(id: string) {
    const entries = this.groups().flatMap((group) => group.entries);
    const index = entries.findIndex((entry) => entry.id === id);
    const next = entries[index + 1] ?? entries[index - 1];
    this.store.toggle(id);
    requestAnimationFrame(() => {
      if (this.destroy.destroyed) return;
      const target = next
        ? this.host.nativeElement.querySelector<HTMLElement>(
            `[data-selection-id="${CSS.escape(next.id)}"] input`,
          )
        : null;
      (target ?? this.returnButton())?.focus();
    });
  }
  async load() {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set("");
    try {
      const { entries } = await api.snapshot(
        this.store.query(),
        [...this.store.selected()],
        "custom",
        false,
      );
      if (!this.destroy.destroyed) this.entries.set(entries);
    } catch (e) {
      if (!this.destroy.destroyed) this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }
  removeUnavailable() {
    this.store.selected.update(
      (ids) => new Set([...ids].filter((id) => this.availableIds().has(id))),
    );
    this.returnButton()?.focus();
  }
  private returnButton() {
    return this.host.nativeElement.querySelector<HTMLElement>(
      "[data-selection-return]",
    );
  }
}
