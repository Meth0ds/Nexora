import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatSelectModule } from "@angular/material/select";
import { Icon } from "./ui";
import { deviceOptions } from "./device-preferences";
import type { SettingsPreferences } from "./settings-preferences";
import { isMacPlatform } from "./platform";

@Component({
  selector: "nx-settings-shortcuts",
  imports: [MatFormFieldModule, MatButtonModule, MatSelectModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let model = preferences();
    @let current = model.value();
    <section aria-labelledby="registration-keys">
      <div class="heading">
        <h4 id="registration-keys">
          <nx-icon name="keyboard" />Registro rápido
        </h4>
        <button type="button" mat-button (click)="model.resetShortcuts()">
          Restablecer atajos
        </button>
      </div>
      <div class="fields">
        @for (field of editable; track field.key) {
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>{{ field.label }}</mat-label>
            <mat-select
              [id]="field.key"
              [value]="current[field.key]"
              (selectionChange)="changeShortcut(field.key, $event.value)"
            >
              @for (letter of letters; track letter) {
                <mat-option
                  [value]="letter"
                  [disabled]="current[field.other] === letter"
                >
                  {{ quick }} + {{ letter.toUpperCase() }}
                </mat-option>
              }
            </mat-select>
          </mat-form-field>
        }
      </div>
    </section>
    @for (group of groups(); track group.title) {
      <section>
        <h4>{{ group.title }}</h4>
        <dl>
          @for (row of group.rows; track row.label) {
            <div>
              <dt>{{ row.label }}</dt>
              <dd>
                @for (key of row.keys; track $index) {
                  @if (!$first) {
                    <span>{{ row.alternatives ? "o" : "+" }}</span>
                  }
                  <kbd>{{ key }}</kbd>
                }
              </dd>
            </div>
          }
        </dl>
      </section>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 22px;
    }
    h4,
    .heading,
    dl > div,
    dd {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .heading,
    dl > div {
      justify-content: space-between;
    }
    .heading {
      margin-bottom: 14px;
    }
    h4 {
      margin: 0;
      color: var(--navy);
      font: var(--mat-sys-title-medium);
      font-weight: 580;
    }
    nx-icon {
      color: var(--teal);
    }
    .fields {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 235px), 1fr));
      gap: 16px;
    }
    mat-form-field {
      min-width: 0;
    }
    dl {
      margin: 10px 0 0;
      padding-inline: 16px;
      background: var(--canvas);
      border-radius: var(--radius-surface);
    }
    dl > div {
      padding-block: 10px;
    }
    dl > div + div {
      border-top: 1px solid var(--hairline);
    }
    dd {
      margin: 0;
      gap: 5px;
      font: var(--mat-sys-body-small);
      color: var(--muted);
    }
    kbd {
      padding: 3px 8px;
      border: 1px solid var(--panel-edge);
      border-radius: var(--radius-control);
      box-shadow: 0 2px var(--hairline);
      background: var(--surface);
      font: var(--mat-sys-label-medium);
      color: var(--navy);
    }
    @container (max-width:405px) {
      dl > div {
        flex-direction: column;
        align-items: start;
      }
      .heading {
        margin-bottom: 12px;
      }
    }
  `,
})
export class SettingsShortcuts {
  readonly preferences = input.required<SettingsPreferences>();
  readonly editable = [
    { key: "incomeKey", other: "expenseKey", label: "Nueva entrada" },
    { key: "expenseKey", other: "incomeKey", label: "Nueva salida" },
  ] as const;
  readonly letters = deviceOptions.incomeKey;
  private readonly mac = isMacPlatform();
  readonly modifiers = this.mac ? ["⌘", "Mayús"] : ["Alt"];
  readonly quick = this.modifiers.join(" + ");
  changeShortcut(
    key: "incomeKey" | "expenseKey",
    letter: (typeof deviceOptions.incomeKey)[number],
  ) {
    this.preferences().change({ [key]: letter });
  }
  readonly groups = computed(() => {
    const value = this.preferences().value();
    const primary = this.mac ? "⌘" : "Ctrl";
    const chord = (label: string, keys: string[], alternatives = false) => ({
      label,
      keys,
      alternatives,
    });
    return [
      {
        title: "Movimientos",
        rows: [
          ...this.editable.map((item) =>
            chord(item.label, [
              ...this.modifiers,
              value[item.key].toUpperCase(),
            ]),
          ),
          chord("Guardar movimiento", [primary, "Intro"]),
          chord("Guardar y añadir otro movimiento", [
            primary,
            "Mayús",
            "Intro",
          ]),
          chord("Reordenar desde el asa del movimiento", ["↑", "↓"], true),
        ],
      },
      {
        title: "Búsqueda",
        rows: [
          chord("Buscar una acción", [primary, "K"]),
          chord("Buscar en el libro, en Ajustes o en el historial", [
            primary,
            "F",
          ]),
        ],
      },
    ];
  });
}
