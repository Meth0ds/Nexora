import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatRadioModule } from "@angular/material/radio";
import { NewPasswordComponent } from "./new-password.component";
import { RecoveryKeyComponent } from "./recovery-key.component";
import type { SetupProtection } from "./setup-protection";

@Component({
  selector: "nx-setup-protection",
  imports: [
    MatButtonModule,
    MatRadioModule,
    NewPasswordComponent,
    RecoveryKeyComponent,
  ],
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
            <strong
              >Cifrar con contraseña
              <span class="badge">Recomendado</span></strong
            >
            <span class="detail"
              >Solo tú podrás abrir el libro y sus copias. Recibirás una clave
              de emergencia por si olvidas la contraseña.</span
            > </mat-radio-button
          ><mat-radio-button value="plain">
            <strong>Continuar sin cifrar</strong>
            <span class="detail"
              >Cualquiera que use este equipo podrá abrirlo. Puedes activar el
              cifrado más adelante desde Ajustes.</span
            >
          </mat-radio-button>
        </mat-radio-group>
      }
      @case ("password") {
        <nx-new-password
          label="Contraseña del libro"
          [busy]="busy()"
          [(password)]="model.password"
          [(repeated)]="model.repeated"
        />
      }
      @case ("recovery") {
        <nx-recovery-key
          [code]="model.recovery()"
          [busy]="busy()"
          [(confirmation)]="model.confirmation"
        >
          <button
            mat-button
            type="button"
            [disabled]="busy()"
            (click)="regenerate.emit()"
          >
            Generar otra clave
          </button>
        </nx-recovery-key>
      }
    }
  `,
  styles: `
    :host,
    mat-radio-group {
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
    .detail {
      display: block;
    }
    strong {
      font: var(--mat-sys-title-small);
    }
    .detail {
      margin-block-start: 4px;
      color: var(--muted);
      font: var(--mat-sys-body-medium);
    }
    mat-radio-button {
      padding-block: var(--space-4);
      --mdc-form-field-label-text-color: var(--text);
    }
    .badge {
      display: inline-block;
      margin-inline-start: var(--space-2);
      padding: 2px 9px;
      border-radius: 20px;
      background: var(--teal);
      color: var(--mat-sys-on-primary);
      font: var(--mat-sys-label-medium);
    }
    @media (width < 440px) {
      .badge {
        margin-inline-start: 0;
      }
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
