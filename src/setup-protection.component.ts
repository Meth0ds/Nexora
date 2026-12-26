import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatRadioModule } from "@angular/material/radio";
import { SecurityCredentialComponent } from "./security-credential.component";
import type { SetupProtection } from "./setup-protection";
import { Icon } from "./ui";

@Component({
  selector: "nx-setup-protection",
  imports: [Icon, MatButtonModule, MatRadioModule, SecurityCredentialComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let model = protection();
    @switch (model.stage()) {
      @case ("choice") {
        <mat-radio-group
          aria-label="Protección del libro"
          [value]="model.choice()"
          [disabled]="busy()"
          (change)="model.choose($event.value)"
        >
          <mat-radio-button value="encrypted">
            <strong>Cifrar con contraseña</strong>
            <span
              >Recomendado si el equipo es compartido. Recibirás una clave de
              emergencia por si olvidas la contraseña.</span
            >
          </mat-radio-button>
          <mat-radio-button value="plain">
            <strong>Continuar sin cifrar</strong>
            <span>Podrás activar el cifrado más adelante desde Ajustes.</span>
          </mat-radio-button>
        </mat-radio-group>
      }
      @case ("password") {
        <nx-security-credential
          label="Contraseña del libro"
          autocomplete="new-password"
          fieldName="new-password"
          [busy]="busy()"
          [(value)]="model.password"
        />
        <nx-security-credential
          label="Repite la contraseña"
          autocomplete="new-password"
          fieldName="confirm-password"
          [busy]="busy()"
          [(value)]="model.repeated"
        />
      }
      @case ("recovery") {
        <div class="key">
          <code aria-label="Clave de emergencia">{{ model.recovery() }}</code>
          <div class="key-actions">
            <button
              mat-stroked-button
              type="button"
              [disabled]="busy()"
              (click)="model.copyRecovery()"
            >
              <nx-icon name="copy" /> Copiar clave
            </button>
            <button
              mat-button
              type="button"
              [disabled]="busy()"
              (click)="regenerate.emit()"
            >
              Generar otra clave
            </button>
          </div>
          <p role="status">{{ model.copyStatus() }}</p>
        </div>
        <nx-security-credential
          label="Introduce la clave que has guardado"
          autocomplete="off"
          fieldName="recovery-confirmation"
          [busy]="busy()"
          [(value)]="model.confirmation"
        />
      }
    }
  `,
  styles: `
    :host,
    mat-radio-group,
    .key {
      display: grid;
      gap: var(--space-4);
    }
    mat-radio-button {
      min-width: 0;
      padding: var(--space-3) var(--space-4) var(--space-3) var(--space-2);
      border: 1px solid var(--line);
      border-radius: var(--radius-surface);
      background: var(--surface);
      transition:
        background-color var(--motion-fast) var(--motion-ease-out),
        border-color var(--motion-fast) var(--motion-ease-out);
    }
    mat-radio-button:has(input:checked) {
      border-color: var(--teal);
      background: var(--selected);
    }
    mat-radio-button:has(input:focus-visible) {
      outline: 2px solid var(--teal);
      outline-offset: 2px;
    }
    strong,
    mat-radio-button span {
      display: block;
    }
    strong {
      font: var(--mat-sys-title-small);
    }
    mat-radio-button span {
      color: var(--muted);
      font: var(--mat-sys-body-medium);
    }
    .key {
      gap: var(--space-3);
      padding: var(--space-4);
      border-radius: var(--radius-surface);
      background: var(--surface-subtle);
    }
    code {
      font:
        600 1rem/1.75 ui-monospace,
        "Cascadia Mono",
        Consolas,
        monospace;
      letter-spacing: 0.04em;
      overflow-wrap: anywhere;
      user-select: text;
    }
    .key-actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }
    p {
      margin: 0;
      color: var(--muted);
      font: var(--mat-sys-body-small);
    }
    p:empty {
      display: none;
    }
    @media (forced-colors: active) {
      mat-radio-button:has(input:checked) {
        border: 2px solid Highlight;
      }
    }
  `,
})
export class SetupProtectionComponent {
  readonly protection = input.required<SetupProtection>();
  readonly busy = input(false);
  readonly regenerate = output<void>();
}
