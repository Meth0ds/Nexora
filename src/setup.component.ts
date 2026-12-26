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
  output,
  signal,
} from "@angular/core";
import { ReactiveFormsModule } from "@angular/forms";
import { MatRadioModule } from "@angular/material/radio";
import { Icon, ErrorMessage } from "./ui";
import { errorText } from "./ipc-error";
import { call, chooseDirectory, desktop } from "./api";
import { BookSecurity } from "./book-security.service";
import { SetupDraft, type SetupIssue } from "./setup-draft";
import { SetupOpening } from "./setup-opening";
import { SetupProtection } from "./setup-protection";
import {
  newPasswordIssue,
  SecurityCredentialComponent,
} from "./security-credential.component";
import { dateLabel } from "./money";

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
  templateUrl: "./setup.component.html",
})
export class SetupComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly security = inject(BookSecurity);
  private readonly initialName = this.security.state()?.bookAlias?.trim() ?? "";
  readonly desktop = desktop;
  readonly chooseBook = output<void>();
  readonly recoverCopy = output<void>();
  readonly steps = desktop ? [1, 2, 3, 4, 5] : [1, 2, 3, 4];
  readonly lastStep = this.steps.length;
  private readonly draft = new SetupDraft(this.initialName);
  readonly protection = new SetupProtection();
  private readonly opening = new SetupOpening(this.protection);
  readonly initialized = this.opening.initialized;
  readonly form = this.draft.form;
  readonly boxes = this.draft.boxes;
  readonly dateLabel = dateLabel;
  chosenBoxes = () =>
    this.boxes
      .filter((b) => b.active)
      .map((b) => b.name)
      .join(" · ");
  step = signal(this.initialName ? 2 : 1);
  error = signal("");
  readonly operation = signal("");
  readonly busy = computed(() => !!this.operation());
  readonly title = computed(() => {
    if (this.step() < 5) return this.titles[this.step() - 1];
    if (this.initialized()) return "Tu libro está listo";
    switch (this.protection.stage()) {
      case "choice":
        return "Protege tu libro";
      case "password":
        return "Elige una contraseña";
      case "recovery":
        return "Guarda tu clave de emergencia";
    }
  });
  readonly needsProtectionInput = computed(
    () =>
      this.step() === 5 && !this.initialized() && this.protection.needsInput(),
  );
  readonly actionLabel = computed(() => {
    if (this.initialized()) return "Actualizar libro";
    if (this.step() < this.lastStep) return "Continuar";
    if (!this.desktop) return "Abrir mi libro";
    if (this.protection.choice() === "plain") return "Abrir libro sin cifrar";
    return this.protection.stage() === "recovery"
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
  constructor() {
    void this.loadDefaultDirectory();
  }

  private async loadDefaultDirectory() {
    const directory = this.form.controls.directory;
    try {
      const path = await call<string>("default_backup_dir");
      if (!this.destroy.destroyed && !directory.dirty) directory.setValue(path);
    } catch (error) {
      if (!this.destroy.destroyed && !directory.dirty)
        this.error.set(errorText(error));
    }
  }

  back() {
    if (this.step() !== 5 || this.protection.stage() === "choice") {
      this.goToStep(this.step() - 1);
      return;
    }
    this.error.set("");
    this.protection.back();
    this.focusAfterRender("#setup-start-title");
  }

  async generateRecovery() {
    if (this.busy()) return;
    this.error.set("");
    this.operation.set("Generando la clave de emergencia…");
    try {
      await this.protection.generateRecovery();
      if (!this.destroy.destroyed) this.focusAfterRender("#setup-start-title");
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      this.operation.set("");
    }
  }

  async choose() {
    try {
      const d = await chooseDirectory();
      if (d && !this.destroy.destroyed) {
        this.form.controls.directory.setValue(d);
        this.form.controls.directory.markAsDirty();
      }
    } catch (e) {
      if (!this.destroy.destroyed) this.error.set(errorText(e));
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

  private showIssue({ field, message }: SetupIssue) {
    if (field === "boxes" || field === "zero") {
      this.error.set(message);
      this.focusAfterRender(
        field === "boxes"
          ? ".setup-boxes input"
          : 'mat-checkbox[formControlName="zero"] input',
      );
      return;
    }
    const control = this.form.controls[field];
    control.setErrors({ message });
    control.markAsTouched();
    this.focusAfterRender(
      `[formControlName="${field}"]${field === "date" ? " input" : ""}`,
    );
  }

  private async advanceProtection() {
    if (this.protection.stage() === "choice") {
      this.protection.stage.set("password");
      this.focusAfterRender("#setup-start-title");
      return;
    }
    const issue = newPasswordIssue(
      this.protection.password(),
      this.protection.repeated(),
    );
    if (issue) {
      this.error.set(issue.message);
      this.focusAfterRender(`input[name="${issue.field}"]`);
      return;
    }
    await this.generateRecovery();
  }

  async next() {
    if (this.busy()) return;
    this.error.set("");
    if (!this.initialized()) {
      const issue = this.draft.validate(this.step());
      if (issue) return this.showIssue(issue);
      if (this.step() < this.lastStep) return this.goToStep(this.step() + 1);
      if (this.needsProtectionInput()) return;
      if (
        this.protection.choice() === "encrypted" &&
        this.protection.stage() !== "recovery"
      )
        return this.advanceProtection();
    }
    this.operation.set(
      this.initialized()
        ? "Abriendo tu libro…"
        : this.protection.choice() === "encrypted"
          ? "Creando el libro cifrado…"
          : "Preparando tu libro…",
    );
    try {
      await this.opening.open(this.draft);
    } catch (error) {
      if (this.destroy.destroyed) return;
      if (!this.initialized() && this.protection.stage() === "recovery")
        this.focusAfterRender('input[name="recovery-confirmation"]');
      this.error.set(errorText(error));
    } finally {
      this.operation.set("");
    }
  }
}
