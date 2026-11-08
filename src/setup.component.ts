import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from "@angular/core";
import { FormControl, FormGroup, Validators } from "@angular/forms";
import { UI, Icon, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { api, call, chooseDirectory } from "./api";
import { parseMoney, today, dateLabel } from "./money";
@Component({
  selector: "nx-setup",
  standalone: true,
  imports: [...UI, Icon, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    ".setup-story{background:var(--navy);border-right:4px solid #00cbb9}.setup-story h1{font-size:38px;line-height:1.2;letter-spacing:-1px}.setup-story .eyebrow{color:#b5cbd7}.setup-content{max-width:600px}.setup-review{padding:16px;background:#f3f7f8;border:1px solid var(--line);border-radius:12px;margin:20px 0}.setup-review h3{font-size:14px;margin-bottom:12px}.setup-review dl{display:grid;grid-template-columns:100px 1fr;gap:8px;margin:0;font-size:13px}.setup-review dt{color:var(--muted)}.setup-review dd{margin:0;overflow-wrap:anywhere}",
  ],
  template: ` <main class="setup-shell">
    <aside class="setup-story">
      <img src="/app-icon.png" alt="" />
      <div>
        <span class="eyebrow">CONTROL DE CAJAS Y TESORERÍA</span>
        <h1>Cada movimiento.<br />Todo en su sitio.</h1>
        <p>Tu efectivo, claro y al día.</p>
      </div>
      <p><nx-icon name="shield" /> Tu información permanece en este equipo.</p>
    </aside>
    <section class="setup-content">
      <img src="/logo.png" alt="Nexora" class="setup-logo" />
      <div class="step-track">
        @for (n of [1, 2, 3, 4]; track n) {
          <span [class.active]="n <= step()">{{ n }}</span>
        }
      </div>
      <p class="eyebrow">PASO {{ step() }} DE 4</p>
      <h2>{{ titles[step() - 1] }}</h2>
      <p class="muted">{{ descriptions[step() - 1] }}</p>
      <nx-error [message]="error()" />
      <form [formGroup]="form" (ngSubmit)="next()">
        @switch (step()) {
          @case (1) {
            <mat-form-field appearance="outline"
              ><mat-label>Nombre del negocio o del libro</mat-label
              ><input
                matInput
                formControlName="business"
                maxlength="200"
                required
                autofocus
            /></mat-form-field>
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
            <mat-form-field appearance="outline"
              ><mat-label>Fecha de apertura</mat-label
              ><input
                matInput
                type="date"
                formControlName="date"
                required /></mat-form-field
            ><mat-form-field appearance="outline"
              ><mat-label>Efectivo inicial (€)</mat-label
              ><input
                matInput
                formControlName="amount"
                inputmode="decimal"
                required /></mat-form-field
            ><mat-checkbox formControlName="zero"
              >Confirmo que el efectivo inicial es cero</mat-checkbox
            >
          }
          @case (4) {
            <mat-form-field appearance="outline"
              ><mat-label>Carpeta de copias</mat-label
              ><input
                matInput
                formControlName="directory"
                required /></mat-form-field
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
            [disabled]="step() === 1 || busy()"
            (click)="step.set(step() - 1)"
          >
            Atrás</button
          ><button mat-flat-button [disabled]="busy()">
            {{
              busy()
                ? "Preparando tu libro…"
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
  store = inject(BookService);
  dateLabel = dateLabel;
  chosenBoxes = () =>
    this.boxes
      .filter((b) => b.active)
      .map((b) => b.name)
      .join(" · ");
  step = signal(1);
  error = signal("");
  busy = signal(false);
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
      .then((d) => this.form.controls.directory.setValue(d))
      .catch((e) => this.error.set(errorText(e)));
  }
  async choose() {
    try {
      const d = await chooseDirectory();
      if (d) this.form.controls.directory.setValue(d);
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
  async next() {
    if (this.busy()) return;
    this.error.set("");
    try {
      const v = this.form.getRawValue();
      if (this.step() === 1 && !v.business.trim())
        throw Error("Escribe el nombre de tu negocio.");
      if (this.step() === 2 && !this.boxes.some((box) => box.active))
        throw Error("Selecciona al menos una caja de venta.");
      if (this.step() === 3 && parseMoney(v.amount, true) === "0" && !v.zero)
        throw Error("Confirma que el efectivo inicial es cero.");
      if (this.step() < 4) {
        this.step.update((n) => n + 1);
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
      await this.store.load();
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
