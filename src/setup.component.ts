import { DateFieldComponent } from "./date-field.component";
import { MoneyInputDirective } from "./money-input.directive";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatInputModule } from "@angular/material/input";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonModule } from "@angular/material/button";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from "@angular/core";
import { ReactiveFormsModule, FormControl, FormGroup, Validators } from "@angular/forms";
import { MatRadioModule } from "@angular/material/radio";
import { Icon, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { api, call, chooseDirectory, currentBookSession, desktop } from "./api";
import { BookSecurity } from "./book-security.service";
import { writeCommitted } from "./ipc-error";
import {
  newPasswordIssue,
  SecurityCredentialComponent,
} from "./security-credential.component";
import {
  parseMoney,
  today,
  dateLabel,
  isBookDate,
} from "./money";
@Component({
  selector: "nx-setup",
  standalone: true,
  imports: [
    DateFieldComponent,
    MoneyInputDirective,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    ReactiveFormsModule,
    Icon,
    ErrorMessage,
    MatRadioModule,
    SecurityCredentialComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./setup.component.scss",
  template: ` <main class="setup-shell">
    <aside class="setup-story">
      <img src="/app-icon.png" alt="" />
      <div>
        <span class="eyebrow">Nexora</span>
        <h1>Tu libro de caja</h1>
        <p>
          Configura el negocio, las cajas y el efectivo inicial para empezar.
        </p>
      </div>
      <p><nx-icon name="shield" /> Tu información permanece en este equipo.</p>
    </aside>
    <section class="setup-content">
      <img src="/logo-setup.png" alt="Nexora" class="setup-logo" />
      <div class="step-track" role="list" aria-label="Progreso de apertura">
        @for (n of steps; track n) {
          <span
            role="listitem"
            [class.active]="n <= step()"
            [attr.aria-current]="n === step() ? 'step' : null"
            >{{ n }}</span
          >
        }
      </div>
      <p class="eyebrow">Paso {{ step() }} de {{ lastStep }}</p>
      <h2 id="setup-start-title" tabindex="-1">{{ title() }}</h2>
      @if (step() <= 4) {
        <p class="muted">{{ descriptions[step() - 1] }}</p>
      }
      <nx-error [message]="error()" />
      @if (busy()) {
        <p class="muted" role="status">{{ operation() }}</p>
        <mat-progress-bar
          mode="indeterminate"
          [attr.aria-label]="operation()"
        />
      }
      <form [formGroup]="form" (ngSubmit)="next()">
        @switch (step()) {
          @case (1) {
            <mat-form-field appearance="outline" subscriptSizing="dynamic"
              ><mat-label>Nombre del negocio o del libro</mat-label
              ><input
                matInput
                formControlName="business"
                maxlength="200"
                required
                autofocus
              />
              <mat-error>{{
                form.controls.business.getError("message") ??
                  "Escribe el nombre de tu negocio."
              }}</mat-error>
            </mat-form-field>
          }
          @case (2) {
            <div class="setup-boxes">
              @for (box of boxes; track box.id) {
                <mat-checkbox
                  [checked]="box.active"
                  (change)="box.active = $event.checked"
                  >{{ box.name }}</mat-checkbox
                >
              }
            </div>
            <p class="help">
              Podrás cambiar sus nombres o añadir otras desde Ajustes.
            </p>
          }
          @case (3) {
            <nx-date-field label="Fecha de apertura" formControlName="date" required />
            <mat-form-field appearance="outline" subscriptSizing="dynamic"
              ><mat-label>Efectivo inicial (€)</mat-label
              ><input
                matInput
                formControlName="amount"
                inputmode="decimal" nxMoneyInput
                required
              />
              <mat-error>{{
                form.controls.amount.getError("message") ??
                  "Introduce el efectivo inicial."
              }}</mat-error> </mat-form-field
            ><mat-checkbox formControlName="zero"
              >Confirmo que el efectivo inicial es cero</mat-checkbox
            >
          }
          @case (4) {
            <mat-form-field appearance="outline" subscriptSizing="dynamic"
              ><mat-label>Carpeta de copias</mat-label
              ><input
                matInput
                formControlName="directory"
                [readonly]="busy()"
                required
              />
              <mat-error
                >Indica dónde guardar tus copias.</mat-error
              > </mat-form-field
            ><button
              mat-stroked-button
              type="button"
              [disabled]="busy()"
              (click)="choose()"
            >
              <nx-icon name="folder" /> Elegir carpeta
            </button>
            <p class="help">
              Se conservarán las últimas 30 copias en esta carpeta. Podrás
              cambiarlo en Ajustes.
            </p>
          }
          @case (5) {
            @if (!initialized()) {
              <div class="setup-protection">
                @switch (protectionStage()) {
                  @case ("choice") {
                    <p class="muted">
                      El cifrado protege el libro y las copias nuevas cuando
                      están cerrados. Al abrir Nexora, tendrás que desbloquear
                      el libro con tu contraseña.
                    </p>
                    <mat-radio-group
                      class="protection-options"
                      aria-label="Protección del libro"
                      [value]="protection()"
                      [disabled]="busy()"
                      (change)="protection.set($event.value)"
                    >
                      <mat-radio-button value="encrypted">
                        <strong>Cifrar con contraseña</strong>
                        <span
                          >Recomendado si el equipo es compartido. Recibirás una
                          clave de emergencia por si olvidas la
                          contraseña.</span
                        >
                      </mat-radio-button>
                      <mat-radio-button value="plain">
                        <strong>Continuar sin cifrar</strong>
                        <span
                          >Podrás activar el cifrado más adelante desde
                          Ajustes.</span
                        >
                      </mat-radio-button>
                    </mat-radio-group>
                  }
                  @case ("password") {
                    <p class="muted">
                      Usa al menos 15 caracteres. Una frase larga que recuerdes
                      bien puede servir de contraseña.
                    </p>
                    <nx-security-credential
                      label="Contraseña del libro"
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
                  @case ("recovery") {
                    <p class="muted">
                      Guarda esta clave en un gestor de contraseñas o en papel.
                      Si pierdes la contraseña y la clave, perderás el acceso al
                      libro y a sus copias cifradas.
                    </p>
                    <code
                      class="setup-recovery-code"
                      aria-label="Clave de emergencia"
                      >{{ recovery() }}</code
                    >
                    <div class="setup-recovery-actions">
                      <button
                        mat-stroked-button
                        type="button"
                        (click)="copyRecovery()"
                        [disabled]="busy()"
                      >
                        Copiar clave
                      </button>
                      <button
                        mat-button
                        type="button"
                        (click)="generateRecovery()"
                        [disabled]="busy()"
                      >
                        Generar otra clave
                      </button>
                    </div>
                    <p class="help" role="status">{{ copyStatus() }}</p>
                    <nx-security-credential
                      label="Introduce la clave que has guardado"
                      autocomplete="off"
                      fieldName="recovery-confirmation"
                      [busy]="busy()"
                      [(value)]="confirmation"
                    />
                  }
                }
              </div>
            }
          }
        }
        @if (
          step() === lastStep &&
          (!desktop ||
            protection() === "plain" ||
            protectionStage() === "recovery")
        ) {
          <section class="setup-review" aria-label="Resumen de apertura">
            <h3>Tu libro empezará así</h3>
            <dl>
              <dt>Negocio</dt>
              <dd>{{ form.controls.business.value }}</dd>
              <dt>Apertura</dt>
              <dd>{{ dateLabel(form.controls.date.value) }}</dd>
              <dt>Efectivo inicial</dt>
              <dd>{{ form.controls.amount.value }} €</dd>
              <dt>Cajas</dt>
              <dd>{{ chosenBoxes() }}</dd>
              @if (desktop) {
                <dt>Protección</dt>
                <dd>
                  {{
                    protection() === "encrypted"
                      ? "Cifrado con contraseña"
                      : "Sin cifrar"
                  }}
                </dd>
              }
            </dl>
          </section>
        }
        <div class="form-footer">
          <button
            mat-button
            type="button"
            [disabled]="step() === 1 || busy() || initialized()"
            (click)="back()"
          >
            Atrás</button
          ><button
            mat-flat-button
            type="submit"
            [disabled]="busy() || needsProtectionInput()"
          >
            {{ actionLabel() }}<nx-icon name="chevron" />
          </button>
        </div>
      </form>
    </section>
  </main>`,
})
export class SetupComponent {
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly security = inject(BookSecurity);
  private readonly initialName = this.security.state()?.bookAlias?.trim() ?? "";
  readonly desktop = desktop;
  readonly steps = desktop ? [1, 2, 3, 4, 5] : [1, 2, 3, 4];
  readonly lastStep = this.steps.length;
  store = inject(BookService);
  dateLabel = dateLabel;
  chosenBoxes = () =>
    this.boxes
      .filter((b) => b.active)
      .map((b) => b.name)
      .join(" · ");
  step = signal(this.initialName ? 2 : 1);
  error = signal("");
  readonly operation = signal("");
  readonly busy = computed(() => !!this.operation());
  initialized = signal(false);
  readonly protection = signal<"encrypted" | "plain" | null>(null);
  readonly protectionStage = signal<"choice" | "password" | "recovery">(
    "choice",
  );
  readonly password = signal("");
  readonly repeated = signal("");
  readonly recovery = signal("");
  readonly confirmation = signal("");
  readonly copyStatus = signal("");
  readonly title = computed(() => {
    if (this.step() < 5) return this.titles[this.step() - 1];
    if (this.initialized()) return "Tu libro está listo";
    switch (this.protectionStage()) {
      case "choice":
        return "Protege tu libro";
      case "password":
        return "Elige una contraseña";
      case "recovery":
        return "Guarda tu clave de emergencia";
    }
  });
  readonly needsProtectionInput = computed(() => {
    if (this.step() !== 5 || this.initialized()) return false;
    if (this.protectionStage() === "choice") return this.protection() === null;
    return this.protectionStage() === "recovery" && !this.confirmation().trim();
  });
  readonly actionLabel = computed(() => {
    if (this.initialized()) return "Actualizar libro";
    if (this.step() < this.lastStep) return "Continuar";
    if (!this.desktop) return "Abrir mi libro";
    if (this.protection() === "plain") return "Abrir libro sin cifrar";
    return this.protectionStage() === "recovery"
      ? "Crear libro cifrado"
      : "Continuar";
  });
  titles = [
    "Empecemos por tu negocio",
    "Tus cajas de venta",
    "¿Con cuánto empezamos?",
    "Protege tu información",
  ];
  descriptions = [
    "Este nombre aparecerá en el libro y los informes.",
    "Indican de dónde viene la recaudación.",
    "Indica el efectivo que ya hay en el fondo general.",
    "Nexora protege cada cambio con una copia local y envía otra a la carpeta que elijas.",
  ];
  boxes = [1, 2, 3, 10, 11].map((n) => ({
    id: String(n),
    name: `Caja ${n}`,
    active: true,
  }));
  form = new FormGroup({
    business: new FormControl(this.initialName, {
      nonNullable: true,
      validators: [Validators.required],
    }),
    date: new FormControl(today(), { nonNullable: true }),
    amount: new FormControl("0,00", { nonNullable: true }),
    zero: new FormControl(false, { nonNullable: true }),
    directory: new FormControl("", { nonNullable: true }),
  });
  constructor() {
    this.destroy.onDestroy(() => this.clearCredentials());
    call<string>("default_backup_dir")
      .then((d) => {
        if (!this.form.controls.directory.dirty)
          this.form.controls.directory.setValue(d);
      })
      .catch((e) => this.error.set(errorText(e)));
  }
  private clearRecovery() {
    this.recovery.set("");
    this.confirmation.set("");
    this.copyStatus.set("");
  }
  private clearCredentials() {
    this.password.set("");
    this.repeated.set("");
    this.clearRecovery();
  }
  back() {
    if (this.step() !== 5 || this.protectionStage() === "choice") {
      this.goToStep(this.step() - 1);
      return;
    }
    this.error.set("");
    if (this.protectionStage() === "recovery") {
      this.clearRecovery();
      this.protectionStage.set("password");
    } else {
      this.clearCredentials();
      this.protectionStage.set("choice");
    }
    this.focusAfterRender("#setup-start-title");
  }

  async generateRecovery() {
    if (this.busy()) return;
    this.error.set("");
    this.operation.set("Generando la clave de emergencia…");
    try {
      const code = await call<string>("security_new_code", {
        change: "enable",
        current: null,
      });
      if (this.destroy.destroyed) return;
      this.clearRecovery();
      this.repeated.set("");
      this.recovery.set(code);
      this.protectionStage.set("recovery");
      this.focusAfterRender("#setup-start-title");
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      this.operation.set("");
    }
  }

  async copyRecovery() {
    const code = this.recovery();
    try {
      await navigator.clipboard.writeText(code);
      if (!this.destroy.destroyed && this.recovery() === code)
        this.copyStatus.set("Clave copiada. Pégala en un lugar seguro.");
    } catch {
      if (!this.destroy.destroyed && this.recovery() === code)
        this.copyStatus.set(
          "Selecciona la clave para copiarla o anótala en papel.",
        );
    }
  }
  async choose() {
    try {
      const d = await chooseDirectory();
      if (d) {
        this.form.controls.directory.setValue(d);
        this.form.controls.directory.markAsDirty();
      }
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
  goToStep(step: number) {
    this.error.set("");
    this.step.set(step);
    this.focusAfterRender("#setup-start-title");
  }
  private focusAfterRender(selector: string) {
    afterNextRender(
      () =>
        this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(),
      { injector: this.injector },
    );
  }
  private invalidField(
    name: "business" | "date" | "amount" | "directory",
    message: string,
  ) {
    const control = this.form.controls[name];
    control.setErrors({ message });
    control.markAsTouched();
    this.focusAfterRender(`[formControlName="${name}"]${name === "date" ? " input" : ""}`);
  }
  private async openCreatedBook() {
    const encrypted = this.protection() === "encrypted";
    if (encrypted) await this.security.sync();
    if (this.destroy.destroyed) return;
    const opened = encrypted
      ? this.security.state()?.phase === "unlocked" &&
        (await this.store.refresh()) === "applied"
      : await this.store.load();
    if (!opened && !this.destroy.destroyed)
      throw Error(
        "El libro ya está configurado. Reintenta actualizar la vista.",
      );
  }

  async next() {
    if (this.busy()) return;
    this.error.set("");
    try {
      if (this.initialized()) {
        this.operation.set("Abriendo tu libro…");
        await this.openCreatedBook();
        return;
      }
      const v = this.form.getRawValue();
      if (this.step() === 1 && !v.business.trim()) {
        this.invalidField("business", "Escribe el nombre de tu negocio.");
        return;
      }
      if (this.step() === 2 && !this.boxes.some((box) => box.active)) {
        this.error.set("Selecciona al menos una caja de venta.");
        this.focusAfterRender(".setup-boxes input");
        return;
      }
      if (this.step() === 3) {
        if (!isBookDate(v.date)) {
          this.invalidField("date", "Elige una fecha entre 1900 y 9999.");
          return;
        }
        try {
          if (parseMoney(v.amount, true) === "0" && !v.zero) {
            this.error.set("Confirma que el efectivo inicial es cero.");
            this.focusAfterRender('mat-checkbox[formControlName="zero"] input');
            return;
          }
        } catch (error) {
          this.invalidField("amount", errorText(error));
          return;
        }
      }
      if (this.step() === 4 && !v.directory.trim()) {
        this.invalidField("directory", "Indica dónde guardar tus copias.");
        return;
      }
      if (this.step() < this.lastStep) {
        this.goToStep(this.step() + 1);
        return;
      }
      if (this.needsProtectionInput()) return;
      const encrypted = this.protection() === "encrypted";
      if (encrypted && this.protectionStage() !== "recovery") {
        if (this.protectionStage() === "choice") {
          this.protectionStage.set("password");
          this.focusAfterRender("#setup-start-title");
        } else {
          const issue = newPasswordIssue(this.password(), this.repeated());
          if (issue) {
            this.error.set(issue.message);
            this.focusAfterRender(`input[name="${issue.field}"]`);
          } else {
            await this.generateRecovery();
          }
        }
        return;
      }
      const settings = {
        business: v.business.trim(),
        opening_date: v.date,
        opening_cents: parseMoney(v.amount, true),
        backup_dir: v.directory,
        retention: 30,
        check_updates: true,
      };
      this.operation.set(
        encrypted ? "Creando el libro cifrado…" : "Preparando tu libro…",
      );
      if (encrypted) {
        const session = currentBookSession();
        if (!session)
          throw Error("No se pudo comprobar la sesión. Vuelve a intentarlo.");
        const initialize = this.security.run("security_initialize_book", {
          session,
          request: {
            settings,
            boxes: this.boxes,
            confirmZero: v.zero,
            password: this.password(),
            recovery: this.recovery(),
            confirmation: this.confirmation(),
          },
        });
        this.confirmation.set("");
        await initialize;
      } else {
        await api.mutate({
          type: "initialize",
          settings,
          boxes: this.boxes,
          confirm_zero: v.zero,
        });
      }
      if (this.destroy.destroyed) return;
      this.initialized.set(true);
      this.clearCredentials();
      await this.openCreatedBook();
    } catch (e) {
      if (!this.destroy.destroyed) {
        if (writeCommitted(e)) {
          this.initialized.set(true);
          this.clearCredentials();
        } else if (this.protectionStage() === "recovery") {
          this.focusAfterRender('input[name="recovery-confirmation"]');
        }
        this.error.set(errorText(e));
      }
    } finally {
      this.operation.set("");
    }
  }
}
