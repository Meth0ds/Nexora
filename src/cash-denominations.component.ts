import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
} from "@angular/core";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { groups, denominationCount } from "./denomination-count";
import { money } from "./money";

@Component({
  selector: "nx-cash-denominations",
  imports: [MatFormFieldModule, MatInputModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="denomination-groups">
      @for (group of totals(); track group.label) {
        <fieldset>
          <legend>
            <span class="group-title"
              >{{ group.label }}
              <strong>{{
                group.error
                  ? "Revisar cantidades"
                  : group.cents === null
                    ? "—"
                    : hideTotals()
                      ? "••••"
                      : money(group.cents)
              }}</strong>
            </span>
          </legend>
          <div class="denominations">
            @for (cents of group.values; track cents) {
              <mat-form-field
                [class.invalid]="group.invalid.has(cents)"
                appearance="outline"
                subscriptSizing="dynamic"
              >
                <mat-label>{{ money("" + cents) }}</mat-label>
                <input
                  matInput
                  data-count-input
                  [attr.aria-invalid]="group.invalid.has(cents)"
                  [attr.aria-describedby]="
                    group.invalid.has(cents) ? 'unit-error-' + cents : null
                  "
                  inputmode="numeric"
                  autocomplete="off"
                  [attr.aria-label]="'Cantidad de ' + money('' + cents)"
                  [value]="quantities()[cents] ?? ''"
                  (input)="setQuantity(cents, $any($event.target).value)"
                  maxlength="10"
                  [readonly]="busy()"
                />
                @if (group.invalid.has(cents)) {
                  <mat-hint [id]="'unit-error-' + cents"
                    >Cantidad no válida</mat-hint
                  >
                }
              </mat-form-field>
            }
          </div>
        </fieldset>
      }
    </div>
  `,
  styleUrl: "./cash-denominations.component.scss",
})
export class CashDenominationsComponent {
  readonly totals = computed(() => {
    const quantities = this.quantities();
    return groups.map((group) => {
      const part: Record<number, string> = {};
      const invalid = new Set<number>();
      for (const cents of group.values) {
        const value = quantities[cents];
        if (!value) continue;
        part[cents] = value;
        if (denominationCount({ [cents]: value }).error) invalid.add(cents);
      }
      return { ...group, ...denominationCount(part), invalid };
    });
  });
  readonly quantities = model.required<Record<number, string>>();
  readonly busy = input(false);
  readonly hideTotals = input(false);
  readonly money = money;
  setQuantity(cents: number, value: string) {
    this.quantities.update((old) => ({ ...old, [cents]: value }));
  }
}
