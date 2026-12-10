import { MatInputModule } from "@angular/material/input";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatButtonModule } from "@angular/material/button";
import {
  ChangeDetectionStrategy,
  Component,
  input,
  linkedSignal,
  model,
} from "@angular/core";

export function newPasswordIssue(password: string, repeated: string) {
  const normalized = password.normalize("NFC");
  if (
    [...normalized].length < 15 ||
    new TextEncoder().encode(normalized).length > 1024
  ) {
    return {
      field: "new-password",
      message:
        "Elige una contraseña de al menos 15 caracteres y hasta 1024 bytes.",
    };
  }
  if (normalized !== repeated.normalize("NFC")) {
    return {
      field: "confirm-password",
      message: "Las contraseñas no coinciden.",
    };
  }
  return null;
}

@Component({
  selector: "nx-security-credential",
  imports: [MatButtonModule, MatFormFieldModule, MatInputModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: "display:block;min-width:0" },
  template: `
    <mat-form-field appearance="outline" subscriptSizing="dynamic">
      <mat-label>{{ label() }}</mat-label>
      <input
        matInput
        [type]="shown() ? 'text' : 'password'"
        [attr.autocomplete]="autocomplete()"
        [name]="fieldName()"
        spellcheck="false"
        autocapitalize="none"
        autocorrect="off"
        [attr.maxlength]="autocomplete() === 'off' ? 160 : 4096"
        [value]="value()"
        [readonly]="busy()"
        (input)="value.set($any($event.target).value)"
        required
      />
      <button
        mat-button
        matSuffix
        type="button"
        [attr.aria-label]="
          (shown() ? 'Ocultar contenido de «' : 'Mostrar contenido de «') +
          label() +
          '»'
        "
        [attr.aria-pressed]="shown()"
        [disabled]="busy() || !value()"
        disabledInteractive
        (click)="toggleVisibility()"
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
  readonly shown = linkedSignal({
    source: () => (this.busy() || !this.value() ? null : this.label()),
    computation: () => false,
  });

  toggleVisibility() {
    if (!this.busy() && this.value()) this.shown.update((shown) => !shown);
  }
}
