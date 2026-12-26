import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialogRef } from "@angular/material/dialog";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatInputModule } from "@angular/material/input";
import { MatExpansionModule } from "@angular/material/expansion";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import { MatSelectModule } from "@angular/material/select";
import { MatFormFieldModule } from "@angular/material/form-field";
import { UpdaterService, type UpdatePhase } from "./updater.service";
import { DeviceSettings } from "./device-preferences";
import { BookService } from "./book.service";
import { ErrorMessage, Icon } from "./ui";

const titles: Record<UpdatePhase, string> = {
  idle: "Actualizaciones de Nexora",
  checking: "Buscando actualizaciones…",
  current: "Nexora está al día",
  unavailable: "Sin paquete compatible",
  available: "Nueva versión disponible",
  downloading: "Descargando actualización",
  paused: "Descarga pausada",
  verifying: "Verificando la firma…",
  downloaded: "Todo listo para actualizar",
  backing_up: "Protegiendo tu libro…",
  installing: "Instalando la actualización…",
  restart_pending: "Falta reiniciar Nexora",
  installed: "Nexora se ha actualizado",
  pending: "Comprobando el libro",
  recovery: "Verificación pendiente",
  superseded: "Ya tienes una versión posterior",
  interrupted: "La actualización no terminó",
  error: "No se ha completado la actualización",
};
const number = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });
@Component({
  selector: "nx-update-center",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatProgressBarModule,
    MatExpansionModule,
    MatInputModule,
    MatSlideToggleModule,
    MatSelectModule,
    MatFormFieldModule,
    ErrorMessage,
    Icon,
  ],
  templateUrl: "./update-center.component.html",
  styleUrl: "./update-center.component.scss",
})
export class UpdateCenterComponent {
  readonly updater = inject(UpdaterService);
  readonly device = inject(DeviceSettings);
  readonly store = inject(BookService);
  readonly embedded = input(false);
  readonly pending = input(false);
  readonly auto = input<boolean | undefined>();
  readonly dialog = inject(MatDialogRef, { optional: true });
  readonly labels = titles;
  readonly historyLabels: Record<string, string> = {
    handoff: "Instalación iniciada",
    protected: "Copia comprobada",
    interrupted: "Instalación interrumpida",
    pending: "Pendiente de validar",
    recovery: "Revisar el libro",
    installed: "Libro verificado",
    superseded: "Sustituida por una versión posterior",
  };
  readonly date = (time: number) =>
    new Date(time).toLocaleString("es-ES", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  readonly diagnostic = computed(() =>
    this.updater
      .history()
      .map(({ id, from, target, phase, started, updated }) =>
        [
          id,
          from,
          target,
          phase,
          new Date(started).toISOString(),
          updated - started + " ms",
        ].join(" · "),
      )
      .join("\n"),
  );
  readonly blocked = computed(
    () =>
      this.pending() ||
      this.store.saving() ||
      this.store.loading() ||
      this.store.refreshRequired() ||
      this.store.backupBlocked() ||
      this.store.backupRepairing() ||
      !this.store.book()?.settings,
  );
  readonly mb = (n: number) => number.format(n / 1e6) + " MB";
  readonly eta = computed(() => {
    const { speed, total, received } = this.updater.status();
    if (!speed || total <= received) return "";
    const seconds = Math.ceil((total - received) / speed);
    return seconds >= 60
      ? Math.ceil(seconds / 60) + " min restantes"
      : seconds + " s restantes";
  });
  readonly lastCheck = computed(() => {
    const t = this.updater.status().checkedAt;
    return t
      ? new Date(t).toLocaleString("es-ES", {
          dateStyle: "short",
          timeStyle: "short",
        })
      : "";
  });
  readonly groups = computed(() => {
    const groups = new Map<string, string[]>();
    let heading = "Novedades";
    for (const raw of this.updater.status().notes.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      if (/^#{1,4} /.test(line)) {
        heading = line.replace(/^#+ /, "");
        continue;
      }
      const title = /^(fix|correcci[oó]n|corregido)[: ]/i.test(line)
        ? "Correcciones"
        : heading;
      if (!groups.has(title)) groups.set(title, []);
      groups.get(title)!.push(line.replace(/^[-*] /, ""));
    }
    return [...groups].map(([title, items]) => ({ title, items }));
  });
  defer() {
    this.updater.defer();
    if (!this.embedded()) this.dialog?.close();
  }
}
