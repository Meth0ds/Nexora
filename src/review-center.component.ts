import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from "@angular/core";
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from "@angular/material/dialog";
import { MatSelectModule } from "@angular/material/select";
import { MatButtonModule } from "@angular/material/button";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { call, desktop } from "./api";
import { BookService, emptyQuery, errorText } from "./book.service";
import { LicensingService } from "./licensing.service";
import { MatInputModule } from "@angular/material/input";
import { dateLabel, money } from "./money";
import type { Query } from "./types";
import { Icon } from "./ui";

interface Peer {
  id: string;
  version: number;
  date: string;
  concept: string;
  category: string;
  cents: string;
  created: string;
  notes: string;
  boxes: string[];
}
export interface ReviewItem {
  peer?: string;
  id: string;
  date: string;
  label: string;
  reasons: string[];
}
export type ReviewChoice = ReviewItem | "copies" | "recurrences" | "tasks";
export interface ReviewContext {
  query: Query;
  filtered: boolean;
  reason: string;
  recurring: number;
  focus: string;
  position: number;
}
@Component({
  imports: [
    MatInputModule,
    MatSelectModule,
    MatDialogModule,
    MatButtonModule,
    MatButtonToggleModule,
    Icon,
  ],
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
      }
      mat-dialog-content {
        flex: 1;
        min-height: 0;
        max-height: none;
        scrollbar-gutter: stable;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 10px 20px;
      }
      h2 {
        margin: 0;
        color: var(--navy);
        font-size: 21px;
      }
      .comparison {
        background: var(--surface-subtle);
        padding: 16px;
        border-radius: var(--radius-surface);
        overflow-wrap: anywhere;
      }
      .pair {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 215px), 1fr));
        gap: 10px;
      }
      .pair article {
        border: 1px solid var(--line);
        border-radius: var(--radius-surface);
        padding: 12px;
        background: var(--surface);
      }
      .pair small {
        display: block;
        margin: 6px 0;
      }
      .comparison mat-form-field {
        display: flex;
        margin-block: 14px;
      }
      .issue {
        display: flex;
        align-items: center;
        gap: 10px;
        padding-block: 12px;
        border-top: 1px solid var(--line);
        flex-wrap: wrap;
      }
      .issue div {
        flex: 1;
        min-width: 130px;
        overflow-wrap: anywhere;
      }
      .issue small {
        display: block;
        color: var(--muted);
        line-height: 1.55;
      }
      strong {
        color: var(--text);
        font-size: 14px;
      }
      p {
        margin-block: 14px;
        font-size: 14px;
      }
      mat-dialog-content > mat-form-field {
        display: flex;
        margin-top: 18px;
      }
      @media (width < 440px) {
        :host mat-button-toggle-group {
          display: flex;
          flex-direction: column;
          align-items: stretch;
          border-radius: var(--radius-surface);
        }
      }
      mat-button-toggle-group {
        max-width: 100%;
        font-size: 13px;
      }
    `,
  ],
  template: `
    <header>
      <h2 id="review-title">Centro de revisión</h2>
      <button
        mat-icon-button
        [disabled]="saving()"
        aria-label="Cerrar revisión"
        mat-dialog-close
      >
        <nx-icon name="close" />
      </button>
    </header>
    <mat-dialog-content>
      <mat-button-toggle-group
        aria-label="Alcance de revisión"
        [disabled]="saving()"
        [value]="filtered()"
        (change)="load($event.value)"
      >
        <mat-button-toggle [value]="false">Todo el libro</mat-button-toggle>
        <mat-button-toggle [value]="true">Consulta actual</mat-button-toggle>
      </mat-button-toggle-group>
      @if (desktop) {
        <button mat-button [disabled]="saving()" (click)="open('tasks')">
          Tareas y recordatorios
        </button>
      }
      @if (backup()) {
        <div class="issue">
          <div>
            <strong>Revisar copias de seguridad</strong
            ><small>Todo el libro</small>
          </div>
          <button mat-button (click)="open('copies')">Revisar copias</button>
        </div>
      }
      @if (!filtered() && data.recurring) {
        <div class="issue">
          <div>
            <strong>Recurrentes pendientes ({{ data.recurring }})</strong>
          </div>
          <button mat-button (click)="open('recurrences')">
            Ver recurrentes
          </button>
        </div>
      }
      @if (busy()) {
        <p role="status">Revisando el libro…</p>
      } @else if (error()) {
        <p role="alert">{{ error() }}</p>
        <button mat-button (click)="load(filtered())">Reintentar</button>
      } @else {
        @if (reasons().length) {
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Motivo de revisión</mat-label>
            <mat-select
              [disabled]="saving()"
              [value]="reason()"
              (selectionChange)="
                collapse(); reason.set($event.value); limit.set(50)
              "
            >
              <mat-option value="">Todos los motivos</mat-option>
              @for (option of reasons(); track option) {
                <mat-option [value]="option">{{ option }}</mat-option>
              }
            </mat-select>
          </mat-form-field>
        }
        <p role="status">
          {{
            visible().length === 1
              ? "1 elemento para revisar"
              : visible().length + " movimientos y cierres para revisar"
          }}
        </p>
        @for (item of visible().slice(0, limit()); track item.id || item.date) {
          <div class="issue">
            <div>
              <small>{{ date(item.date) }}</small
              ><strong>{{ item.label }}</strong
              ><small>{{ item.reasons.join(" · ") }}</small>
            </div>
            @if (item.peer) {
              <button
                mat-stroked-button
                [disabled]="saving()"
                [attr.aria-expanded]="expanded() === item.id"
                (click)="expanded() === item.id ? collapse() : compare(item)"
              >
                {{ expanded() === item.id ? "Ocultar pareja" : "Ver pareja" }}
              </button>
            }
            <button
              mat-button
              [disabled]="saving()"
              [attr.data-issue]="item.id || item.date"
              (click)="open(item)"
            >
              {{ item.id ? "Ver movimiento" : "Revisar cierre" }}
            </button>
          </div>
          @if (expanded() === item.id && item.peer) {
            <section class="comparison" aria-label="Comparar ventas">
              @if (pairError()) {
                <p role="alert">{{ pairError() }}</p>
              }
              @if (pair(); as sales) {
                <strong>Misma fecha, clase, concepto e importe</strong>
                <p>
                  Comprueba las cajas y la hora de registro. Confirmar que son
                  distintas conserva los dos movimientos y su saldo.
                </p>
                <div class="pair">
                  @for (sale of sales; track sale.id) {
                    <article>
                      <strong
                        >{{ sale.concept }} · {{ money(sale.cents) }}</strong
                      >
                      <small
                        >{{ date(sale.date) }} ·
                        {{ sale.category || "Sin categoría" }}</small
                      >
                      <small>{{
                        sale.boxes.join(", ") || "Fondo general"
                      }}</small>
                      <small
                        >Registrado {{ stamp(sale.created) }} · v{{
                          sale.version
                        }}</small
                      >
                      <small>{{ sale.notes }}</small>
                      @if (filtered() && !inside().has(sale.id)) {
                        <small>Coincidencia fuera del filtro</small>
                      }
                      <button
                        mat-button
                        [disabled]="saving()"
                        (click)="openSale(sale)"
                      >
                        Consultar registro
                      </button>
                    </article>
                  }
                </div>
                @if (!readOnly()) {
                  <mat-form-field
                    appearance="outline"
                    subscriptSizing="dynamic"
                  >
                    <mat-label>Motivo para mantener ambas ventas</mat-label>
                    <input
                      matInput
                      #why
                      maxlength="300"
                      required
                      [disabled]="saving()"
                      (input)="reasonText.set(why.value)"
                    />
                  </mat-form-field>
                  <button
                    mat-flat-button
                    [disabled]="saving() || !reasonText().trim()"
                    (click)="resolve(sales)"
                  >
                    Son ventas distintas
                  </button>
                }
              } @else if (!pairError()) {
                <p role="status">Cargando coincidencia…</p>
              }
              <button mat-button [disabled]="saving()" (click)="collapse()">
                Revisar después
              </button>
            </section>
          }
        }
        @if (visible().length > limit()) {
          <button mat-button (click)="limit.set(limit() + 50)">Ver más</button>
        }
      }
    </mat-dialog-content>
  `,
})
export class ReviewCenterComponent {
  readonly desktop = desktop;
  private readonly store = inject(BookService);
  readonly data = inject<ReviewContext>(MAT_DIALOG_DATA);
  readonly ref = inject(MatDialogRef<ReviewCenterComponent>);
  readonly filtered = signal(this.data.filtered);
  readonly busy = signal(false);
  readonly error = signal("");
  readonly money = money;
  readonly readOnly = inject(LicensingService).readOnly;
  readonly expanded = signal("");
  readonly saving = signal(false);
  readonly pair = signal<[Peer, Peer] | null>(null);
  readonly pairError = signal("");
  readonly reasonText = signal("");
  readonly inside = computed(() => new Set(this.items().map((i) => i.id)));
  private comparison = 0;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  stamp(value: string) {
    return new Date(value).toLocaleString("es-ES");
  }
  collapse() {
    this.comparison++;
    this.expanded.set("");
    this.pair.set(null);
    this.pairError.set("");
    this.reasonText.set("");
  }
  async compare(item: ReviewItem) {
    this.collapse();
    this.expanded.set(item.id);
    const token = this.comparison;
    try {
      const data = await call<[Peer, Peer]>("book_control", {
        pair: [item.id, item.peer],
      });
      if (token !== this.comparison || this.destroy.destroyed) return;
      this.pair.set(data);
      afterNextRender(
        () => {
          if (token !== this.comparison) return;
          const panel =
            this.host.nativeElement.querySelector<HTMLElement>(".comparison");
          const content = panel?.closest("mat-dialog-content");
          if (!panel || !content) return;
          const { height, bottom, top } = panel.getBoundingClientRect();
          const bounds = content.getBoundingClientRect();
          const offset =
            height > bounds.height
              ? top - bounds.top
              : bottom - bounds.bottom + 12;
          if (offset > 0) content.scrollTop += offset;
        },
        { injector: this.injector },
      );
    } catch (e) {
      if (token === this.comparison) this.pairError.set(errorText(e));
    }
  }
  openSale(sale: Peer) {
    this.open({
      id: sale.id,
      date: sale.date,
      label: sale.concept,
      reasons: [],
    });
  }
  async resolve([a, b]: [Peer, Peer]) {
    if (this.saving() || this.readOnly() || !this.reasonText().trim()) return;
    this.saving.set(true);
    this.ref.disableClose = true;
    const index = this.visible().findIndex((i) => i.id === a.id);
    try {
      await this.store.mutate({
        type: "resolve_pair",
        operation: crypto.randomUUID(),
        left: a.id,
        right: b.id,
        versions: [a.version, b.version],
        reason: this.reasonText().trim(),
      });
      await this.load(this.filtered());
      requestAnimationFrame(() => {
        const buttons = document
          .getElementById(this.ref.id)
          ?.querySelectorAll<HTMLElement>("[data-issue]");
        buttons?.[Math.min(index, buttons.length - 1)]?.focus();
      });
    } catch (e) {
      this.pairError.set(errorText(e));
    } finally {
      this.ref.disableClose = false;
      this.saving.set(false);
    }
  }
  readonly reason = signal(this.data.reason || "");
  readonly reasons = computed(() =>
    [...new Set(this.items().flatMap((item) => item.reasons))].sort(),
  );
  readonly visible = computed(() => {
    const reason = this.reason();
    return reason
      ? this.items().filter((item) => item.reasons.includes(reason))
      : this.items();
  });
  readonly limit = signal(50);
  readonly items = signal<ReviewItem[]>([]);
  readonly date = dateLabel;
  readonly backup = computed(() => {
    const b = this.store.book();
    return !!(
      b?.backup_error ||
      b?.backup_status_warning ||
      b?.backup_health?.blocked ||
      b?.backup_health?.local_error ||
      b?.backup_health?.external_error
    );
  });
  private request = 0;
  private opened = false;
  private restoreFocus?: () => void;
  constructor() {
    this.ref.afterOpened().subscribe(() => {
      this.opened = true;
      this.restoreFocus?.();
      this.restoreFocus = undefined;
    });
    void this.load(this.filtered());
  }
  open(choice: ReviewChoice) {
    this.ref.close({
      choice,
      filtered: this.filtered(),
      reason: this.reason(),
      position:
        typeof choice === "string" ? -1 : this.visible().indexOf(choice),
    });
  }
  async load(filtered: boolean) {
    this.collapse();
    const seq = ++this.request;
    this.filtered.set(filtered);
    this.busy.set(true);
    this.error.set("");
    try {
      const query = filtered
        ? this.data.query
        : { ...emptyQuery(), from: "", to: "" };
      const all = await call<ReviewItem[]>("review_items", { query });
      if (seq !== this.request) return;
      this.items.set(all);
      if (!this.reasons().includes(this.reason())) this.reason.set("");
      const items = this.visible();
      const resume = filtered === this.data.filtered && this.data.focus;
      const match = resume
        ? items.findIndex((x) => (x.id || x.date) === this.data.focus)
        : -1;
      const index =
        resume && match < 0
          ? Math.min(this.data.position, items.length - 1)
          : match;
      this.limit.set(Math.max(50, index + 1));
      if (index >= 0) {
        const restore = () =>
          requestAnimationFrame(() => {
            if (seq === this.request)
              document
                .getElementById(this.ref.id)
                ?.querySelectorAll<HTMLElement>("[data-issue]")
                [index]?.focus();
          });
        if (this.opened) restore();
        else this.restoreFocus = restore;
      }
    } catch (e) {
      if (seq === this.request) this.error.set(errorText(e));
    } finally {
      if (seq === this.request) this.busy.set(false);
    }
  }
}
