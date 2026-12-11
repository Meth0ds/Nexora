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
          {{ store.selectedCount() }}
          {{ store.selectedCount() === 1 ? "movimiento seleccionado" : "movimientos seleccionados" }}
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
                >@if (isOutside(e.id)) {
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
      @if (store.ledgerPage() && (start() || hasNext())) {
        <nav aria-label="Páginas de la selección">
          <button mat-button [disabled]="loading() || !start()" (click)="loadPage(-1)">Anterior</button>
          <button mat-button [disabled]="loading() || !hasNext()" (click)="loadPage(1)">Siguiente</button>
        </nav>
      }
      @if (!store.selectedCount()) {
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
          loading() || !!error() || !store.selectedCount() || !!unavailable()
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
  readonly start = signal(0);
  readonly hasNext = signal(false);
  private readonly nativeOutside = signal(new Set<string>());
  money = money;
  labels = kindLabels;
  sign = sign;
  BigInt = BigInt;
  dateLabel = dateLabel;
  groups = computed(() => {
    const map = new Map<string, EntryView[]>();
    for (const e of this.entries()) {
      if (!this.store.ledgerPage() && !this.store.selected().has(e.id)) continue;
      const list = map.get(e.date) ?? [];
      list.push(e);
      map.set(e.date, list);
    }
    return [...map]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, entries]) => ({ date, entries }));
  });
  availableIds = computed(() => new Set(this.entries().map((e) => e.id)));
  readonly totals = computed(() => this.loading() || this.error() ? null : this.store.ledgerPage() ? this.store.selectedDayTotals() : sameDaySelectionTotals(
    this.store.selected(),
    new Map(this.entries().map((entry) => [entry.id, entry])),
  ));
  isOutside(id: string) {
    return this.store.ledgerPage() ? this.nativeOutside().has(id) : this.store.selectedOutside().has(id);
  }
  outsideCount = computed(() => {
    if (this.store.ledgerPage()) return this.store.selectedOutsideCount();
    const available = this.availableIds();
    return [...this.store.selectedOutside()].filter((id) => available.has(id)).length;
  });
  unavailable = computed(
    () => this.store.ledgerPage() ? 0 :
      [...this.store.selected()].filter((id) => !this.availableIds().has(id))
        .length,
  );
  constructor() {
    void this.load();
  }
  async remove(id: string) {
    const entries = this.groups().flatMap((group) => group.entries);
    const index = entries.findIndex((entry) => entry.id === id);
    const next = entries[index + 1] ?? entries[index - 1];
    await this.store.toggle(id);
    if (this.store.ledgerPage()) {
      if (this.start() >= this.store.selectedCount()) this.start.set(Math.max(0, this.start() - 200));
      await this.load();
    }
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
      const page = this.store.ledgerPage();
      const selection = this.store.nativeSelection();
      if (page && selection) {
        const result = await api.reviewLedgerSelection(page.cursor.view, selection.version, this.start());
        if (!this.destroy.destroyed) {
          this.entries.set(result.entries);
          this.hasNext.set(result.has_next);
          this.nativeOutside.set(new Set(result.outside));
        }
        return;
      }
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
  loadPage(delta: number) {
    this.start.update((start) => Math.max(0, start + delta * 200));
    void this.load();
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
