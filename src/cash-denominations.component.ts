import { ChangeDetectionStrategy, Component, input, model } from "@angular/core";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { groups } from "./denomination-count";
import { money } from "./money";

@Component({
  selector: "nx-cash-denominations",
  imports: [MatFormFieldModule, MatInputModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
        <div class="denomination-groups">
          @for (group of groups; track group.label) {
            <fieldset>
              <legend>{{ group.label }}</legend>
              <div class="denominations">
                @for (cents of group.values; track cents) {
                  <mat-form-field
                    appearance="outline"
                    subscriptSizing="dynamic"
                  >
                    <mat-label>{{ money("" + cents) }}</mat-label>
                    <input
                      matInput
                      data-count-input
                      inputmode="numeric"
                      autocomplete="off"
                      [attr.aria-label]="'Cantidad de ' + money('' + cents)"
                      [value]="quantities()[cents] ?? ''"
                      (input)="setQuantity(cents, $any($event.target).value)"
                      maxlength="10"
                      [readonly]="busy()"
                    />
                  </mat-form-field>
                }
              </div>
            </fieldset>
          }
        </div>
`,
  styles: `
.denomination-groups {
  display: grid;
  gap: var(--space-3);
  margin-block-start: var(--space-4);
}

fieldset {
  border: 0;
  margin: 0;
  padding: 0;
  min-inline-size: 0;
}

legend {
  margin-block-end: var(--space-2);
  font-weight: 600;
}

.denominations {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 105px), 1fr));
  gap: var(--space-2);
}`,
})
export class CashDenominationsComponent {
  readonly groups = groups;
  readonly quantities = model.required<Record<number,string>>();
  readonly busy = input(false);
  readonly money = money;
  setQuantity(cents: number, value: string) {
    this.quantities.update((old) => ({ ...old, [cents]: value }));
  }
}
