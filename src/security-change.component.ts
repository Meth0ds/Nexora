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

@Component({
  standalone: true,
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatProgressBarModule,
    ErrorMessage,
    Icon,
    SecurityCredentialComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title id="security-change-title" class="security-title">
      <nx-icon name="lock" />{{ title }}
    </h2>
    <mat-dialog-content class="security-content">
      <nx-error heading="Revisa esta operación" [message]="error()" />
      @if (committed()) {
        <p>El cambio de protección está guardado.</p>
      } @else if (stage() === "credentials") {
        @switch (change) {
          @case ("enable") {
            <p>
              El libro y las nuevas copias de Nexora se guardarán cifrados. Las
              copias anteriores y los informes que hayas exportado conservan su
              formato original.
            </p>
            <p>
              Mientras el libro esté abierto, deja el equipo bajo tu control o
              bloquéalo desde Nexora. Para abrir el libro y sus copias cifradas,
              usa una versión de Nexora compatible con el cifrado.
            </p>
          }
          @case ("disable") {
            <p class="notice">
              El libro activo y las nuevas copias quedarán sin cifrar. Las
              copias cifradas existentes conservarán sus credenciales.
            </p>
          }
          @case ("recover_password") {
            <p>
              Introduce la clave de emergencia que guardaste y elige una
              contraseña nueva.
            </p>
          }
          @default {
            <p>
              Se emitirá una nueva clave de emergencia. Las copias existentes
              seguirán usando las credenciales con las que se crearon.
            </p>
          }
        }
        <form id="security-change-form" class="fields" (submit)="next($event)">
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
            <p class="hint">
              Usa al menos 15 caracteres. Una frase larga y fácil de recordar es
              una buena opción.
            </p>
            <nx-security-credential
              label="Nueva contraseña"
              autocomplete="new-password"
              fieldName="new-password"
              [busy]="busy()"
              [(value)]="password"
            />
            <nx-security-credential
              label="Repite la contraseña"
              autocomplete="new-password"
              fieldName="confirm-password"
              [busy]="busy()"
              [(value)]="repeated"
            />
          }
        </form>
      } @else {
        <p>
          Guarda esta clave fuera de Nexora, en un gestor de contraseñas o en
          papel. Si pierdes la contraseña y la clave, perderás el acceso al
          libro y a las copias protegidas con ellas.
        </p>
        <div class="recovery-code" aria-label="Nueva clave de emergencia">
          {{ code() }}
        </div>
        <p class="hint">
          La nueva clave quedará activa al confirmar este cambio.
        </p>
        <form
          id="security-change-form"
          class="fields"
          (submit)="commit($event)"
        >
          <nx-security-credential
            label="Introduce la clave que has guardado"
            autocomplete="off"
            [busy]="busy()"
            [(value)]="confirmation"
          />
        </form>
      }
      @if (busy()) {
        <p role="status" class="hint">{{ progress() }}</p>
        <mat-progress-bar mode="indeterminate" [attr.aria-label]="progress()" />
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
      @if (!committed()) {
        @if (stage() === "code") {
          <button mat-button type="button" (click)="back()" [disabled]="busy()">
            Atrás
          </button>
        }
        <button
          mat-flat-button
          type="submit"
          form="security-change-form"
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
      this.repeated.set("");
      this.code.set(code);
      this.stage.set("code");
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
    this.confirmation.set("");
    this.code.set("");
    this.error.set("");
    this.stage.set("credentials");
    this.focusInput();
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
