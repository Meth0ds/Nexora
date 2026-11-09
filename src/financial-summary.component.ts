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
  styleUrl: "./financial-summary.component.scss",
})
export class FinancialSummaryComponent {
  totals = input.required<Book["totals"]>();
  money = money;
  debitMoney = debitMoney;
  isNegative = isNegative;
}
