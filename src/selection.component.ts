import { DeviceSettings } from "./device-preferences";
import { inject as injectDevice } from "@angular/core";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonModule } from "@angular/material/button";
import {
  Component,
  ChangeDetectionStrategy,
  afterNextRender,
  computed,
  DestroyRef,
  ElementRef,
  Injector,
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
  template: `<h2
      class="dialog-heading"
      mat-dialog-title
      id="selection-title"
      tabindex="-1"
    >
      Revisar selección
    </h2>
    <mat-dialog-content
      ><div class="selection-summary" role="status">
        <strong>
          {{ store.selectedCount() }}
          {{
            store.selectedCount() === 1
              ? "movimiento seleccionado"
              : "movimientos seleccionados"
          }}
        </strong>
        @if (outsideCount(); as count) {
          <span>
            {{ count }} fuera de la consulta actual.
            {{
              count === 1 ? "Sigue en la selección." : "Siguen en la selección."
            }}
          </span>
        }
      </div>
      <nx-error
        [message]="error()"
        heading="No se ha podido actualizar la selección"
      />
      @if (error()) {
        <button
          mat-stroked-button
          id="selection-retry"
          disabledInteractive
          [disabled]="loading()"
          (click)="load()"
        >
          Reintentar
        </button>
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
                [disabled]="loading() || store.selectionPending()"
                [aria-label]="'Quitar de la selección ' + e.concept"
                (change)="remove(e.id)"
              /><span
                >{{ e.concept
                }}<small class="selection-kind"
                  >{{ labels[e.kind]
                  }}{{
                    e.voided ? " · Anulado · Sin efecto en el fondo" : ""
                  }}</small
                >
                @if (isOutside(e.id)) {
                  <small class="selection-location"
                    >Fuera de la consulta actual</small
                  >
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
      @if (!error() && store.ledgerPage() && (start() || hasNext())) {
        <nav aria-label="Páginas de la selección">
          <button
            mat-button
            [disabled]="loading() || store.selectionPending() || !start()"
            (click)="loadPage(-1)"
          >
            Anterior
          </button>
          <button
            mat-button
            [disabled]="loading() || store.selectionPending() || !hasNext()"
            (click)="loadPage(1)"
          >
            Siguiente
          </button>
        </nav>
      }
      @if (!store.selectedCount()) {
        <p class="selection-empty">
          Selecciona movimientos en el libro para preparar un informe.
        </p>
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
      @if (totals(); as summary) {
        <nx-selection-totals [totals]="summary" />
      }
      <button mat-button data-selection-return (click)="ref.close()">
        Volver al libro</button
      ><button
        mat-flat-button
        [disabled]="
          loading() ||
          store.selectionPending() ||
          !!error() ||
          !store.selectedCount() ||
          !!unavailable()
        "
        (click)="ref.close('report')"
      >
        Preparar informe
      </button></mat-dialog-actions
    >`,
})
export class SelectionComponent {
  readonly device = injectDevice(DeviceSettings);
  store = inject(BookService);
  ref = inject(MatDialogRef<SelectionComponent>);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private nextFocus?: string;
  loading = signal(false);
  error = signal("");
  entries = signal<EntryView[]>([]);
  readonly start = signal(0);
  readonly hasNext = signal(false);
  private readonly nativeOutside = signal(new Set<string>());
  money = (value: Parameters<typeof money>[0]) =>
    this.device.value().privacy ? "••••" : money(value);
  labels = kindLabels;
  sign = sign;
  BigInt = BigInt;
  dateLabel = dateLabel;
  groups = computed(() => {
    const map = new Map<string, EntryView[]>();
    for (const e of this.entries()) {
      if (!this.store.ledgerPage() && !this.store.selected().has(e.id))
        continue;
      const list = map.get(e.date) ?? [];
      list.push(e);
      map.set(e.date, list);
    }
    return [...map]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, entries]) => ({ date, entries }));
  });
  availableIds = computed(() => new Set(this.entries().map((e) => e.id)));
  readonly totals = computed(() =>
    this.loading() || this.error()
      ? null
      : this.store.ledgerPage()
        ? this.store.selectedDayTotals()
        : sameDaySelectionTotals(
            this.store.selected(),
            new Map(this.entries().map((entry) => [entry.id, entry])),
          ),
  );
  isOutside(id: string) {
    return this.store.ledgerPage()
      ? this.nativeOutside().has(id)
      : this.store.selectedOutside().has(id);
  }
  outsideCount = computed(() => {
    if (this.store.ledgerPage()) return this.store.selectedOutsideCount();
    const available = this.availableIds();
    return [...this.store.selectedOutside()].filter((id) => available.has(id))
      .length;
  });
  unavailable = computed(() =>
    this.store.ledgerPage()
      ? 0
      : [...this.store.selected()].filter((id) => !this.availableIds().has(id))
          .length,
  );
  constructor() {
    void this.load();
  }
  async remove(id: string) {
    if (this.loading() || this.error() || this.store.selectionPending()) return;
    const entries = this.groups().flatMap((group) => group.entries);
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    this.nextFocus = id;
    await this.store.toggle(id, (message) => this.showError(message));
    if (this.destroy.destroyed || this.error()) return;
    this.nextFocus = (entries[index + 1] ?? entries[index - 1])?.id;
    if (this.store.ledgerPage()) {
      if (this.start() >= this.store.selectedCount())
        this.start.set(Math.max(0, this.start() - 200));
      if (this.store.selectedCount()) return this.load(true);
      this.clearPage();
    }
    this.focusAfterLoad();
  }
  private clearPage() {
    this.entries.set([]);
    this.hasNext.set(false);
    this.nativeOutside.set(new Set());
  }
  private showError(message: string) {
    if (this.destroy.destroyed) return;
    // A previous page may include a movement that was already removed.
    this.clearPage();
    this.error.set(message);
    afterNextRender(
      () => {
        this.host.nativeElement
          .querySelector<HTMLElement>("#selection-retry")
          ?.focus();
      },
      { injector: this.injector },
    );
  }
  private focusAfterLoad() {
    const id = this.nextFocus;
    this.nextFocus = undefined;
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const target = id
          ? host.querySelector<HTMLElement>(
              `[data-selection-id="${CSS.escape(id)}"] input`,
            )
          : null;
        (
          target ??
          host.querySelector<HTMLElement>(".selection-row input") ??
          this.returnButton()
        )?.focus();
      },
      { injector: this.injector },
    );
  }
  async load(restoreFocus = false) {
    if (this.loading()) return;
    const retry = !!this.error();
    this.loading.set(true);
    try {
      const page = this.store.ledgerPage();
      const selection = this.store.nativeSelection();
      if (page && selection) {
        const result = await api.reviewLedgerSelection(
          page.cursor.view,
          selection.version,
          this.start(),
        );
        if (this.destroy.destroyed) return;
        this.entries.set(result.entries);
        this.hasNext.set(result.has_next);
        this.nativeOutside.set(new Set(result.outside));
      } else {
        const { entries } = await api.snapshot(
          this.store.query(),
          [...this.store.selected()],
          "custom",
          false,
        );
        if (this.destroy.destroyed) return;
        this.entries.set(entries);
      }
      this.error.set("");
      if (restoreFocus || retry) this.focusAfterLoad();
    } catch (e) {
      this.showError(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }
  loadPage(delta: number) {
    if (this.loading() || this.error() || this.store.selectionPending()) return;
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
