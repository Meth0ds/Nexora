import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatInputModule } from "@angular/material/input";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatButtonModule } from "@angular/material/button";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
} from "@angular/core";
import { ReactiveFormsModule, FormControl } from "@angular/forms";
import { MatDialog } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { ConfirmComponent } from "./confirm.component";
import { ErrorMessage, Icon } from "./ui";
import { errorText } from "./book.service";
import { errorCode } from "./ipc-error";
import { LicensingService } from "./licensing.service";

const titles = {
  disabled: "Licencia",
  inactive: "Activa Nexora en este equipo",
  pending_approval: "Activación pendiente de aprobación",
  pending_seat: "Todas las plazas están ocupadas",
  active: "Licencia activa",
  renew_soon: "Renueva el acceso sin conexión",
  expired: "Autorización sin conexión vencida",
  license_expired: "Licencia caducada",
  revoked: "Equipo desactivado",
  transferred: "Equipo desactivado",
  transfer_pending: "Traslado pendiente",
  clock: "Comprueba la fecha y hora del equipo",
  storage_error: "Almacenamiento de licencia no disponible",
  validation_required: "Licencia pendiente de verificar",
  configuration: "Servicio de activación sin configurar",
};

@Component({
  selector: "nx-license",
  standalone: true,
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    ReactiveFormsModule,
    Icon,
    ErrorMessage,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let info = licensing.status();
    @if (licensing.checkState(); as check) {
      @if (check === "error") {
        <nx-error heading="No se pudo comprobar la licencia"
          message="Puedes consultar y exportar el libro mientras recuperas el acceso." />
      } @else {
        <p role="status">Comprobando la licencia…</p>
      }
      <button type="button" mat-flat-button disabledInteractive
        data-license-retry [disabled]="check === 'checking'" (click)="retryStatus()">
        Volver a intentar
      </button>
    } @else if (info) {
      <div
        class="license-state"
        [class.ready]="info.canWrite && info.state !== 'renew_soon'"
        [class.attention]="info.state === 'renew_soon' || (!info.canWrite && info.state !== 'inactive')"
      >
        <nx-icon [name]="info.canWrite ? 'check' : 'lock'" />
        <div>
          <h4 tabindex="-1" data-license-state>{{ title() }}</h4>
          @if (opening() && (info.state === "active" || info.state === "renew_soon")) {
            <p>Disponible sin conexión hasta el {{ offlineUntil() }}.</p>
          } @else if (info.state === "clock") {
            <p>
              Activa la fecha y hora automáticas del sistema y actualiza la
              autorización.
            </p>
          } @else if (info.state === "transfer_pending") {
            <p>
              Conéctate a Internet para confirmar la desactivación y recuperar
              el código de traslado.
            </p>
          } @else if (info.state === "pending_approval") {
            <p>Nexora activará el equipo cuando se apruebe la solicitud y haya conexión.</p>
          } @else if (info.state === "pending_seat") {
            <p>El código sigue guardado. Libera una plaza en otro equipo o pide al administrador que la libere y vuelve a comprobar.</p>
          } @else if (info.state === "configuration") {
            <p>
              Instala una versión de Nexora con el servicio de licencias configurado.
            </p>
          } @else if (info.state === "storage_error") {
            <p>
              Reintenta el acceso al almacenamiento protegido. Si el sistema pregunta, autoriza a Nexora a usar el permiso guardado.
            </p>
          } @else if (info.state === "validation_required") {
            <p>Actualiza la licencia para volver a modificar el libro. Puedes consultar y exportar tus datos.</p>
          } @else if (info.state === "license_expired") {
            <p>Solicita una renovación y actualiza la autorización. Puedes consultar, exportar y hacer copias del libro.</p>
          } @else if (!info.canWrite && !opening()) {
            <p>Puedes consultar, exportar y hacer copias del libro.</p>
          }
          @if (opening() && licenseExpiry(); as expiry) {
            <p>{{ info.state === "license_expired" ? "Caducó el" : "La licencia caduca el" }} {{ expiry }}.</p>
          }
        </div>
      </div>

      @if (!opening() && (info.expires || info.licenseExpiresAt)) {
        <dl class="license-details" aria-label="Vigencia y plazas de la licencia">
          <div>
            <dt>Vigencia de la licencia</dt>
            <dd>{{ licenseExpiry() || "Sin caducidad" }}</dd>
          </div>
          @if (info.expires) {
            <div>
              <dt>Caducidad del permiso sin conexión</dt>
              <dd>{{ offlineUntil() }}</dd>
            </div>
          }
          <div>
            <dt>Equipos activos</dt>
            @if (info.seatUsage; as seats) {
              <dd>{{ seats.occupied }} de {{ seats.total }}</dd>
              <dd class="detail-note">
                {{ seats.total - seats.occupied }}
                {{ seats.total - seats.occupied === 1 ? "plaza disponible" : "plazas disponibles" }}
                según la última consulta.
              </dd>
            } @else {
              <dd>Sin datos de plazas</dd>
              <dd class="detail-note">Se mostrarán tras una consulta al servicio de licencias.</dd>
            }
          </div>
        </dl>
      }

      @if (error()) {
        <div tabindex="-1" data-license-error>
          <nx-error
            heading="No se ha completado la operación"
            [message]="error()"
          />
        </div>
      }

      @if (showActivation()) {
        <form class="activation" (submit)="$event.preventDefault(); activate()">
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Código de activación</mat-label>
            <input
              matInput
              type="password"
              maxlength="96"
              [formControl]="code"
              autocomplete="off"
              spellcheck="false"
              [readonly]="busy()"
              data-license-input
            />
            <mat-hint>Pega el código de tu compra o de traslado.</mat-hint>
          </mat-form-field>
          <button
            type="submit"
            mat-flat-button
            disabledInteractive
            [disabled]="busy() || !code.value.trim()"
          >
            {{ licensing.activationPending() ? "Usar otro código" : "Activar equipo" }}
          </button>
        </form>
      }

      @if (info.canRefresh || info.transferAvailable) {
        <div class="license-actions">
          @if (info.canRefresh) {
            @if (licensing.activationPending()) {
              <button type="button" mat-flat-button disabledInteractive
                [disabled]="busy()" (click)="run('refresh')">
                {{ info.state === "pending_seat" ? "Comprobar plazas" : "Comprobar aprobación" }}
              </button>
              @if (!replacingCode()) {
                <button type="button" mat-button [disabled]="busy()" (click)="replaceCode()">
                  Usar otro código
                </button>
              }
            } @else if (info.state === "storage_error") {
              <button type="button" mat-flat-button disabledInteractive
                [disabled]="busy()" (click)="run('refresh')">
                Reintentar acceso
              </button>
              @if (!replacingCode()) {
                <button type="button" mat-button [disabled]="busy()" (click)="replaceCode()">
                  Usar otro código
                </button>
              }
            } @else if (info.state === "transfer_pending") {
              <button
                type="button"
                mat-flat-button
                disabledInteractive
                [disabled]="busy()"
                (click)="run('deactivate')"
              >
                Completar traslado
              </button>
            } @else {
              <button
                type="button"
                mat-flat-button
                disabledInteractive
                [disabled]="busy()"
                (click)="run('refresh')"
              >
                Actualizar autorización
              </button>
              <button
                type="button"
                mat-stroked-button
                [disabled]="busy()"
                (click)="deactivate()"
              >
                Desactivar y trasladar
              </button>
            }
          }
          @if (info.transferAvailable && !transfer()) {
            <button
              type="button"
              mat-flat-button
              [disabled]="busy()"
              (click)="showTransfer()"
              data-show-transfer
            >
              Ver código de traslado
            </button>
          }
        </div>
      }

      @if (info.transferAvailable && transfer()) {
        <mat-form-field
          appearance="outline"
          subscriptSizing="dynamic"
          class="transfer"
        >
          <mat-label>Código de traslado</mat-label>
          <input
            matInput
            readonly
            [value]="transfer()"
            data-transfer
            autocomplete="off"
            spellcheck="false"
            (focus)="select($event)"
          />
          <mat-hint
            >Guárdalo y pégalo en el equipo nuevo. Se usa una sola
            vez.</mat-hint
          >
        </mat-form-field>
        <div class="license-actions">
          <button type="button" mat-flat-button (click)="copy(transfer())">
            Copiar código
          </button>
          <button type="button" mat-button (click)="hideTransfer()">
            Ocultar código
          </button>
        </div>
      }
      @if (busy()) {
        <mat-progress-bar
          mode="indeterminate"
          aria-label="Comprobando licencia"
        />
      }
      <span class="sr-only" role="status">{{ announcement() }}</span>

      @if (info.device) {
        <details class="device" [open]="approvalRequired() || info.state === 'pending_approval'">
          <summary>Datos para soporte</summary>
          <dl>
            <dt>Identificador de equipo</dt>
            <dd>
              <code>{{ info.device }}</code>
            </dd>
            @if (info.licenseId) {
              <dt>Licencia</dt>
              <dd>
                <code>{{ info.licenseId }}</code>
              </dd>
            }
            @if (info.protection) {
              <dt>Protección de este equipo</dt>
              <dd>{{ info.protection === "hardware" ? "Clave protegida por hardware" : "Modo de compatibilidad" }}</dd>
            }
          </dl>
          <button type="button" mat-button (click)="copy(info.device)">
            Copiar identificador
          </button>
        </details>
      }
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--space-4);
      min-width: 0;
    }
    .license-state {
      display: flex;
      gap: var(--space-3);
      padding: var(--space-4);
      border: 1px solid var(--line);
      border-radius: var(--radius-surface);
      background: var(--surface-subtle);
    }
    .license-state.ready {
      border-color: var(--success-border);
      background: var(--success-surface);
      color: var(--success-text);
    }
    .license-state.attention {
      border-color: var(--warning-border);
      background: var(--warning-surface);
      color: var(--warning-text);
    }
    .license-state nx-icon {
      flex: 0 0 auto;
      align-self: flex-start;
      margin-top: 2px;
    }
    .license-details {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
      gap: var(--space-3);
      margin: 0;
    }
    .license-details > div {
      min-width: 0;
      padding: var(--space-3) var(--space-4);
      border: 1px solid var(--line);
      border-radius: var(--radius-surface);
      background: var(--surface-subtle);
    }
    .license-details dd {
      margin: var(--space-1) 0 0;
      overflow-wrap: anywhere;
      font: var(--mat-sys-title-medium);
    }
    .license-details .detail-note {
      color: var(--muted);
      font: var(--mat-sys-body-small);
    }
    h4 {
      font: var(--mat-sys-title-medium);
      margin: 0;
    }
    p {
      margin: 4px 0 0;
    }
    .activation {
      display: grid;
      gap: var(--space-4);
      justify-items: start;
    }
    .license-actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }
    .device {
      padding: var(--space-3) var(--space-4);
      border: 1px solid var(--line);
      border-radius: var(--radius-control);
      background: var(--surface-subtle);
    }
    summary {
      cursor: pointer;
      font-weight: 500;
    }
    dl {
      margin: var(--space-3) 0 4px;
    }
    dt {
      color: var(--muted);
      font: var(--mat-sys-label-large);
    }
    dd {
      margin: 0 0 var(--space-2);
      overflow-wrap: anywhere;
    }
  `,
})
export class LicenseComponent {
  private readonly destroy = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly dialogs = inject(MatDialog);
  readonly licensing = inject(LicensingService);
  readonly opening = input(false);
  readonly code = new FormControl("", { nonNullable: true });
  readonly busy = signal(false);
  readonly error = signal("");
  readonly transfer = signal("");
  readonly announcement = signal("");
  readonly approvalRequired = signal(false);
  readonly replacingCode = signal(false);
  readonly title = computed(() => {
    const info = this.licensing.status();
    if (info?.state === "renew_soon" && info.licenseExpiresAt && info.expires === info.licenseExpiresAt)
      return "La licencia caduca pronto";
    return titles[info?.state ?? "disabled"];
  });
  readonly showActivation = computed(() => {
    const status = this.licensing.status();
    return (
      !!status &&
      (["inactive", "transferred", "revoked"].includes(status.state)
        || ((this.licensing.activationPending() || status.state === "storage_error") && this.replacingCode()))
    );
  });
  readonly offlineUntil = this.licensing.offlineUntil;
  readonly licenseExpiry = this.licensing.licenseExpiry;

  constructor() {
    afterNextRender(
      () => {
        if (this.opening() && this.showActivation())
          this.host.nativeElement
            .querySelector<HTMLElement>("[data-license-input]")
            ?.focus();
      },
      { injector: this.injector },
    );
  }

  async activate() {
    const value = this.code.value.trim();
    if (!value || this.busy()) return;
    if (await this.run("activate", value)) {
      this.code.reset();
      this.replacingCode.set(false);
      this.transfer.set("");
      this.focus("[data-license-state]");
    }
  }

  replaceCode() {
    this.replacingCode.set(true);
    this.focus("[data-license-input]");
  }

  async retryStatus() {
    if (this.licensing.checkState() !== "error") return;
    await this.licensing.load();
    if (!this.destroy.destroyed) {
      this.focus(this.licensing.checkState() ? "[data-license-retry]" : "[data-license-state]");
    }
  }

  async run(action: "activate" | "refresh" | "deactivate", code?: string) {
    if (this.busy()) return false;
    this.busy.set(true);
    this.error.set("");
    this.approvalRequired.set(false);
    this.announcement.set("");
    try {
      await this.licensing.run(action, code);
      if (this.destroy.destroyed) return false;
      if (
        action === "deactivate" &&
        this.licensing.status()?.transferAvailable
      ) {
        await this.showTransfer();
      } else {
        this.announcement.set(this.title());
      }
      return true;
    } catch (error) {
      if (!this.destroy.destroyed) {
        this.error.set(errorText(error));
        const code = errorCode(error);
        this.approvalRequired.set(code === "LICENSE_APPROVAL");
        this.focus(
          code === "LICENSE_CODE" || code === "LICENSE_UNLINKED"
            ? "[data-license-input]"
            : "[data-license-error]",
        );
      }
      return false;
    } finally {
      if (!this.destroy.destroyed) this.busy.set(false);
    }
  }

  async deactivate() {
    if (this.busy()) return;
    const confirmed = await firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          data: {
            title: "Desactivar este equipo",
            message:
              "Se liberará una plaza y recibirás un código para el equipo nuevo. Aquí podrás seguir consultando y exportando el libro.",
            action: "Desactivar equipo",
          },
        })
        .afterClosed(),
    );
    if (confirmed && !this.destroy.destroyed) await this.run("deactivate");
  }

  async showTransfer() {
    try {
      const code = await this.licensing.transferCode();
      if (this.destroy.destroyed) return;
      this.transfer.set(code);
      this.focus("[data-transfer]");
    } catch (error) {
      if (this.destroy.destroyed) return;
      this.error.set(errorText(error));
      this.focus("[data-license-error]");
    }
  }

  select(event: Event) {
    if (event.currentTarget instanceof HTMLInputElement)
      event.currentTarget.select();
  }

  hideTransfer() {
    this.transfer.set("");
    this.focus("[data-show-transfer]");
  }

  async copy(value: string) {
    this.announcement.set("");
    try {
      await navigator.clipboard.writeText(value);
      if (!this.destroy.destroyed)
        this.announcement.set("Copiado al portapapeles.");
    } catch {
      if (!this.destroy.destroyed) {
        this.error.set(
          "No se pudo copiar. Selecciona el valor y cópialo con el teclado.",
        );
        this.focus(
          this.transfer() ? "[data-transfer]" : "[data-license-error]",
        );
      }
    }
  }

  private focus(selector: string) {
    afterNextRender(
      () => {
        if (!this.destroy.destroyed)
          this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
      },
      { injector: this.injector },
    );
  }
}
