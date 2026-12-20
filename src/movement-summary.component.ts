import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
} from "@angular/core";
import { DeviceSettings } from "./device-preferences";
import { kindLabels, sign } from "./domain";
import { dateLabel, debitMoney, money } from "./money";
import type { Entry } from "./types";
import { Icon } from "./ui";

@Component({
  selector: "nx-movement-summary",
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let row = entry();
    @let debit = sign(row.kind) < 0;
    <strong [title]="row.concept">{{ row.concept || labels[row.kind] }}</strong>
    <div>
      <span>{{ dateLabel(row.date) }}</span>
      <span class="sr-only"
        >{{ debit ? "Salida" : "Entrada" }} · Importe total</span
      >
      <b
        class="detail-total"
        [class.debit]="debit"
        [class.voided]="row.voided && !previewEffect()"
      >
        @if (!previewEffect()) {
          <nx-icon [name]="debit ? 'up' : 'down'" />
        }
        {{
          device.value().privacy
            ? "••••"
            : debit
              ? debitMoney(row.cents)
              : money(row.cents)
        }}
      </b>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      min-width: 0;
      gap: 6px;
      color: var(--navy);
    }
    strong {
      font: var(--mat-sys-title-medium);
      overflow-wrap: anywhere;
    }
    :host(.compact) strong {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
      line-height: 1.35;
    }
    div {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 2px 8px;
      color: var(--muted);
      font: var(--mat-sys-body-medium);
    }
    b {
      display: flex;
      align-items: center;
      gap: 4px;
      color: var(--positive);
      font: var(--mat-sys-title-large);
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    :host(.compact) b {
      font: var(--mat-sys-title-medium);
    }
    nx-icon {
      width: 18px;
      height: 18px;
    }
    .debit {
      color: var(--negative);
    }
    .voided {
      color: var(--muted);
      text-decoration: line-through;
    }
  `,
})
export class MovementSummaryComponent {
  readonly previewEffect = input(false);
  readonly entry =
    input.required<
      Pick<Entry, "concept" | "kind" | "cents" | "date" | "voided">
    >();
  protected readonly device = inject(DeviceSettings);
  protected readonly labels = kindLabels;
  protected readonly sign = sign;
  protected readonly dateLabel = dateLabel;
  protected readonly debitMoney = debitMoney;
  protected readonly money = money;
}
