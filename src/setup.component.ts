import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  signal,
} from "@angular/core";
import { FormControl, FormGroup, Validators } from "@angular/forms";
import { UI, Icon, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { api, call, chooseDirectory } from "./api";
import {
  parseMoney,
  today,
  dateLabel,
  isBookDate,
  MIN_BOOK_DATE,
  MAX_BOOK_DATE,
} from "./money";
@Component({
  selector: "nx-setup",
  standalone: true,
  imports: [...UI, Icon, ErrorMessage],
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
        @for (n of [1, 2, 3, 4]; track n) {
          <span
            role="listitem"
            [class.active]="n <= step()"
            [attr.aria-current]="n === step() ? 'step' : null"
            >{{ n }}</span
          >
        }
      </div>
      <p class="eyebrow">Paso {{ step() }} de 4</p>
      <h2 id="setup-start-title" tabindex="-1">{{ titles[step() - 1] }}</h2>
      <p class="muted">{{ descriptions[step() - 1] }}</p>
      <nx-error [message]="error()" />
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
            <mat-form-field appearance="outline" subscriptSizing="dynamic"
              ><mat-label>Fecha de apertura</mat-label
              ><input
                matInput
                type="date"
                formControlName="date"
                [min]="minDate"
                [max]="maxDate"
                required
              />
              <mat-error
                >Elige una fecha entre 1900 y 9999.</mat-error
              > </mat-form-field
            ><mat-form-field appearance="outline" subscriptSizing="dynamic"
              ><mat-label>Efectivo inicial (€)</mat-label
              ><input
                matInput
                formControlName="amount"
                inputmode="decimal"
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
              ><input matInput formControlName="directory" required />
              <mat-error
                >Indica dónde guardar tus copias.</mat-error
              > </mat-form-field
            ><button mat-stroked-button type="button" (click)="choose()">
              <nx-icon name="folder" /> Elegir carpeta
            </button>
            <p class="help">
              Se conservarán las últimas 30 copias automáticas. Podrás cambiarlo
              en Ajustes.
            </p>
          }
        }
        @if (step() === 4) {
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
            </dl>
          </section>
        }
        <div class="form-footer">
          <button
            mat-button
            type="button"
            [disabled]="step() === 1 || busy() || initialized()"
            (click)="goToStep(step() - 1)"
          >
            Atrás</button
          ><button mat-flat-button [disabled]="busy()">
            {{
              busy()
                ? "Preparando tu libro…"
                : initialized()
                  ? "Actualizar libro"
                  : step() === 4
                    ? "Abrir mi libro"
                    : "Continuar"
            }}<nx-icon name="chevron" />
          </button>
        </div>
      </form>
    </section>
  </main>`,
})
export class SetupComponent {
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private injector = inject(Injector);
  store = inject(BookService);
  dateLabel = dateLabel;
  readonly minDate = MIN_BOOK_DATE;
  readonly maxDate = MAX_BOOK_DATE;
  chosenBoxes = () =>
    this.boxes
      .filter((b) => b.active)
      .map((b) => b.name)
      .join(" · ");
  step = signal(1);
  error = signal("");
  busy = signal(false);
  initialized = signal(false);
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
    "Una copia automática antes del primer cambio de cada día.",
  ];
  boxes = [1, 2, 3, 10, 11].map((n) => ({
    id: String(n),
    name: `Caja ${n}`,
    active: true,
  }));
  form = new FormGroup({
    business: new FormControl("", {
      nonNullable: true,
      validators: [Validators.required],
    }),
    date: new FormControl(today(), { nonNullable: true }),
    amount: new FormControl("0,00", { nonNullable: true }),
    zero: new FormControl(false, { nonNullable: true }),
    directory: new FormControl("", { nonNullable: true }),
  });
  constructor() {
    call<string>("default_backup_dir")
      .then((d) => {
        if (!this.form.controls.directory.dirty)
          this.form.controls.directory.setValue(d);
      })
      .catch((e) => this.error.set(errorText(e)));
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
    this.focusAfterRender(`[formControlName="${name}"]`);
  }
  async next() {
    if (this.busy()) return;
    this.error.set("");
    try {
      if (this.initialized()) {
        this.busy.set(true);
        if (!(await this.store.load()))
          throw Error(
            "El libro ya está configurado. Reintenta actualizar la vista.",
          );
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
      if (this.step() < 4) {
        this.goToStep(this.step() + 1);
        return;
      }
      if (!v.directory.trim()) {
        this.invalidField("directory", "Indica dónde guardar tus copias.");
        return;
      }
      this.busy.set(true);
      await api.mutate({
        type: "initialize",
        settings: {
          business: v.business.trim(),
          opening_date: v.date,
          opening_cents: parseMoney(v.amount, true),
          backup_dir: v.directory,
          retention: 30,
          check_updates: true,
        },
        boxes: this.boxes,
        confirm_zero: v.zero,
      });
      this.initialized.set(true);
      if (!(await this.store.load()))
        throw Error(
          "El libro ya está configurado. Reintenta actualizar la vista.",
        );
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
