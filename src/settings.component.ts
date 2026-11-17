import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
  DestroyRef,
} from "@angular/core";
import { FormControl, FormGroup } from "@angular/forms";
import { MatDialog, MatDialogRef } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { UI, Icon, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { UpdaterService } from "./updater.service";
import { ConfirmComponent } from "./confirm.component";
import { api, chooseDirectory, desktop } from "./api";
import { inputMoney, parseMoney } from "./money";
import type { RestorePreview, CashBox, Settings } from "./types";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { isMacPlatform } from "./platform";
@Component({
  standalone: true,
  imports: [...UI, Icon, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./settings.component.html",
  styleUrl: "./settings.component.scss",
})
export class SettingsComponent {
  private readonly destroyRef = inject(DestroyRef);
  private inspectionRevision = 0;
  private restoreCommitted = false;
  store = inject(BookService);
  updater = inject(UpdaterService);
  ref = inject(MatDialogRef<SettingsComponent>);
  dialogs = inject(MatDialog);
  tab = signal("general");
  error = signal("");
  message = signal("");
  busy = signal(false);
  candidate = signal<RestorePreview | null>(null);
  restorePath = new FormControl("", { nonNullable: true });
  desktop = desktop;
  mac = isMacPlatform();
  constructor() {
    this.restorePath.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      ++this.inspectionRevision;
      this.candidate.set(null);
      if (
        this.message() ===
        "Copia comprobada. Revisa sus datos antes de restaurar."
      )
        this.message.set("");
    });
    this.ref
      .keydownEvents()
      .pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !this.dialogs.openDialogs.some((d) => d !== this.ref)
        ) {
          event.preventDefault();
          void this.close();
        }
      });
  }
  original = { ...this.store.book()!.settings! };
  boxes = signal(this.store.book()!.boxes.map((b) => ({ ...b })));
  newBox = new FormControl("", { nonNullable: true });
  form = new FormGroup({
    business: new FormControl(this.original.business, { nonNullable: true }),
    opening_date: new FormControl(this.original.opening_date, {
      nonNullable: true,
    }),
    opening: new FormControl(inputMoney(this.original.opening_cents), {
      nonNullable: true,
    }),
    backup_dir: new FormControl(this.original.backup_dir, {
      nonNullable: true,
    }),
    retention: new FormControl(this.original.retention, { nonNullable: true }),
    check_updates: new FormControl(this.original.check_updates, {
      nonNullable: true,
    }),
  });
  tabs = [
    ["general", "Negocio y apertura"],
    ["boxes", "Cajas"],
    ["backups", "Copias de seguridad"],
    ["app", "Aplicación"],
  ];
  phaseLabels: Record<string, string> = {
    idle: "Actualizaciones de Nexora",
    checking: "Buscando actualizaciones…",
    current: "Nexora está al día",
    available: "Hay una nueva versión disponible",
    downloading: "Descargando actualización…",
    downloaded: "Actualización verificada y lista",
    backing_up: "Protegiendo tu libro…",
    installing: "Iniciando la instalación…",
    restart_pending: "Actualización instalada",
    error: "No se ha completado la actualización",
  };
  downloadedSize() {
    return (
      new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 }).format(
        this.updater.status().received / (1024 * 1024),
      ) + " MB"
    );
  }
  async confirm(title: string, message: string, action: string) {
    return firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          width: "460px",
          data: { title, message, action },
        })
        .afterClosed(),
    );
  }
  async close() {
    if (this.busy() || this.updater.locked()) return;
    if (
      this.hasChanges() &&
      !(await this.confirm(
        "¿Descartar los cambios?",
        "Hay ajustes que todavía no has guardado.",
        "Descartar",
      ))
    )
      return;
    this.ref.close();
  }
  dirtyBoxes = new Set<string>();
  originalBoxes = this.boxes().map((b) => ({ ...b }));
  hasChanges() {
    const v = this.form.getRawValue();
    try {
      return (
        JSON.stringify({
          ...this.original,
          ...v,
          opening: undefined,
          business: v.business.trim(),
          opening_cents: parseMoney(v.opening, true),
        }) !== JSON.stringify({ ...this.original, opening: undefined }) ||
        this.boxesDirty
      );
    } catch {
      return true;
    }
  }
  get boxesDirty() {
    return (
      !!this.newBox.value.trim() ||
      this.boxes().some((b) => {
        const old = this.originalBoxes.find((x) => x.id === b.id);
        return !old || b.name.trim() !== old.name || b.active !== old.active;
      })
    );
  }
  updateBox(id: string, patch: Partial<CashBox>) {
    this.boxes.update((bs) =>
      bs.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    );
    this.dirtyBoxes.add(id);
  }
  lastActive = (box: CashBox) =>
    box.active && this.boxes().filter((b) => b.active).length === 1;
  async work(
    fn: () => Promise<void>,
    success: string,
    refresh: "write" | "backup" | "none" = "write",
  ) {
    if (
      this.busy() ||
      this.updater.locked() ||
      (refresh === "write" && this.store.refreshRequired())
    )
      return false;
    this.busy.set(true);
    this.error.set("");
    this.message.set("");
    try {
      await fn();
      if (refresh !== "none") {
        const result = await this.store.refresh();
        if (result !== "applied") {
          this.message.set(success);
          this.error.set(
            refresh === "write"
              ? this.store.requireRefresh().message
              : "La copia se ha creado. Actualiza el libro para consultar su estado.",
          );
          return false;
        }
      }
      this.message.set(success);
      return true;
    } catch (e) {
      this.error.set(errorText(e));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
  async refreshBook() {
    const refreshed = await this.work(
      async () => {
        const result = await this.store.refresh();
        if (result !== "applied")
          throw Error(
            this.store.error() || "El libro todavía se está actualizando.",
          );
      },
      "Libro actualizado.",
      "none",
    );
    if (refreshed && this.restoreCommitted) this.ref.close();
  }
  async save() {
    try {
      const v = this.form.getRawValue();
      if (
        !Number.isInteger(v.retention) ||
        v.retention < 1 ||
        v.retention > 365
      )
        throw Error("Conserva entre 1 y 365 copias automáticas.");
      const next: Settings = {
        business: v.business.trim(),
        opening_date: v.opening_date,
        opening_cents: parseMoney(v.opening, true),
        backup_dir: v.backup_dir,
        retention: v.retention,
        check_updates: v.check_updates,
      };
      if (
        (next.opening_cents !== this.original.opening_cents ||
          next.opening_date !== this.original.opening_date) &&
        !(await this.confirm(
          "¿Modificar la apertura?",
          "Se recalcularán los saldos. Se conservarán una copia previa y el historial.",
          "Guardar apertura",
        ))
      )
        return;
      await this.work(async () => {
        await api.mutate({ type: "save_settings", settings: next });
        this.original = next;
        this.form.controls.business.setValue(next.business, {
          emitEvent: false,
        });
        this.form.markAsPristine();
      }, "Ajustes guardados.");
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
  async choose() {
    try {
      const d = await chooseDirectory();
      if (d) {
        this.form.controls.backup_dir.setValue(d);
        this.form.markAsDirty();
      }
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
  async saveBox(input: CashBox) {
    const box = { ...input, name: input.name.trim() };
    await this.work(async () => {
      const id = await api.mutate({ type: "save_box", cash_box: box });
      this.boxes.update((bs) =>
        box.id
          ? bs.map((b) => (b.id === id ? { ...box, id } : b))
          : [...bs, { ...box, id }],
      );
      if (!box.id) this.newBox.setValue("");
      this.dirtyBoxes.delete(id);
      this.originalBoxes = this.originalBoxes.some((b) => b.id === id)
        ? this.originalBoxes.map((b) => (b.id === id ? { ...box, id } : b))
        : [...this.originalBoxes, { ...box, id }];
    }, "Caja guardada.");
  }
  async backup() {
    try {
      const destination = desktop
        ? await chooseDirectory()
        : this.form.controls.backup_dir.value;
      if (!destination) return;
      await this.work(
        async () => {
          const copy = await api.backup(destination);
          this.restorePath.setValue(copy.path);
        },
        "Copia de seguridad creada y comprobada.",
        "backup",
      );
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
  async pickRestore() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        filters: [{ name: "Copia de Nexora", extensions: ["sqlite"] }],
        title: "Seleccionar copia de Nexora",
      });
      if (typeof path === "string" && !this.destroyRef.destroyed) {
        this.restorePath.setValue(path);
        await this.inspect();
      }
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
  async inspect() {
    if (this.busy() || this.updater.locked() || this.destroyRef.destroyed)
      return;
    const revision = ++this.inspectionRevision;
    const path = this.restorePath.value;
    this.candidate.set(null);
    this.busy.set(true);
    this.error.set("");
    this.message.set("");
    try {
      const inspected = await api.inspect(path);
      if (this.destroyRef.destroyed || revision !== this.inspectionRevision)
        return;
      this.candidate.set(inspected);
      this.message.set(
        "Copia comprobada. Revisa sus datos antes de restaurar.",
      );
    } catch (error) {
      if (!this.destroyRef.destroyed && revision === this.inspectionRevision)
        this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
    }
  }
  async restore() {
    const c = this.candidate();
    if (
      !c ||
      c.path !== this.restorePath.value ||
      !(await this.confirm(
        "¿Restaurar esta copia?",
        `${c.business} · ${c.entries} movimientos. Se sustituirá el libro actual después de conservar una copia de recuperación.`,
        "Restaurar copia",
      ))
    )
      return;
    if (
      this.candidate()?.token !== c.token ||
      c.path !== this.restorePath.value
    )
      return;
    const restored = await this.work(async () => {
      this.candidate.set(null);
      await api.restore(c.token);
      this.restoreCommitted = true;
      this.store.selected.set(new Set());
    }, "Copia restaurada.");
    if (restored) this.ref.close();
  }
  async history() {
    const { HistoryComponent } = await import("./history.component");
    this.dialogs.open(HistoryComponent, {
      data: { id: null },
      width: "760px",
      maxHeight: "90dvh",
    });
  }
  date = (v: string) => new Date(v).toLocaleString("es-ES");
  progress = () =>
    this.updater.status().total
      ? Math.round(
          (100 * this.updater.status().received) / this.updater.status().total,
        )
      : 0;
}
