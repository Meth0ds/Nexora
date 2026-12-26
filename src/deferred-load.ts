import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  signal,
  viewChild,
  type OnInit,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";

// Angular shares a failed @defer dependency across instances of its template.
// Only activate the block after a successful import. The module cache serves
// Angular's generated import without a second network request.
const features = {
  month: {
    label: "el calendario mensual",
    load: () => import("./month-field.component"),
  },
  range: {
    label: "el rango de fechas",
    load: () => import("./date-range.component"),
  },
  jump: {
    label: "el calendario del registro",
    load: () => import("./date-field.component"),
  },
  day: {
    label: "la vista del día",
    load: () => import("./day-view.component"),
  },
  filters: {
    label: "los filtros activos",
    load: () => import("@angular/material/chips"),
  },
  attachments: {
    label: "los comprobantes",
    load: () => import("./movement-attachments.component"),
  },
  catalog: {
    label: "la recuperación del catálogo",
    load: () => import("./catalog-recovery.component"),
  },
  setup: {
    label: "el asistente de apertura",
    load: () => import("./setup.component"),
  },
  license: { label: "la licencia", load: () => import("./license.component") },
};

@Component({
  selector: "nx-deferred-load",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule],
  styles: `
    :host {
      display: contents;
    }
    .load-error {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 8px 16px;
    }
    [role="alert"] {
      color: var(--danger-text);
    }
  `,
  template: `
    @if (failed() && active()) {
      <div
        [class.boot-screen]="feature() === 'catalog' || feature() === 'setup'"
      >
        <div class="load-error">
          <span role="alert">
            No se pudo cargar {{ label }}.
            @if (failures() > 1) {
              Si el problema continúa, guarda tus cambios antes de volver a
              abrir Nexora.
            }
          </span>
          <button
            #retry
            type="button"
            mat-stroked-button
            disabledInteractive
            [disabled]="pending()"
            (click)="load()"
          >
            Reintentar
          </button>
          @if (pending()) {
            <span role="status">Cargando…</span>
          }
        </div>
      </div>
    }
  `,
})
export class DeferredLoad implements OnInit {
  readonly feature = input.required<keyof typeof features>();
  readonly active = input(true);
  readonly ready = signal(false);
  protected readonly pending = signal(false);
  protected readonly failures = signal(0);
  readonly failed = computed(() => this.failures() > 0 && !this.ready());
  protected get label() {
    return features[this.feature()].label;
  }
  private readonly retry = viewChild("retry", {
    read: ElementRef<HTMLButtonElement>,
  });
  private readonly destroy = inject(DestroyRef);

  constructor() {
    afterRenderEffect(() => {
      const button = this.retry()?.nativeElement;
      if (button && this.feature() !== "filters") button.focus();
    });
  }

  ngOnInit() {
    void this.load();
  }

  protected async load() {
    if (this.pending() || this.ready()) return;
    this.retry()?.nativeElement.focus();
    this.pending.set(true);
    try {
      await features[this.feature()].load();
      if (!this.destroy.destroyed) this.ready.set(true);
    } catch {
      if (!this.destroy.destroyed) this.failures.update((count) => count + 1);
    } finally {
      if (!this.destroy.destroyed) this.pending.set(false);
    }
  }
}
