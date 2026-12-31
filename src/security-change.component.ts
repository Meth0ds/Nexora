import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatButtonModule } from "@angular/material/button";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  computed,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  MatDialogModule,
  MAT_DIALOG_DATA,
  MatDialogRef,
  MatDialogState,
} from "@angular/material/dialog";
import { call } from "./api";
import {
  BookSecurity,
  ProtectionChange,
  protectionSteps,
} from "./book-security.service";
import { errorCode, errorText, writeCommitted } from "./ipc-error";
import { ErrorMessage, Icon } from "./ui";
import { morph } from "./motion";
import { NewPasswordComponent } from "./new-password.component";
import { ProtectionArtComponent } from "./protection-art.component";
import {
  RecoveryKeyComponent,
  sameRecoveryKey,
} from "./recovery-key.component";
import {
  newPasswordIssue,
  SecurityCredentialComponent,
} from "./security-credential.component";

const labels: Record<ProtectionChange, string> = {
  enable: "Cifrar el libro",
  change_password: "Cambiar contraseña",
  renew_recovery: "Renovar clave de emergencia",
  recover_password: "Recuperar el acceso",
  disable: "Desactivar el cifrado",
};
const leads: Record<ProtectionChange, string> = {
  enable: "Solo se abrirá con tu contraseña.",
  change_password: "La anterior dejará de abrir este libro.",
  renew_recovery: "La anterior dejará de abrir este libro.",
  recover_password: "Usa la clave de emergencia y elige otra contraseña.",
  disable: "Cualquiera que use este equipo podrá abrir el libro.",
};

