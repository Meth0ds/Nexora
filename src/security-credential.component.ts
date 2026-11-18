import {
  ChangeDetectionStrategy,
  Component,
  input,
  model,
  signal,
} from "@angular/core";
import { UI } from "./ui";

@Component({
  selector: "nx-security-credential",
  imports: UI,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: "display:block;min-width:0" },
  template: `
    <mat-form-field appearance="outline" subscriptSizing="dynamic">
      <mat-label>{{ label() }}</mat-label>
      <input
        matInput
        [type]="shown() ? 'text' : 'password'"
        [attr.autocomplete]="autocomplete()"
        [attr.name]="fieldName()"
        spellcheck="false"
        autocapitalize="none"
        autocorrect="off"
        [attr.maxlength]="autocomplete() === 'off' ? 160 : 4096"
        [value]="value()"
        [readOnly]="busy()"
        (input)="value.set($any($event.target).value)"
        required
      />
      <button
        mat-button
        matSuffix
        type="button"
        [attr.aria-label]="
          (shown() ? 'Ocultar ' : 'Mostrar ') + label().toLocaleLowerCase()
        "
        [attr.aria-pressed]="shown()"
        (click)="shown.set(!shown())"
      >
        {{ shown() ? "Ocultar" : "Mostrar" }}
      </button>
    </mat-form-field>
  `,
  styles: [
    "mat-form-field { width: 100%; } button { margin-inline-end: 4px; }",
  ],
})
export class SecurityCredentialComponent {
  label = input.required<string>();
  fieldName = input("password");
  autocomplete = input("current-password");
  busy = input(false);
  value = model("");
  shown = signal(false);
}
