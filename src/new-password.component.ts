import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
} from "@angular/core";
import { SecurityCredentialComponent } from "./security-credential.component";
import { Icon } from "./ui";

const LENGTH = 15;

/** Asks for a new password and shows, while typing, what is still missing. */
@Component({
  selector: "nx-new-password",
  imports: [Icon, SecurityCredentialComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nx-security-credential
      [label]="label()"
      autocomplete="new-password"
      fieldName="new-password"
      [busy]="busy()"
      [(value)]="password"
    />
    <div class="check" [class.met]="long()">
      <span class="meter" aria-hidden="true"
        ><i [style.transform]="'scaleX(' + progress() + ')'"></i
      ></span>
      <p>
        <span class="mark"><nx-icon name="check" /></span>
        @if (long()) {
          Longitud suficiente
        } @else if (length()) {
          {{ missing() === 1 ? "Falta" : "Faltan" }} {{ missing() }}
          {{ missing() === 1 ? "carácter" : "caracteres" }}
        } @else {
          15 caracteres o más. Una frase larga es fácil de recordar.
        }
      </p>
    </div>
    <nx-security-credential
      label="Repite la contraseña"
      autocomplete="new-password"
      fieldName="confirm-password"
      [busy]="busy()"
      [(value)]="repeated"
    />
    <div class="check" [class.met]="same()">
      <p>
        <span class="mark"><nx-icon name="check" /></span>
        {{
          same()
            ? "Las dos son iguales"
            : "Escríbela otra vez para evitar erratas"
        }}
      </p>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      gap: 10px;
      min-width: 0;
    }
    .check {
      display: grid;
      gap: 8px;
      padding-inline: 2px;
      color: var(--muted);
      font: var(--mat-sys-body-medium);
    }
    .check:not(:last-child) {
      margin-block-end: 10px;
    }
    p {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0;
    }
    .mark {
      flex: none;
      display: grid;
      place-items: center;
      inline-size: 20px;
      block-size: 20px;
      box-sizing: border-box;
      border: 1.5px solid var(--reference-edge);
      border-radius: 50%;
    }
    .mark nx-icon {
      inline-size: 14px;
      block-size: 14px;
      color: var(--mat-sys-on-primary);
      scale: 0;
    }
    .meter {
      block-size: 4px;
      overflow: hidden;
      border-radius: 4px;
      background: var(--line);
    }
    .meter i {
      display: block;
      block-size: 100%;
      border-radius: inherit;
      background: var(--thread);
      transform-origin: left;
    }
    .met {
      color: var(--positive);
    }
    .met .mark {
      border-color: var(--teal);
      background: var(--teal);
    }
    .met .mark nx-icon {
      scale: 1;
    }
    @media (prefers-reduced-motion: no-preference) {
      .meter i {
        transition: transform 260ms var(--motion-emphasized);
      }
      .mark,
      .check {
        transition:
          background-color var(--motion-panel),
          border-color var(--motion-panel),
          color var(--motion-panel);
      }
      .mark nx-icon {
        transition: scale 360ms cubic-bezier(0.34, 1.7, 0.5, 1);
      }
    }
  `,
})
export class NewPasswordComponent {
  readonly label = input("Nueva contraseña");
  readonly busy = input(false);
  readonly password = model("");
  readonly repeated = model("");
  protected readonly length = computed(
    () => [...this.password().normalize("NFC")].length,
  );
  protected readonly missing = computed(() => LENGTH - this.length());
  protected readonly long = computed(() => this.missing() <= 0);
  protected readonly progress = computed(() =>
    Math.min(1, this.length() / LENGTH),
  );
  protected readonly same = computed(
    () =>
      !!this.repeated() &&
      this.repeated().normalize("NFC") === this.password().normalize("NFC"),
  );
}
