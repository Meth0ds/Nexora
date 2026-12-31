import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  linkedSignal,
  model,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { SecurityCredentialComponent } from "./security-credential.component";
import { Icon } from "./ui";

// Same separators and letter case that the engine ignores in a key.
const plain = (code: string) => code.replace(/[-\s]/g, "").toLowerCase();

export const sameRecoveryKey = (a: string, b: string) =>
  !!a && plain(a) === plain(b);

/** Shows an emergency key as a card and asks for it back. */
@Component({
  selector: "nx-recovery-key",
  imports: [Icon, MatButtonModule, SecurityCredentialComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="card">
      <p class="heading"><nx-icon name="key" /> Tu clave de emergencia</p>
      <!-- Without spaces between the groups, so the key is copied whole. -->
      <code class="recovery-code" [attr.aria-label]="label()">
        @for (group of groups(); track $index) {
          <span [style.animation-delay.ms]="$index * 22">{{ group }}</span>
        }
      </code>
      <div class="actions">
        <button
          mat-stroked-button
          type="button"
          [disabled]="busy()"
          (click)="copy()"
        >
          <nx-icon
            class="lead"
            [name]="copied() === 'done' ? 'check' : 'copy'"
          />
          Copiar clave
        </button>
        <ng-content />
      </div>
      <p class="status" role="status">
        @switch (copied()) {
          @case ("done") {
            Clave copiada. Pégala en un lugar seguro.
          }
          @case ("failed") {
            Selecciona la clave para copiarla o anótala en papel.
          }
        }
      </p>
    </div>
    <nx-security-credential
      label="Introduce la clave que has guardado"
      autocomplete="off"
      [fieldName]="fieldName()"
      [busy]="busy()"
      [(value)]="confirmation"
    />
    @if (matches()) {
      <p class="match"><nx-icon name="check" /> La clave coincide</p>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 14px;
      min-width: 0;
    }
    p {
      margin: 0;
    }
    .card {
      position: relative;
      display: grid;
      gap: 14px;
      padding: 18px;
      overflow: hidden;
      border-radius: var(--radius-surface);
      background: var(--header);
      color: var(--on-header);
    }
    .heading {
      display: flex;
      align-items: center;
      gap: 9px;
      color: var(--header-muted);
      font: var(--mat-sys-label-large);
    }
    .heading nx-icon {
      color: var(--brand);
    }
    code {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(5.4ch, 1fr));
      gap: 6px 10px;
      font:
        600 1rem/1.5 ui-monospace,
        "Cascadia Mono",
        Consolas,
        monospace;
      user-select: text;
    }
    code span {
      white-space: nowrap;
    }
    /* The last group is twice as long. */
    code span:last-child:not(:only-child) {
      grid-column-end: span 2;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      --mat-button-outlined-label-text-color: var(--on-header);
      --mat-button-outlined-outline-color: var(--header-divider);
      --mat-button-outlined-state-layer-color: var(--on-header);
      --mat-button-text-label-text-color: var(--header-icons);
      --mat-button-text-state-layer-color: var(--on-header);
    }
    .status {
      color: var(--header-muted);
      font: var(--mat-sys-body-medium);
    }
    .status:empty {
      display: none;
    }
    .match {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--positive);
      font: var(--mat-sys-body-medium);
    }
    @media (prefers-reduced-motion: no-preference) {
      code span {
        animation: group-in 320ms var(--motion-emphasized) backwards;
      }
      .match {
        animation: group-in 260ms var(--motion-emphasized);
      }
    }
    @keyframes group-in {
      from {
        opacity: 0;
        translate: 0 6px;
      }
    }
    @media (forced-colors: active) {
      .card {
        border: 1px solid;
      }
    }
  `,
})
export class RecoveryKeyComponent {
  private readonly destroy = inject(DestroyRef);
  readonly code = input.required<string>();
  readonly label = input("Clave de emergencia");
  readonly fieldName = input("recovery-confirmation");
  readonly busy = input(false);
  readonly confirmation = model("");
  protected readonly groups = computed(() =>
    this.code()
      .split("-")
      .map((group, index, all) =>
        index < all.length - 1 ? group + "-" : group,
      ),
  );
  protected readonly matches = computed(() =>
    sameRecoveryKey(this.confirmation(), this.code()),
  );
  protected readonly copied = linkedSignal({
    source: this.code,
    computation: () => "" as "" | "done" | "failed",
  });

  async copy() {
    const code = this.code();
    const result = await navigator.clipboard.writeText(code).then(
      () => "done" as const,
      () => "failed" as const,
    );
    if (!this.destroy.destroyed && this.code() === code)
      this.copied.set(result);
  }
}
