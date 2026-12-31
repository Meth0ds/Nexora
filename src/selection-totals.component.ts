import { DeviceSettings } from "./device-preferences";
import { inject as injectDevice } from "@angular/core";
import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  input,
} from "@angular/core";
import { money } from "./money";
import type { SelectionTotals } from "./selection-totals";

@Component({
  selector: "nx-selection-totals",
  host: { "[class.stacked]": "stacked()" },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dl
      aria-label="Totales de la selección"
      aria-live="polite"
      aria-atomic="true"
    >
      <div>
        <dt>Entradas</dt>
        <dd>
          @for (value of [money(totals().income)]; track value) {
            <span class="tick">{{ value }}</span>
          }
        </dd>
      </div>
      <div>
        <dt>Salidas</dt>
        <dd>
          @for (value of [money(totals().outgoing)]; track value) {
            <span class="tick">{{ value }}</span>
          }
        </dd>
      </div>
      <div class="net">
        <dt>Neto</dt>
        <dd>
          @for (value of [money(totals().net)]; track value) {
            <span class="tick">{{ value }}</span>
          }
        </dd>
      </div>
    </dl>
  `,
  styles: [
    `
      :host {
        display: block;
        min-inline-size: 0;
        max-inline-size: 100%;
      }
      dl {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: var(--space-1) var(--space-3);
        margin: 0;
        font: var(--mat-sys-label-medium);
      }
      dl > div {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 2px var(--space-1);
        min-inline-size: 0;
      }
      dd {
        margin: 0;
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      .net {
        font-weight: 700;
      }
      :host(.stacked) dl {
        flex-wrap: nowrap;
        gap: var(--space-4);
      }
      :host(.stacked) dl > div {
        display: grid;
        gap: 0;
      }
      :host(.stacked) dt {
        font-size: 12px;
        line-height: 15px;
        color: var(--muted);
      }
      :host(.stacked) dd {
        font-size: 15px;
        font-weight: 600;
        line-height: 19px;
        white-space: nowrap;
      }
      @media (width < 600px) {
        dl,
        :host(.stacked) dl {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
        dl > div {
          display: grid;
        }
        :host(.stacked) dl {
          gap: 8px;
        }
        :host(.stacked) dd {
          white-space: normal;
        }
      }
    `,
  ],
})
export class SelectionTotalsComponent {
  readonly device = injectDevice(DeviceSettings);
  readonly totals = input.required<SelectionTotals>();
  /** Each figure under its name, for a strip of little height. */
  readonly stacked = input(false, { transform: booleanAttribute });
  readonly money = (value: Parameters<typeof money>[0]) =>
    this.device.value().privacy ? "••••" : money(value);
}
