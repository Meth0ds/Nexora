import { ChangeDetectionStrategy, Component, computed, input, signal } from "@angular/core";
import type { Book } from "./types";
import { dateLabel, money, debitMoney, isNegative } from "./money";
import { openingCashInPeriod } from "./domain";
import { MatButtonModule } from "@angular/material/button";
import { Icon } from "./ui";
@Component({
  selector: "nx-financial-summary",
  standalone: true,
  imports: [Icon, MatButtonModule],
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
    <button mat-button class="breakdown-toggle" aria-controls="period-breakdown"
      [attr.aria-expanded]="expanded()" (click)="expanded.set(!expanded())">
      {{ expanded() ? "Ocultar desglose" : "Ver desglose" }}
    </button>
    <dl id="period-breakdown" class="breakdown" [class.expanded]="expanded()">
      <div>
        <dt>Saldo inicial</dt>
        <dd>{{ money(totals().opening_cents) }}</dd>
      </div>
      @if (openingCash(); as opening) {
        <div>
          <dt>Efectivo de apertura</dt>
          <dd>{{ money(opening.cents) }}<span>{{ dateLabel(opening.date) }}</span></dd>
        </div>
      }
      <div>
        <dt><nx-icon name="down" /> Entradas</dt>
        <dd class="income">{{ money(totals().income_cents) }}</dd>
      </div>
      <div>
        <dt><nx-icon name="up" /> Salidas</dt>
        <dd class="negative">{{ debitMoney(totals().outgoing_cents) }}</dd>
      </div>
      @if (totals().adjustment_cents !== "0") {
        <div>
          <dt>Ajustes del periodo</dt>
          <dd>{{ money(totals().adjustment_cents) }}</dd>
        </div>
      }
    </dl>
  </section>`,
  styleUrl: "./financial-summary.component.scss",
})
export class FinancialSummaryComponent {
  expanded = signal(false);
  book = input.required<Book>();
  totals = computed(() => this.book().totals);
  openingCash = computed(() => openingCashInPeriod(this.book()));
  dateLabel = dateLabel;
  money = money;
  debitMoney = debitMoney;
  isNegative = isNegative;
}
