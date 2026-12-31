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
  viewChild,
} from "@angular/core";
import { BreakpointObserver } from "@angular/cdk/layout";
import { toSignal } from "@angular/core/rxjs-interop";
import { ReactiveFormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatMenuModule } from "@angular/material/menu";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import {
  MatStepper,
  MatStepperIntl,
  MatStepperModule,
} from "@angular/material/stepper";
import { MatToolbarModule } from "@angular/material/toolbar";
import { map } from "rxjs";
import { call, chooseDirectory, desktop } from "./api";
import { BookSecurity } from "./book-security.service";
import { DateFieldComponent } from "./date-field.component";
import { errorText } from "./ipc-error";
import { morph } from "./motion";
import { MoneyInputDirective } from "./money-input.directive";
import { newPasswordIssue } from "./security-credential.component";
import { SettingsSectionArt } from "./settings-section-art.component";
import { SetupBoxesComponent } from "./setup-boxes.component";
import { SetupDraft, type SetupIssue } from "./setup-draft";
import { ProtectionArtComponent } from "./protection-art.component";
import { SetupOpening } from "./setup-opening";
import { SetupProtection } from "./setup-protection";
import { SetupProtectionComponent } from "./setup-protection.component";
import {
  SetupSummaryComponent,
  type SetupStep,
  type SetupSummary,
} from "./setup-summary.component";
import { ErrorMessage, Icon } from "./ui";

function spanishStepper() {
  return Object.assign(new MatStepperIntl(), {
    completedLabel: "Completado",
    editableLabel: "Completado, se puede editar",
    optionalLabel: "Opcional",
  });
}

