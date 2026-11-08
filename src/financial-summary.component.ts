import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import type { Book } from "./types";
import { money, debitMoney, isNegative } from "./money";
import { Icon } from "./ui";
@Component({
  selector: "nx-financial-summary",
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<section class="summary" aria-label="Resumen del periodo">
    <div class="closing">
      <span>Saldo al final del periodo</span
      ><strong
        data-testid="closing-balance"
        [class.negative]="isNegative(totals().closing_cents)"
        >{{ money(totals().closing_cents) }}</strong
      >
    </div>
    <div>
      <span>Saldo inicial del periodo</span
      ><strong>{{ money(totals().opening_cents) }}</strong>
    </div>
    <div>
      <span><nx-icon name="down" /> Entradas</span
      ><strong class="income">{{ money(totals().income_cents) }}</strong>
    </div>
    <div>
      <span><nx-icon name="up" /> Salidas</span
      ><strong class="negative">{{
        debitMoney(totals().outgoing_cents)
      }}</strong>
    </div>
    @if (totals().adjustment_cents !== "0") {
      <p class="adjustments">
        Ajustes del periodo: {{ money(totals().adjustment_cents) }} · Incluidos
        en el saldo final.
      </p>
    }
  </section>`,
  styles: [
    `
      :host {
        display: block;
        flex-shrink: 0;
      }
      .summary {
        display: grid;
        grid-template-columns: 1.35fr 1fr 1fr 1fr;
        background: white;
        border: 1px solid var(--line);
        border-bottom: 0;
        border-radius: 12px 12px 0 0;
        padding: 10px 20px;
        gap: 20px;
        min-height: 76px;
      }
      .summary > div {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding-left: 20px;
        border-left: 1px solid var(--line);
        justify-content: center;
        min-width: 0;
      }
      .summary .closing {
        padding-left: 12px;
        border-left: 3px solid var(--teal);
      }
      span {
        font-size: 12px;
        color: var(--muted);
        display: flex;
        align-items: center;
        gap: 6px;
      }
      nx-icon {
        width: 16px;
        height: 16px;
      }
      strong {
        font-size: 21px;
        line-height: 1.25;
        letter-spacing: -0.4px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      .closing strong {
        font-size: 28px;
        color: var(--navy);
      }
      .income {
        color: var(--positive);
      }
      .negative,
      .closing strong.negative {
        color: var(--negative);
      }
      .adjustments {
        grid-column: 1/-1;
        margin: 0;
        padding-top: 8px;
        border-top: 1px solid var(--line);
        font-size: 12px;
        color: var(--muted);
      }
      @media (max-width: 1100px) {
        .summary {
          gap: 12px;
          padding: 12px 16px;
        }
        .summary > div {
          padding-left: 12px;
        }
        strong {
          font-size: 18px;
        }
        .closing strong {
          font-size: 24px;
        }
      }
      @media (max-width: 700px) {
        .summary {
          grid-template-columns: 1.2fr 1fr;
          gap: 12px;
        }
        .summary > div {
          border-left: 0;
          padding-left: 12px;
        }
        .summary .closing {
          border-left: 3px solid var(--teal);
        }
        strong {
          font-size: 18px;
        }
        .closing strong {
          font-size: 24px;
        }
      }
      @media (max-height: 650px) {
        .summary {
          padding-block: 10px;
          min-height: 66px;
        }
        .closing strong {
          font-size: 24px;
        }
      }
      @media (forced-colors: active) {
        .summary .closing {
          border-color: Highlight;
        }
        .income,
        .negative,
        .closing strong.negative {
          color: CanvasText;
        }
      }
    `,
  ],
})
export class FinancialSummaryComponent {
  totals = input.required<Book["totals"]>();
  money = money;
  debitMoney = debitMoney;
  isNegative = isNegative;
}
