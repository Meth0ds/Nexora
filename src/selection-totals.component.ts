import { DeviceSettings } from "./device-preferences";
import { inject as injectDevice } from "@angular/core";
import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { money } from "./money";
import type { SelectionTotals } from "./selection-totals";

@Component({
  selector: "nx-selection-totals",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dl
      aria-label="Totales de la selección"
      aria-live="polite"
      aria-atomic="true"
    >
      <div>
        <dt>Entradas</dt>
        <dd>{{ money(totals().income) }}</dd>
      </div>
      <div>
        <dt>Salidas</dt>
        <dd>{{ money(totals().outgoing) }}</dd>
      </div>
      <div class="net">
        <dt>Neto</dt>
        <dd>{{ money(totals().net) }}</dd>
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
      @media (max-width: 460px) {
        dl {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
        dl > div {
          display: grid;
        }
      }
    `,
  ],
})
export class SelectionTotalsComponent {
  readonly device = injectDevice(DeviceSettings);
  readonly totals = input.required<SelectionTotals>();
  readonly money = (value: Parameters<typeof money>[0]) =>
    this.device.value().privacy ? "••••" : money(value);
}
