import { Component, computed, inject, signal } from "@angular/core";
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from "@angular/material/dialog";
import { MatButtonModule } from "@angular/material/button";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { call } from "./api";
import { BookService, emptyQuery, errorText } from "./book.service";
import { dateLabel } from "./money";
import type { Query } from "./types";
import { Icon } from "./ui";

export interface ReviewItem {
  id: string;
  date: string;
  label: string;
  reasons: string[];
}
export type ReviewChoice = ReviewItem | "copies" | "recurrences";
export interface ReviewContext {
  query: Query;
  filtered: boolean;
  recurring: number;
  focus: string;
  position: number;
}
@Component({
  imports: [MatDialogModule, MatButtonModule, MatButtonToggleModule, Icon],
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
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
      mat-button-toggle-group {
        max-width: 100%;
        font-size: 13px;
      }
    `,
  ],
  template: `
    <header>
      <h2 id="review-title">Centro de revisión</h2>
      <button mat-icon-button aria-label="Cerrar revisión" mat-dialog-close>
        <nx-icon name="close" />
      </button>
    </header>
    <mat-dialog-content>
      <mat-button-toggle-group
        aria-label="Alcance de revisión"
        [value]="filtered()"
        (change)="load($event.value)"
      >
        <mat-button-toggle [value]="false">Todo el libro</mat-button-toggle>
        <mat-button-toggle [value]="true">Consulta actual</mat-button-toggle>
      </mat-button-toggle-group>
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
        <p role="status">
          {{ items().length }} movimientos y cierres para revisar
        </p>
        @for (item of items().slice(0, limit()); track item.id || item.date) {
          <div class="issue">
            <div>
              <small>{{ date(item.date) }}</small
              ><strong>{{ item.label }}</strong
              ><small>{{ item.reasons.join(" · ") }}</small>
            </div>
            <button
              mat-button
              [attr.data-issue]="item.id || item.date"
              (click)="open(item)"
            >
              {{ item.id ? "Ver movimiento" : "Revisar cierre" }}
            </button>
          </div>
        }
        @if (items().length > limit()) {
          <button mat-button (click)="limit.set(limit() + 50)">Ver más</button>
        }
      }
    </mat-dialog-content>
  `,
})
export class ReviewCenterComponent {
  private readonly store = inject(BookService);
  readonly data = inject<ReviewContext>(MAT_DIALOG_DATA);
  readonly ref = inject(MatDialogRef<ReviewCenterComponent>);
  readonly filtered = signal(this.data.filtered);
  readonly busy = signal(false);
  readonly error = signal("");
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
      position: typeof choice === "string" ? -1 : this.items().indexOf(choice),
    });
  }
  async load(filtered: boolean) {
    const seq = ++this.request;
    this.filtered.set(filtered);
    this.busy.set(true);
    this.error.set("");
    try {
      const query = filtered
        ? this.data.query
        : { ...emptyQuery(), from: "", to: "" };
      const items = await call<ReviewItem[]>("review_items", { query });
      if (seq !== this.request) return;
      this.items.set(items);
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