@Component({
  selector: "nx-setup",
  imports: [
    DateFieldComponent,
    ErrorMessage,
    Icon,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatMenuModule,
    MatProgressBarModule,
    MatStepperModule,
    MatToolbarModule,
    MoneyInputDirective,
    ReactiveFormsModule,
    SettingsSectionArt,
    SetupBoxesComponent,
    ProtectionArtComponent,
    SetupProtectionComponent,
    SetupSummaryComponent,
  ],
  providers: [{ provide: MatStepperIntl, useFactory: spanishStepper }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./setup.component.scss",
  templateUrl: "./setup.component.html",
})
export class SetupComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly security = inject(BookSecurity);
  private readonly breakpoints = inject(BreakpointObserver);
  private readonly stepper = viewChild(MatStepper);
  readonly desktop = desktop;
  readonly chooseBook = output<void>();
  readonly recoverCopy = output<void>();
  readonly draft = new SetupDraft(
    this.security.state()?.bookAlias?.trim() ?? "",
  );
  readonly form = this.draft.form;
  readonly protection = new SetupProtection();
  private readonly opening = new SetupOpening(this.protection);
  readonly initialized = this.opening.initialized;
  readonly compact = this.matches("(max-width: 599.98px)");
  readonly medium = this.matches("(max-width: 1039.98px)");

  readonly steps: readonly { id: SetupStep; label: string }[] = [
    { id: "business", label: "Negocio" },
    { id: "boxes", label: "Cajas" },
    { id: "backups", label: "Copias" },
    ...(desktop ? [{ id: "protection" as const, label: "Protección" }] : []),
    { id: "review", label: "Revisar" },
  ];
  readonly step = signal<SetupStep>("business");
  readonly index = computed(() =>
    this.steps.findIndex(({ id }) => id === this.step()),
  );
  /** Later steps come from the end side and earlier ones from the start. */
  readonly backward = signal(false);
  /** Each view, protection stages included, enters with its own motion. */
  readonly view = computed(() =>
    this.step() === "protection"
      ? `protection-${this.protection.stage()}`
      : this.step(),
  );
  readonly progress = computed(() =>
    this.initialized() ? 1 : (this.index() + 1) / this.steps.length,
  );
  readonly art = computed(() => {
    const step = this.step();
    if (step === "boxes" || step === "backups") return step;
    return "general";
  });
  private readonly passed = signal<ReadonlySet<SetupStep>>(new Set());
  private readonly values = toSignal(
    this.form.valueChanges.pipe(map(() => this.form.getRawValue())),
    { initialValue: this.form.getRawValue() },
  );
  readonly completed = computed<ReadonlySet<SetupStep>>(() => {
    this.values();
    return new Set([...this.passed()].filter((step) => this.valid(step)));
  });
  readonly summary = computed<SetupSummary>(() => {
    const value = this.values();
    return {
      business: value.business.trim(),
      date: value.date,
      cents: this.draft.cents(),
      boxes: value.boxes.map((box) => box.name.trim()).filter(Boolean),
      directory: value.directory,
      encrypted:
        desktop && this.protection.choice()
          ? this.protection.choice() === "encrypted"
          : null,
    };
  });
  readonly startsAtZero = computed(() => this.summary().cents === "0");

  readonly error = signal("");
  readonly zeroError = signal("");
  readonly operation = signal("");
  readonly busy = computed(() => !!this.operation());
  readonly heading = computed(() => {
    if (this.initialized())
      return {
        title: "Tu libro está listo",
        text: "Ya está creado. Actualiza la vista para abrirlo.",
      };
    switch (this.step()) {
      case "business":
        return {
          title: "Empecemos por tu negocio",
          text: "El nombre aparecerá en el libro y en los informes.",
        };
      case "boxes":
        return {
          title: "Tus cajas de venta",
          text: "Indican de dónde viene la recaudación. Podrás cambiarlas en Ajustes.",
        };
      case "backups":
        return {
          title: "Copias de seguridad",
          text: "Nexora guarda una copia local tras cada cambio y envía otra a la carpeta que elijas.",
        };
      case "review":
        return {
          title: "Revisa tu libro",
          text: "Comprueba los datos antes de crearlo.",
        };
      case "protection":
        return this.protectionHeading();
    }
  });
  readonly actionLabel = computed(() => {
    if (this.initialized()) return "Actualizar libro";
    return this.step() === "review" ? "Crear libro" : "Continuar";
  });
  readonly needsProtectionInput = computed(
    () => this.step() === "protection" && this.protection.needsInput(),
  );

  constructor() {
    void this.loadDefaultDirectory();
  }

  private matches(query: string) {
    return toSignal(
      this.breakpoints.observe(query).pipe(map((state) => state.matches)),
      { initialValue: false },
    );
  }

  private protectionHeading() {
    switch (this.protection.stage()) {
      case "choice":
        return {
          title: "Protege tu libro",
          text: "El cifrado protege el libro y sus copias nuevas cuando están cerrados.",
        };
      case "password":
        return {
          title: "Elige una contraseña",
          text: "Usa al menos 15 caracteres. Una frase larga que recuerdes bien puede servir.",
        };
      case "recovery":
        return {
          title: "Guarda tu clave de emergencia",
          text: "Guárdala en un gestor de contraseñas o en papel. Si pierdes la contraseña y la clave, perderás el acceso al libro y a sus copias cifradas.",
        };
    }
  }

  private valid(step: SetupStep) {
    if (step === "review") return false;
    if (step === "protection") return this.protection.ready();
    return !this.draft.validate(step);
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
    if (this.busy() || this.initialized()) return;
    if (this.step() === "protection" && this.protection.stage() !== "choice") {
      this.error.set("");
      this.backward.set(true);
      this.morph(() => this.protection.back());
      this.focusTitle();
      return;
    }
    const previous = this.steps[this.index() - 1];
    if (previous) this.goToStep(previous.id);
  }

  async generateRecovery() {
    if (this.busy()) return;
    this.error.set("");
    this.operation.set("Generando la clave de emergencia…");
    try {
      await this.protection.generateRecovery();
      if (!this.destroy.destroyed) this.focusTitle();
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      this.operation.set("");
    }
  }

  async choose() {
    try {
      const path = await chooseDirectory();
      if (path && !this.destroy.destroyed) {
        this.form.controls.directory.setValue(path);
        this.form.controls.directory.markAsDirty();
      }
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    }
  }

  goToStep(step: SetupStep) {
    if (step === this.step()) return;
    this.error.set("");
    const target = this.steps.findIndex(({ id }) => id === step);
    this.backward.set(target < this.index());
    this.morph(() => this.step.set(step));
    this.focusTitle();
  }

  /** The step headers move the stepper on their own. */
  headerSelected(index: number) {
    const step = this.steps[index];
    if (step) this.goToStep(step.id);
  }

  private continueFrom(step: SetupStep) {
    this.passed.update((passed) => new Set(passed).add(step));
    // The stepper reads its position before the state of each step, and
    // refuses to advance past one that is not completed yet.
    const current = this.stepper()?.selected;
    if (current) current.completed = true;
    const next = this.steps[this.index() + 1];
    if (next) this.goToStep(next.id);
  }

  private morph(change: () => void) {
    morph(
      () => this.host.nativeElement.querySelector<HTMLElement>(".setup-step"),
      change,
      this.injector,
    );
  }

  private focusTitle() {
    this.focusAfterRender("#setup-start-title");
  }

  private focusAfterRender(selector: string) {
    afterNextRender(
      () =>
        this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(),
      { injector: this.injector },
    );
  }

  private showIssue({ field, message, index }: SetupIssue) {
    if (field === "boxes") {
      this.focusAfterRender(
        `nx-setup-boxes li:nth-child(${(index ?? 0) + 1}) input`,
      );
      return;
    }
    if (field === "zero") {
      this.zeroError.set(message);
      this.focusAfterRender('mat-checkbox[formControlName="zero"] input');
      return;
    }
    const control = this.form.controls[field];
    control.setErrors({ message });
    control.markAsTouched();
    this.focusAfterRender(
      `[formControlName="${field}"]${field === "date" ? " input" : ""}`,
    );
  }

  private failProtection(field: string, message: string) {
    this.error.set(message);
    this.focusAfterRender(`input[name="${field}"]`);
  }

  private async advanceProtection() {
    const protection = this.protection;
    if (protection.needsInput()) return;
    if (
      protection.stage() === "choice" &&
      protection.choice() === "encrypted"
    ) {
      this.backward.set(false);
      this.morph(() => protection.stage.set("password"));
      this.focusTitle();
    } else if (protection.stage() === "password") {
      const issue = newPasswordIssue(
        protection.password(),
        protection.repeated(),
      );
      if (issue) this.failProtection(issue.field, issue.message);
      else await this.generateRecovery();
    } else if (protection.stage() === "recovery" && !protection.confirmed()) {
      this.failProtection(
        "recovery-confirmation",
        "La clave de emergencia no coincide con la que has guardado.",
      );
    } else this.continueFrom("protection");
  }

  async next() {
    if (this.busy()) return;
    this.error.set("");
    this.zeroError.set("");
    const step = this.step();
    if (!this.initialized()) {
      if (step === "protection") return this.advanceProtection();
      if (step !== "review") {
        const issue = this.draft.validate(step);
        return issue ? this.showIssue(issue) : this.continueFrom(step);
      }
      // A completed step can become invalid when it is edited later.
      const pending = this.steps.find(
        ({ id }) => id !== "review" && !this.valid(id),
      );
      if (pending) return this.goToStep(pending.id);
    }
    await this.create();
  }

  private async create() {
    const encrypted = this.protection.choice() === "encrypted";
    this.operation.set(
      this.initialized()
        ? "Abriendo tu libro…"
        : encrypted
          ? "Creando el libro cifrado…"
          : "Creando tu libro…",
    );
    // The book appears as soon as it is read, before this call returns.
    const page = document.documentElement;
    page.classList.add("book-created");
    try {
      await this.opening.open(this.draft);
      setTimeout(() => page.classList.remove("book-created"), 1200);
    } catch (error) {
      page.classList.remove("book-created");
      if (this.destroy.destroyed) return;
      const message = errorText(error);
      if (!this.initialized() && encrypted) {
        // The key confirmation is never kept after an attempt.
        this.goToStep("protection");
        this.failProtection("recovery-confirmation", message);
      } else {
        this.error.set(message);
        this.focusTitle();
      }
    } finally {
      this.operation.set("");
    }
  }
}