@Component({
  standalone: true,
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatProgressBarModule,
    ErrorMessage,
    Icon,
    NewPasswordComponent,
    ProtectionArtComponent,
    RecoveryKeyComponent,
    SecurityCredentialComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="security-hero"
      [class.plain]="converting()"
      [class.danger]="change === 'disable'"
    >
      @if (!converting()) {
        <nx-protection-art [state]="art()" />
      }
      <div>
        <h2 mat-dialog-title id="security-change-title">{{ title }}</h2>
        <p>{{ lead }}</p>
      </div>
    </div>
    @if (change !== "disable" && !committed()) {
      <ol class="steps" aria-label="Pasos">
        <li
          class="reached"
          [attr.aria-current]="stage() === 'credentials' ? 'step' : null"
        >
          {{ asksPassword ? "Contraseña" : "Comprobación" }}
        </li>
        <li
          [class.reached]="stage() === 'code'"
          [attr.aria-current]="stage() === 'code' ? 'step' : null"
        >
          Clave de emergencia
        </li>
      </ol>
    }
    <mat-dialog-content class="security-content">
      <nx-error heading="Revisa esta operación" [message]="error()" />
      @if (committed()) {
        <p>El cambio de protección está guardado.</p>
      }
      @if (converting()) {
        <div class="working">
          <nx-protection-art state="working" />
          <p role="status">{{ progress() }}</p>
          <mat-progress-bar
            mode="indeterminate"
            [attr.aria-label]="progress()"
          />
          <span
            >No cierres Nexora. El libro anterior se conserva hasta
            terminar.</span
          >
        </div>
      } @else if (!committed()) {
        @for (shown of [stage()]; track shown) {
          <div class="stage" [class.back]="backward()">
            @if (shown === "credentials") {
              @switch (change) {
                @case ("enable") {
                  <ul class="facts">
                    <li>
                      <nx-icon name="shield" />
                      <span
                        ><strong>Se cifran el libro y sus copias nuevas</strong
                        >Las copias anteriores y los informes que ya exportaste
                        no cambian.</span
                      >
                    </li>
                    <li>
                      <nx-icon name="lock" />
                      <span
                        ><strong>Te protege cuando está cerrado</strong>Si te
                        ausentas con el libro abierto, bloquéalo desde
                        Nexora.</span
                      >
                    </li>
                  </ul>
                }
                @case ("disable") {
                  <ul class="facts">
                    <li>
                      <nx-icon name="book" />
                      <span
                        ><strong>El libro se guardará sin cifrar</strong>También
                        las copias que se creen a partir de ahora.</span
                      >
                    </li>
                    <li>
                      <nx-icon name="lock" />
                      <span
                        ><strong>Las copias cifradas siguen cifradas</strong
                        >Guarda sus contraseñas y claves para poder
                        abrirlas.</span
                      >
                    </li>
                  </ul>
                }
                @default {
                  <p>
                    Se emitirá una nueva clave de emergencia. Las copias que ya
                    existen siguen usando las credenciales con las que se
                    crearon.
                  </p>
                }
              }
              <form
                id="security-change-form"
                class="fields"
                (submit)="next($event)"
              >
                @if (change !== "enable") {
                  <nx-security-credential
                    [label]="
                      change === 'recover_password'
                        ? 'Clave de emergencia actual'
                        : 'Contraseña actual'
                    "
                    [autocomplete]="
                      change === 'recover_password' ? 'off' : 'current-password'
                    "
                    [busy]="busy()"
                    [(value)]="current"
                  />
                }
                @if (asksPassword) {
                  <nx-new-password
                    [busy]="busy()"
                    [(password)]="password"
                    [(repeated)]="repeated"
                  />
                }
              </form>
            } @else {
              <p>
                Guárdala fuera de Nexora, en un gestor de contraseñas o en
                papel. Si pierdes la contraseña y esta clave, nadie podrá
                recuperar el libro ni sus copias.
              </p>
              <form
                id="security-change-form"
                class="fields"
                (submit)="commit($event)"
              >
                <nx-recovery-key
                  label="Nueva clave de emergencia"
                  fieldName="password"
                  [code]="code()"
                  [busy]="busy()"
                  [(confirmation)]="confirmation"
                />
              </form>
            }
          </div>
        }
        @if (busy()) {
          <p role="status">{{ progress() }}</p>
          <mat-progress-bar
            mode="indeterminate"
            [attr.aria-label]="progress()"
          />
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end" class="security-actions">
      @if (committed()) {
        <button mat-flat-button type="button" (click)="ref.close(true)">
          Cerrar
        </button>
      } @else if (busy() && canCancel()) {
        <button
          mat-button
          type="button"
          (click)="cancelOperation()"
          [disabled]="cancelling()"
        >
          {{ cancelling() ? "Cancelando…" : "Cancelar operación" }}
        </button>
      } @else {
        <button
          mat-button
          type="button"
          [disabled]="busy()"
          (click)="ref.close()"
        >
          Cancelar
        </button>
      }
      @if (!committed() && !converting()) {
        @if (stage() === "code") {
          <button mat-button type="button" (click)="back()" [disabled]="busy()">
            Atrás
          </button>
        }
        <button
          mat-flat-button
          type="submit"
          form="security-change-form"
          [class.destructive]="change === 'disable'"
          [disabled]="busy()"
        >
          {{
            stage() === "credentials" && change !== "disable"
              ? "Continuar"
              : title
          }}
        </button>
      }
    </mat-dialog-actions>
  `,
  styleUrl: "./security-dialog.scss",
})
export class SecurityChangeComponent {
  readonly ref = inject(MatDialogRef<SecurityChangeComponent, boolean>);
  private readonly destroy = inject(DestroyRef);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly security = inject(BookSecurity);
  readonly change = inject<ProtectionChange>(MAT_DIALOG_DATA);
  readonly title = labels[this.change];
  readonly lead = leads[this.change];
  readonly asksPassword = [
    "enable",
    "change_password",
    "recover_password",
  ].includes(this.change);
  readonly current = signal("");
  readonly password = signal("");
  readonly repeated = signal("");
  readonly code = signal("");
  readonly confirmation = signal("");
  readonly committed = signal(false);
  readonly stage = signal<"credentials" | "code">("credentials");
  readonly busy = signal(false);
  readonly cancelling = signal(false);
  readonly error = signal("");
  readonly canCancel = computed(
    () => this.security.state()?.cancellable ?? false,
  );
  readonly backward = signal(false);
  /** Rewriting the book takes a while: it gets the whole window. */
  readonly converting = computed(
    () =>
      this.busy() &&
      ["converting", "publishing"].includes(this.security.state()?.step ?? ""),
  );
  readonly art = computed(() => {
    if (this.busy()) return "working" as const;
    return this.change === "enable" &&
      !sameRecoveryKey(this.confirmation(), this.code())
      ? ("open" as const)
      : ("closed" as const);
  });
  readonly progress = computed(
    () =>
      protectionSteps[this.security.state()?.step ?? ""] ??
      "Preparando operación…",
  );

  constructor() {
    this.destroy.onDestroy(() => this.clear());
    this.ref
      .beforeClosed()
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        this.clear();
      });
    this.ref
      .keydownEvents()
      .pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event.key !== "Escape" || event.defaultPrevented || this.busy())
          return;
        event.preventDefault();
        this.ref.close(this.committed() || undefined);
      });
  }

  private clear() {
    for (const field of [
      this.current,
      this.password,
      this.repeated,
      this.code,
      this.confirmation,
    ])
      field.set("");
  }

  async next(event: Event) {
    event.preventDefault();
    if (this.busy()) return;
    const issue = this.asksPassword
      ? newPasswordIssue(this.password(), this.repeated())
      : null;
    if (issue) {
      this.error.set(issue.message);
      this.focusInput(issue.field);
      return;
    }
    if (this.change === "disable") {
      await this.commit();
      return;
    }
    this.error.set("");
    this.busy.set(true);
    try {
      const code = await call<string>("security_new_code", {
        change: this.change,
        current: this.change === "enable" ? null : this.current(),
      });
      if (this.ref.getState() !== MatDialogState.OPEN) return;
      this.show("code", () => {
        this.repeated.set("");
        this.code.set(code);
      });
      this.focusInput();
    } catch (error) {
      if (this.ref.getState() !== MatDialogState.OPEN) return;
      this.showCredentialError(error);
    } finally {
      this.busy.set(false);
    }
  }

  private showCredentialError(error: unknown) {
    if (errorCode(error) === "BAD_CREDENTIAL") {
      this.current.set("");
      this.back();
    }
    this.error.set(errorText(error));
  }

  private focusInput(name?: string) {
    const selector = name ? `input[name="${name}"]` : "input";
    afterNextRender(
      () =>
        this.element.nativeElement
          .querySelector<HTMLElement>(selector)
          ?.focus(),
      { injector: this.injector },
    );
  }

  back() {
    this.show("credentials", () => {
      this.confirmation.set("");
      this.code.set("");
      this.error.set("");
    });
    this.focusInput();
  }

  private show(stage: "credentials" | "code", change: () => void) {
    if (stage === this.stage()) return change();
    morph(
      () =>
        this.element.nativeElement.closest<HTMLElement>(".mdc-dialog__surface"),
      () => {
        change();
        this.backward.set(stage === "credentials");
        this.stage.set(stage);
      },
      this.injector,
    );
  }

  async commit(event?: Event) {
    event?.preventDefault();
    if (
      this.busy() ||
      this.committed() ||
      (this.stage() === "code" && !this.confirmation())
    )
      return;
    this.error.set("");
    this.busy.set(true);
    try {
      const change = this.security.run("security_change", {
        request: {
          change: this.change,
          current: this.current(),
          password: this.password(),
          recovery: this.code(),
          confirmation: this.confirmation(),
        },
      });
      this.confirmation.set("");
      await change;
      if (this.ref.getState() !== MatDialogState.OPEN) return;
      this.clear();
      this.ref.close(true);
    } catch (error) {
      if (this.ref.getState() !== MatDialogState.OPEN) return;
      if (writeCommitted(error)) {
        this.clear();
        this.committed.set(true);
        this.error.set(errorText(error));
        afterNextRender(
          () =>
            this.element.nativeElement
              .querySelector<HTMLElement>("mat-dialog-actions button")
              ?.focus(),
          { injector: this.injector },
        );
        return;
      }
      this.showCredentialError(error);
      if (this.stage() === "code") this.focusInput();
    } finally {
      this.cancelling.set(false);
      this.busy.set(false);
    }
  }

  async cancelOperation() {
    const operation = this.security.state()?.operation;
    if (!operation) return;
    this.cancelling.set(true);
    try {
      await call("security_cancel", { operation });
    } catch (error) {
      this.cancelling.set(false);
      this.error.set(errorText(error));
    }
  }
}
