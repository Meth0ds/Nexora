import { DeviceSettings } from "./device-preferences";
import { inject as injectDevice } from "@angular/core";
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  input,
  signal,
  viewChild,
} from "@angular/core";
import type { Book } from "./types";
import { dateLabel, money, debitMoney, isNegative } from "./money";
import { openingCashInPeriod } from "./domain";
import { MatButtonModule } from "@angular/material/button";
import { motionAllowed } from "./motion";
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
        #figure
      >
        @for (character of closing(); track $index) {
          <i>{{ character }}</i>
        }
      </strong>
      <span class="net-change" [class.folded]="!expanded()"
        >Variación neta
        <b [class.negative]="change() < 0" [class.income]="change() > 0">{{
          money(change())
        }}</b>
      </span>
    </div>
    <button
      mat-button
      class="breakdown-toggle"
      aria-controls="period-breakdown"
      [attr.aria-expanded]="expanded()"
      (click)="expanded.set(!expanded())"
    >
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
          <dd>
            {{ money(opening.cents) }}<span>{{ dateLabel(opening.date) }}</span>
          </dd>
        </div>
      }
      <div>
        <dt><nx-icon name="down" /> Entradas</dt>
        <dd class="income">{{ money(totals().income_cents) }}</dd>
      </div>
      <div>
        <dt><nx-icon name="up" /> Salidas</dt>
        <dd>{{ debitMoney(totals().outgoing_cents) }}</dd>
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
  readonly device = injectDevice(DeviceSettings);
  expanded = signal(false);
  book = input.required<Book>();
  totals = computed(() => this.book().totals);
  change = computed(
    () =>
      BigInt(this.totals().closing_cents) - BigInt(this.totals().opening_cents),
  );
  openingCash = computed(() => openingCashInPeriod(this.book()));
  dateLabel = dateLabel;
  money = (value: Parameters<typeof money>[0]) =>
    this.device.value().privacy ? "••••" : money(value);
  debitMoney = (value: Parameters<typeof debitMoney>[0]) =>
    this.device.value().privacy ? "••••" : debitMoney(value);
  isNegative = isNegative;
  readonly closing = computed(() => [
    ...this.money(this.totals().closing_cents),
  ]);
  private readonly figure = viewChild<ElementRef<HTMLElement>>("figure");
  private shown?: { text: string[]; cents: bigint };
  constructor() {
    // The digits that change roll in from the side the balance moves to. The
    // text is right from the first frame, for readers and for screen readers.
    afterRenderEffect(() => {
      const text = this.closing();
      const cents = BigInt(this.totals().closing_cents);
      const before = this.shown;
      this.shown = { text, cents };
      const digits = this.figure()?.nativeElement.children;
      if (!before || !digits || before.cents === cents || !motionAllowed())
        return;
      const from = cents > before.cents ? "70%" : "-70%";
      const shift = before.text.length - text.length;
      for (let index = 0; index < text.length; index++)
        if (before.text[index + shift] !== text[index])
          digits[index].animate(
            [
              { transform: `translateY(${from})`, opacity: 0 },
              { transform: "none", opacity: 1 },
            ],
            {
              duration: 420,
              delay: index * 22,
              easing: "cubic-bezier(0.05, 0.7, 0.1, 1)",
              fill: "backwards",
            },
          );
    });
  }
}
