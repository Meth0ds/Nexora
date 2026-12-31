import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatButtonModule } from "@angular/material/button";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  Signal,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { call } from "./api";
import { BookSecurity, protectionSteps } from "./book-security.service";
import { SecurityCredentialComponent } from "./security-credential.component";
import { ProtectionArtComponent } from "./protection-art.component";
import { ErrorMessage, Icon } from "./ui";
import { errorText } from "./ipc-error";

@Component({
  selector: "nx-book-lock",
  imports: [
    MatButtonModule,
    MatProgressBarModule,
    ErrorMessage,
    Icon,
    ProtectionArtComponent,
    SecurityCredentialComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="lock-layout">
      <section class="lock-panel" aria-labelledby="lock-title">
        <div class="band">
          <div class="lock-brand">
            <img src="/mark-light.svg" alt="" /> Nexora
          </div>
          <svg
            class="thread"
            viewBox="0 0 460 60"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path
              pathLength="100"
              vector-effect="non-scaling-stroke"
              d="M0 40c40 0 50-24 90-24s50 34 95 34 60-28 105-28 50 20 90 20 40-22 80-22"
            />
          </svg>
          <nx-protection-art
            [class.refused]="!!error()"
            [state]="working() ? 'working' : 'closed'"
          />
        </div>
        <div class="content">
          <h1 id="lock-title">
            {{ recovery() ? "Recupera tu libro" : "Tu libro está bloqueado" }}
          </h1>
          @if (security.state()?.bookAlias; as name) {
            <p class="book">{{ name }}</p>
          }
          <p>
            {{
              recovery()
                ? "Puedes reintentar la apertura o restaurar una copia comprobada."
                : "Introduce tu contraseña para volver al libro de caja."
            }}
          </p>
          @if (security.state()?.autoLocked) {
            <p role="status" class="reason">
              <nx-icon name="history" />
              <span>El libro se ha bloqueado por inactividad.</span>
            </p>
          } @else if (security.state()?.systemLocked) {
            <p role="status" class="reason">
              <nx-icon name="shield" />
              <span
                >Nexora ha protegido el libro al bloquearse o suspenderse el
                equipo.</span
              >
            </p>
          }
          @if (security.state()?.notice; as notice) {
            <p role="status">{{ notice }}</p>
          }
          <nx-error
            heading="El libro requiere atención"
            [message]="error() || security.state()?.message || ''"
          />
          @if (security.state()?.errorCode !== "SECURITY_FORMAT") {
            @if (security.state()?.metadataAvailable) {
              <form (submit)="unlock($event)">
                <nx-security-credential
                  label="Contraseña del libro"
                  [busy]="working()"
                  [(value)]="password"
                />
                <button
                  mat-flat-button
                  type="submit"
                  [disabled]="working() || restoring()"
                >
                  Desbloquear libro
                </button>
              </form>
            }
            <div class="lock-actions">
              @if (recovery()) {
                <button
                  mat-button
                  [disabled]="working() || restoring()"
                  (click)="restore.emit()"
                >
                  Restaurar desde una copia
                </button>
                <button
                  mat-button
                  type="button"
                  [disabled]="working() || restoring()"
                  (click)="restoreRecent.emit()"
                >
                  Copias recientes
                </button>
              } @else {
                <button
                  mat-button
                  [disabled]="working()"
                  (click)="useRecovery()"
                >
                  Usar clave de emergencia
                </button>
              }
            </div>
          }
          @if (working()) {
            <div class="progress">
              <p role="status">{{ progress() }}</p>
              <mat-progress-bar
                mode="indeterminate"
                [attr.aria-label]="progress()"
              />
              @if (security.state()?.cancellable) {
                <button mat-button type="button" (click)="cancel()">
                  Cancelar operación
                </button>
              }
            </div>
          }
        </div>
      </section>
    </main>
  `,
  styleUrl: "./security-lock.component.scss",
})
export class SecurityLockComponent {
  readonly security = inject(BookSecurity);
  readonly password = signal("");
  readonly error = signal("");
  readonly busy = signal(false);
  readonly restore = output<void>();
  readonly restoreRecent = output<void>();
  readonly restoring = input(false);
  readonly recovery = computed(
    () => this.security.state()?.phase === "recovery",
  );
  readonly working: Signal<boolean> = computed(
    () =>
      this.busy() ||
      ["locking", "unlocking", "working"].includes(
        this.security.state()?.phase ?? "",
      ),
  );
  readonly progress = computed(
    () =>
      protectionSteps[this.security.state()?.step ?? ""] ??
      "Comprobando acceso…",
  );
  private readonly dialogs = inject(MatDialog);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private loadingRecovery = false;

  constructor() {
    this.destroy.onDestroy(() => this.password.set(""));
    this.focus();
  }

  private focus() {
    afterNextRender(
      () => this.element.nativeElement.querySelector("input")?.focus(),
      { injector: this.injector },
    );
  }

  async unlock(event: Event) {
    event.preventDefault();
    if (this.working() || this.restoring() || !this.password()) return;
    this.busy.set(true);
    this.error.set("");
    const credential = this.password();
    this.password.set("");
    try {
      await this.security.run("security_unlock", { credential });
    } catch (error) {
      this.error.set(errorText(error));
      this.focus();
    } finally {
      this.busy.set(false);
    }
  }

  async cancel() {
    const operation = this.security.state()?.operation;
    if (!operation) return;
    try {
      await call("security_cancel", { operation });
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  async useRecovery() {
    if (
      this.loadingRecovery ||
      this.working() ||
      this.restoring() ||
      this.dialogs.openDialogs.length
    )
      return;
    this.password.set("");
    this.error.set("");
    this.loadingRecovery = true;
    try {
      const { SecurityChangeComponent } =
        await import("./security-change.component");
      if (
        this.destroy.destroyed ||
        this.working() ||
        this.restoring() ||
        this.dialogs.openDialogs.length
      )
        return;
      this.dialogs.open(SecurityChangeComponent, {
        data: "recover_password",
        width: "560px",
        maxWidth: "calc(100vw - 24px)",
        maxHeight: "calc(100dvh - 24px)",
        disableClose: true,
        delayFocusTrap: false,
        ariaLabelledBy: "security-change-title",
      });
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      this.loadingRecovery = false;
    }
  }
}
