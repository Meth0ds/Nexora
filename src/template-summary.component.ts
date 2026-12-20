import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from "@angular/core";
import { kindLabels, sign } from "./domain";
import { money } from "./money";
import type { MovementTemplate } from "./types";
import { Icon } from "./ui";

/** Shared identification of the movement behind a template or a schedule. */
@Component({
  selector: "nx-template-summary",
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let item = template();
    <span class="direction" [class.expense]="expense()">
      <nx-icon [name]="expense() ? 'up' : 'down'" />
    </span>
    <div class="identity">
      <h3>{{ item.name }}</h3>
      <span
        >{{ labels[item.kind] }}
        @if (showCategory() && item.category) {
          · {{ item.category }}
        }
      </span>
      @if (item.concept && item.concept !== item.name) {
        <span>{{ item.concept }}</span>
      }
    </div>
    @if (showAmount()) {
      <div class="amount">
        @if (item.fixed_cents) {
          <strong>{{ money(item.fixed_cents) }}</strong>
          <span>Importe fijo</span>
        } @else {
          <span>Importe variable</span>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) fit-content(45%);
      align-items: start;
      gap: 6px 12px;
      color: var(--text);
      overflow-wrap: anywhere;
      font: var(--mat-sys-body-medium);
    }
    .direction {
      display: grid;
      place-items: center;
      inline-size: 38px;
      block-size: 38px;
      border-radius: 50%;
      background: var(--success-surface);
      color: var(--positive);
    }
    .expense {
      background: var(--danger-surface);
      color: var(--negative);
    }
    h3,
    strong {
      display: block;
      margin: 0;
      font: var(--mat-sys-title-medium);
      font-weight: 600;
    }
    .identity span,
    .amount span {
      display: block;
      color: var(--muted);
    }
    .amount {
      align-self: center;
      text-align: end;
      font-variant-numeric: tabular-nums;
    }
    @container (max-width:415px) {
      :host {
        grid-template-columns: auto minmax(0, 1fr);
        column-gap: 8px;
      }
      .amount {
        grid-column: 2;
        text-align: start;
      }
      .amount span,
      .amount strong {
        display: inline;
        margin-right: 6px;
      }
      .direction {
        inline-size: 30px;
        block-size: 30px;
      }
    }
  `,
})
export class TemplateSummaryComponent {
  readonly template = input.required<MovementTemplate>();
  readonly showCategory = input(true);
  readonly showAmount = input(true);
  readonly expense = computed(() => sign(this.template().kind) < 0);
  readonly labels = kindLabels;
  readonly money = money;
}
