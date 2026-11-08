import {
  Component,
  ChangeDetectionStrategy,
  computed,
  inject,
  signal,
} from "@angular/core";
import { MatDialogRef } from "@angular/material/dialog";
import { UI, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { api } from "./api";
import { kindLabels, sign } from "./domain";
import { dateLabel, money } from "./money";
import type { EntryView } from "./types";
@Component({
  standalone: true,
  imports: [...UI, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./selection.component.scss",
  template: `<h2 mat-dialog-title>Revisar selección</h2>
    <mat-dialog-content
      ><p class="muted">
        {{ store.selected().size }} seleccionados. Puedes quitar movimientos
        antes de preparar el informe.
      </p>
      <nx-error [message]="error()" />
      @if (error()) {
        <button mat-stroked-button (click)="load()">Reintentar</button>
      }
      @if (loading()) {
        <mat-progress-bar mode="indeterminate" />
      }
      @for (group of groups(); track group.date) {
        <section class="selection-group">
          <h3>{{ dateLabel(group.date) }}</h3>
          @for (e of group.entries; track e.id) {
            <div class="selection-row">
              <mat-checkbox
                [checked]="true"
                [aria-label]="'Quitar de la selección ' + e.concept"
                (change)="store.toggle(e.id)"
              /><span
                >{{ e.concept
                }}<small class="selection-kind">{{
                  labels[e.kind]
                }}</small></span
              ><strong>{{
                money(BigInt(e.cents) * BigInt(sign(e.kind)))
              }}</strong>
            </div>
          }
        </section>
      }
      @if (!loading() && unavailable()) {
        <p class="notice">
          {{ unavailable() }} registros ya no están disponibles para el informe.
        </p>
        <button mat-button (click)="removeUnavailable()">
          Quitar registros no disponibles
        </button>
      }</mat-dialog-content
    ><mat-dialog-actions align="end"
      ><button mat-button (click)="ref.close()">Volver al libro</button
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
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([date, entries]) => ({ date, entries }));
  });
  unavailable = computed(
    () =>
      [...this.store.selected()].filter(
        (id) => !this.entries().some((e) => e.id === id),
      ).length,
  );
  constructor() {
    void this.load();
  }
  async load() {
    this.loading.set(true);
    this.error.set("");
    try {
      this.entries.set(
        (
          await api.snapshot(
            this.store.query(),
            [...this.store.selected()],
            "custom",
          )
        ).entries,
      );
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }
  removeUnavailable() {
    this.store.selected.update(
      (ids) =>
        new Set(
          [...ids].filter((id) => this.entries().some((e) => e.id === id)),
        ),
    );
  }
}
