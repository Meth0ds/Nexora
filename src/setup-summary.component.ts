import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatCardModule } from "@angular/material/card";
import { dateLabel, isBookDate, money } from "./money";
import { Icon } from "./ui";

export type SetupStep =
  "business" | "boxes" | "backups" | "protection" | "review";

export interface SetupSummary {
  business: string;
  date: string;
  cents: string | null;
  boxes: string[];
  directory: string;
  /** Null in editions without encryption or before choosing. */
  encrypted: boolean | null;
}

/** What the book will contain: a live preview, or the review before creating it. */
@Component({
  selector: "nx-setup-summary",
  imports: [Icon, MatButtonModule, MatCardModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let book = summary();
    @if (editable()) {
      <div class="review">
        @for (section of sections(); track section.step) {
          <mat-card appearance="outlined">
            <section [attr.aria-label]="section.title">
              <header>
                <nx-icon [name]="section.icon" />
                <h3>{{ section.title }}</h3>
                @if (!locked()) {
                  <button
                    mat-button
                    type="button"
                    [attr.aria-label]="'Editar ' + section.title.toLowerCase()"
                    (click)="edit.emit(section.step)"
                  >
                    Editar
                  </button>
                }
              </header>
              <dl>
                @for (row of section.rows; track row[0]) {
                  <div>
                    <dt>{{ row[0] }}</dt>
                    <dd>{{ row[1] }}</dd>
                  </div>
                }
              </dl>
            </section>
          </mat-card>
        }
      </div>
    } @else {
      <mat-card appearance="filled" class="preview">
        <p class="overline">Tu libro</p>
        <p class="name" [class.empty]="!book.business">
          {{ book.business || "Sin nombre todavía" }}
        </p>
        @for (value of [amount()]; track value) {
          <p class="amount">{{ value }}</p>
        }
        <p class="caption">Efectivo inicial</p>
        <dl>
          <div>
            <dt>Apertura</dt>
            <dd>{{ date() }}</dd>
          </div>
          <div>
            <dt>Cajas</dt>
            @for (count of [book.boxes.length]; track count) {
              <dd>{{ count }}</dd>
            }
          </div>
          @if (book.encrypted !== null) {
            <div>
              <dt>Protección</dt>
              @for (state of [book.encrypted]; track state) {
                <dd>{{ state ? "Con contraseña" : "Sin cifrar" }}</dd>
              }
            </div>
          }
        </dl>
        <p class="private">
          <nx-icon name="shield" /> Tu información permanece en este equipo.
        </p>
      </mat-card>
    }
  `,
  styles: `
    :host {
      display: block;
      container-type: inline-size;
    }
    p,
    dl,
    dd,
    h3 {
      margin: 0;
    }
    mat-card {
      padding: var(--space-5);
    }
    .preview {
      background: var(--selected);
    }
    .overline {
      color: var(--teal);
      font: var(--mat-sys-label-large);
    }
    .name {
      margin-block: var(--space-1) var(--space-5);
      font: var(--mat-sys-title-large);
      overflow-wrap: anywhere;
    }
    .name.empty {
      color: var(--muted);
    }
    .amount {
      color: var(--navy);
      font: var(--mat-sys-headline-medium);
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .caption {
      color: var(--muted);
      font: var(--mat-sys-body-small);
    }
    .preview dl {
      margin-block: var(--space-5);
      border-block: 1px solid var(--line);
      padding-block: var(--space-2);
    }
    dl > div {
      display: flex;
      gap: var(--space-4);
      padding-block: var(--space-2);
      font: var(--mat-sys-body-medium);
    }
    dt {
      color: var(--muted);
    }
    dd {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .preview dd {
      margin-inline-start: auto;
      font-weight: 500;
      text-align: end;
    }
    .private {
      display: flex;
      gap: var(--space-2);
      color: var(--muted);
      font: var(--mat-sys-body-small);
    }
    .private nx-icon {
      width: 16px;
      height: 16px;
    }
    .review {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
      gap: var(--space-4);
    }
    .review mat-card {
      padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4);
    }
    header {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      min-height: 40px;
    }
    header nx-icon {
      color: var(--teal);
    }
    h3 {
      margin-inline-end: auto;
      font: var(--mat-sys-title-small);
    }
    .review dl > div {
      display: grid;
      grid-template-columns: 116px minmax(0, 1fr);
      padding-block: var(--space-1);
    }
    @media (prefers-reduced-motion: no-preference) {
      .amount,
      .preview dd {
        animation: value-in 220ms var(--motion-ease-out);
      }
      .review mat-card {
        animation: card-in 420ms var(--motion-emphasized) backwards;
      }
      .review mat-card:nth-child(2) {
        animation-delay: 50ms;
      }
      .review mat-card:nth-child(3) {
        animation-delay: 100ms;
      }
      .review mat-card:nth-child(4) {
        animation-delay: 150ms;
      }
      @keyframes value-in {
        from {
          opacity: 0;
          transform: translateY(6px);
        }
      }
      @keyframes card-in {
        from {
          opacity: 0;
          transform: translateY(20px) scale(0.97);
        }
      }
    }
    @container (max-width: 300px) {
      .review dl > div {
        grid-template-columns: 1fr;
        gap: 0;
      }
    }
  `,
})
export class SetupSummaryComponent {
  readonly summary = input.required<SetupSummary>();
  readonly editable = input(false);
  readonly locked = input(false);
  readonly edit = output<SetupStep>();

  readonly amount = computed(() => {
    const cents = this.summary().cents;
    return cents === null ? "—" : money(cents);
  });
  readonly date = computed(() => {
    const date = this.summary().date;
    return isBookDate(date) ? dateLabel(date) : "—";
  });
  readonly sections = computed(() => {
    const book = this.summary();
    const sections: {
      step: SetupStep;
      title: string;
      icon: string;
      rows: [string, string][];
    }[] = [
      {
        step: "business",
        title: "Negocio",
        icon: "book",
        rows: [
          ["Nombre", book.business],
          ["Apertura", this.date()],
          ["Efectivo inicial", this.amount()],
        ],
      },
      {
        step: "boxes",
        title: "Cajas",
        icon: "dashboard",
        rows: [
          [
            book.boxes.length === 1 ? "1 caja" : `${book.boxes.length} cajas`,
            book.boxes.join(" · "),
          ],
        ],
      },
      {
        step: "backups",
        title: "Copias",
        icon: "folder",
        rows: [["Carpeta", book.directory]],
      },
    ];
    if (book.encrypted !== null)
      sections.push({
        step: "protection",
        title: "Protección",
        icon: "lock",
        rows: [["Cifrado", book.encrypted ? "Con contraseña" : "Sin cifrar"]],
      });
    return sections;
  });
}
