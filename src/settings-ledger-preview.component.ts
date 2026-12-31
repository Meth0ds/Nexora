import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from "@angular/core";
import type { DevicePreferences } from "./device-preferences";
import { Icon } from "./ui";

// Fixed, fictional values so a preview can never reveal data from the open book.
@Component({
  selector: "nx-settings-ledger-preview",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    @let v = preferences();
    <figure
      [attr.data-width]="v.width"
      [class.compact]="compact()"
      [class.large]="v.scale > 110"
    >
      <figcaption>
        <nx-icon name="view" /> Vista previa del libro
        @if (v.privacy) {
          <span><nx-icon name="lock" /> Importes ocultos</span>
        } @else {
          <span>Datos de ejemplo</span>
        }
      </figcaption>
      <div class="sheet" [style.font-size.px]="(13 * v.scale) / 100">
        <div class="line labels" aria-hidden="true">
          <span class="concept">Concepto</span>
          @if (v.source) {
            <span class="source">Procedencia</span>
          }
          @for (col of columns(); track col) {
            <span class="num">{{ col }}</span>
          }
        </div>
        @for (row of rows; track row.concept) {
          <div class="line">
            <span class="concept">{{ row.concept }}</span>
            @if (v.source) {
              <span class="source">{{ row.source }}</span>
            }
            @for (col of columns(); track col) {
              <span
                class="num"
                [class.income]="col === 'Haber' && row[col] && !v.privacy"
                [class.expense]="col === 'Debe' && row[col] && !v.privacy"
              >
                <span class="label">{{ col }}</span>
                {{ row[col] ? (v.privacy ? "••••" : row[col]) : "—" }}
              </span>
            }
          </div>
        }
      </div>
    </figure>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      container-type: inline-size;
    }
    figure {
      margin: 0;
      border: 1px solid var(--panel-edge);
      border-radius: var(--radius-surface);
      overflow: hidden;
      background: var(--surface);
      --amount: 18%;
      --pad: 10px;
    }
    figure[data-width="narrow"] {
      --amount: 15%;
    }
    figure[data-width="wide"] {
      --amount: 21%;
    }
    figure.compact {
      --pad: 5px;
    }
    figcaption,
    figcaption span {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    figcaption {
      font: var(--mat-sys-label-large);
      color: var(--teal);
      background: var(--nav-selected);
      padding: 10px 14px;
    }
    figcaption span {
      margin-left: auto;
      font: var(--mat-sys-body-small);
      color: var(--muted);
    }
    nx-icon {
      width: 17px;
      height: 17px;
    }
    .sheet {
      font-variant-numeric: tabular-nums;
      line-height: 1.45;
    }
    .line {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: var(--pad) 14px;
      border-top: 1px solid var(--panel-edge);
    }
    .concept,
    .source {
      flex: 1;
      min-width: 0;
    }
    .source,
    .labels,
    .label {
      color: var(--muted);
    }
    .labels {
      font-size: max(12px, 0.92em);
      font-weight: 500;
    }
    .num {
      flex: 0 0 var(--amount);
      text-align: end;
      white-space: nowrap;
      min-width: max-content;
    }
    .income {
      color: var(--positive);
    }
    .expense {
      color: var(--text);
    }
    .income,
    .expense {
      font-weight: 600;
    }
    .label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    @container (max-width:640px) {
      .large .line {
        flex-wrap: wrap;
      }
      .large .concept {
        flex-basis: 60%;
      }
      .large .source {
        flex: 1 1 30%;
        text-align: end;
      }
      .large .num {
        flex: 1 1 28%;
        font-size: max(12px, 0.86em);
        text-align: start;
      }
      .large .label {
        position: static;
        display: block;
        width: auto;
        height: auto;
        font: var(--mat-sys-label-small);
        clip-path: none;
      }
      .large .labels {
        display: none;
      }
    }
    @container (max-width:505px) {
      .line {
        flex-wrap: wrap;
      }
      .concept {
        flex-basis: 60%;
      }
      .source {
        flex: 1 1 30%;
        text-align: end;
      }
      .num {
        flex: 1 1 28%;
        text-align: start;
      }
      .label {
        position: static;
        display: block;
        width: auto;
        height: auto;
        font: var(--mat-sys-label-small);
        clip-path: none;
      }
      .labels {
        display: none;
      }
    }
    @container (max-width:340px) {
      .line {
        gap: 4px;
        padding-inline: 10px;
      }
      .num,
      .large .num {
        flex: 1 1 100%;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      figcaption span {
        width: 100%;
        margin-left: 0;
      }
    }
  `,
})
export class SettingsLedgerPreview {
  readonly preferences = input.required<DevicePreferences>();
  readonly compact = input(false);
  readonly columns = computed(() => {
    const { reverse, balance } = this.preferences();
    const amounts: ("Debe" | "Haber" | "Saldo")[] = reverse
      ? ["Haber", "Debe"]
      : ["Debe", "Haber"];
    if (balance) amounts.push("Saldo");
    return amounts;
  });
  readonly rows = [
    {
      concept: "Ventas",
      source: "Caja 1",
      Debe: "",
      Haber: "184,50 €",
      Saldo: "684,50 €",
    },
    {
      concept: "Material",
      source: "General",
      Debe: "22,00 €",
      Haber: "",
      Saldo: "662,50 €",
    },
  ];
}
