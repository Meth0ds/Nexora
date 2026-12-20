import { MatExpansionModule } from "@angular/material/expansion";
import { MatButtonModule } from "@angular/material/button";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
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
  suspended: "Licencia suspendida",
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
    MatExpansionModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    ReactiveFormsModule,
    Icon,
    ErrorMessage,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./license.component.html",
  styleUrl: "./license.component.scss",
})
export class LicenseComponent {
  private readonly destroy = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly dialogs = inject(MatDialog);
  readonly licensing = inject(LicensingService);
  readonly opening = input(false);
  readonly rings = Array.from({ length: 24 }, (_, index) => index * 7.5);
  readonly code = new FormControl("", { nonNullable: true });
  readonly copied = signal("");
  readonly busy = signal(false);
  readonly error = signal("");
  readonly transfer = signal("");
  readonly announcement = signal("");
  readonly approvalRequired = signal(false);
  readonly replacingCode = signal(false);
  readonly title = computed(() => {
    const info = this.licensing.status();
    if (info?.commercial && info.state === "revoked")
      return "Licencia revocada";
    if (
      info?.state === "renew_soon" &&
      info.licenseExpiresAt &&
      info.expires === info.licenseExpiresAt
    )
      return "La licencia caduca pronto";
    return titles[info?.state ?? "disabled"];
  });
  readonly showActivation = computed(() => {
    const status = this.licensing.status();
    return (
      !!status &&
      (["inactive", "transferred", "revoked", "storage_error"].includes(
        status.state,
      ) ||
        (this.licensing.activationPending() && this.replacingCode()))
    );
  });
  private readonly now = signal(Date.now());
  readonly remaining = computed(() => {
    const status = this.licensing.status();
    if (!status?.canWrite || !status.expires) return "";
    const minutes = Math.floor((status.expires * 1000 - this.now()) / 60000);
    if (minutes < 0) return "Comprueba la autorización.";
    if (!minutes) return "Queda menos de un minuto.";
    const hours = Math.floor(minutes / 60);
    return hours
      ? "Tiempo restante · " + hours + " h " + (minutes % 60) + " min"
      : "Tiempo restante · " + minutes + " min";
  });
  readonly offlineUntil = this.licensing.offlineUntil;
  readonly licenseExpiry = this.licensing.licenseExpiry;

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 30000);
    this.destroy.onDestroy(() => clearInterval(timer));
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

  cancelReplacement() {
    this.code.reset();
    this.error.set("");
    this.replacingCode.set(false);
    this.focus("[data-replace]");
  }

  async run(action: "activate" | "refresh" | "deactivate", code?: string) {
    if (this.busy()) return false;
    this.copied.set("");
    this.busy.set(true);
    this.error.set("");
    this.approvalRequired.set(false);
    this.announcement.set("");
    try {
      await this.licensing.run(action, code);
      this.now.set(Date.now());
      if (this.destroy.destroyed) return false;
      if (
        action === "deactivate" &&
        this.licensing.status()?.transferAvailable
      ) {
        await this.showTransfer();
      } else {
        this.announcement.set(
          action === "refresh" && this.licensing.status()?.canWrite
            ? "Autorización actualizada."
            : this.title(),
        );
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
    const status = this.licensing.status();
    const details = [];
    if (status?.commercial) {
      if (status.device)
        details.push({ label: "Equipo", value: status.device });
      if (status.licenseId)
        details.push({ label: "Licencia", value: status.licenseId });
      if (this.offlineUntil())
        details.push({
          label: "Vencimiento del permiso local",
          value: this.offlineUntil(),
        });
    }
    const confirmed = await firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          data: {
            title: "Desactivar este equipo",
            details: details.length ? details : undefined,
            message: this.licensing.status()?.commercial
              ? "Este equipo dejará de editar. La plaza quedará reservada hasta que venza el permiso sin conexión. Solicita otra invitación para el nuevo equipo."
              : "Se liberará una plaza y recibirás un código para el equipo nuevo. Aquí podrás seguir consultando y exportando el libro.",
            action: "Desactivar equipo",
          },
        })
        .afterClosed(),
    );
    if (!confirmed || this.destroy.destroyed) return;
    if (
      status?.commercial &&
      (status.device !== this.licensing.status()?.device ||
        status.licenseId !== this.licensing.status()?.licenseId ||
        status.expires !== this.licensing.status()?.expires ||
        status.state !== this.licensing.status()?.state)
    ) {
      this.error.set(
        "La autorización ha cambiado. Revisa los datos antes de retirar este equipo.",
      );
      this.focus("[data-license-error]");
      return;
    }
    await this.run("deactivate");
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
    this.copied.set("");
    this.announcement.set("");
    this.focus("[data-show-transfer]");
  }

  async copy(value: string, field = "transfer") {
    this.copied.set("");
    this.announcement.set("");
    try {
      await navigator.clipboard.writeText(value);
      if (!this.destroy.destroyed) {
        this.copied.set(field);
        this.announcement.set("Copiado al portapapeles.");
      }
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
