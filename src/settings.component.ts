import {
  afterNextRender,
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  inject,
  Injector,
  signal,
  DestroyRef,
} from "@angular/core";
import { FormControl, FormGroup } from "@angular/forms";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogRef,
} from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { UI, Icon, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { UpdaterService } from "./updater.service";
import { ConfirmComponent } from "./confirm.component";
import { api, chooseDirectory, desktop } from "./api";
import {
  inputMoney,
  parseMoney,
  isBookDate,
  MIN_BOOK_DATE,
  MAX_BOOK_DATE,
} from "./money";
import type { BackupInfo, RestorePreview, CashBox, Entry, Settings } from "./types";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { isMacPlatform } from "./platform";
import { BookSecurity, ProtectionChange } from "./book-security.service";
import { SecurityChangeComponent } from "./security-change.component";
import { discardBackup, inspectBackup } from "./security-backup.component";
type SettingsSection = "general" | "boxes" | "backups" | "app" | "security";
type SaveSection = "general" | "backups" | "app";
interface SettingsDialogData {
  section?: SettingsSection;
  setDensity: (value: string) => void;
  revealHistoryEntry?: (entry: Entry) => void;
}

function acceptSavedValue<T>(control: FormControl<T>, submitted: T, saved: T) {
  if (control.value === submitted) control.reset(saved);
}

@Component({
  standalone: true,
  imports: [...UI, Icon, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./settings.component.html",
  styleUrl: "./settings.component.scss",
})
export class SettingsComponent {
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private inspectionRevision = 0;
  private restoreCommitted = false;
  store = inject(BookService);
  readonly security = inject(BookSecurity);
  readonly minDate = MIN_BOOK_DATE;
  readonly maxDate = MAX_BOOK_DATE;
  updater = inject(UpdaterService);
  ref = inject(MatDialogRef<SettingsComponent>);
  dialogs = inject(MatDialog);
  private readonly data = inject<SettingsDialogData | null>(MAT_DIALOG_DATA);
  readonly tab = signal<SettingsSection>(this.data?.section ?? "general");
  readonly showIndex = signal(!this.data?.section);
  readonly recentCopy = signal<BackupInfo | null>(null);
  error = signal("");
  message = signal("");
  busy = signal(false);
  candidate = signal<RestorePreview | null>(null);
  restorePath = new FormControl("", { nonNullable: true });
  desktop = desktop;
  mac = isMacPlatform();
  constructor() {
    this.destroyRef.onDestroy(() => this.clearCandidate());
    this.restorePath.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      ++this.inspectionRevision;
      this.clearCandidate();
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
    density: new FormControl(this.store.density(), { nonNullable: true }),
  });
  readonly tabs = [
    ["general", "Negocio y apertura", "book"],
    ["boxes", "Cajas", "folder"],
    ["backups", "Copias de seguridad", "shield"],
    ...(desktop ? [["security", "Seguridad", "lock"] as const] : []),
    ["app", "Aplicación", "settings"],
  ] as const;

  sectionTitle() {
    return (
      this.tabs.find(([section]) => section === this.tab())?.[1] ?? "Ajustes"
    );
  }

  selectSection(section: SettingsSection) {
    this.showIndex.set(false);
    if (this.tab() !== section) {
      this.tab.set(section);
      this.error.set("");
      this.message.set("");
    }
    afterNextRender(
      () => {
        const panel =
          this.host.nativeElement.querySelector<HTMLElement>(".settings-body");
        if (panel) panel.scrollTop = 0;
        panel
          ?.querySelector<HTMLElement>("#settings-section-title")
          ?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  backToIndex() {
    this.showIndex.set(true);
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(".settings-nav .active")?.focus(), { injector: this.injector });
  }

  phaseLabels: Record<string, string> = {
    idle: "Actualizaciones de Nexora",
    checking: "Buscando actualizaciones…",
    current: "Nexora está al día",
    unavailable: "No hay una actualización para este equipo",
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
  async confirm(
    title: string,
    message: string,
    action: string,
    details?: { label: string; value: string }[],
  ) {
    return firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          width: "460px",
          data: { title, message, action, details },
        })
        .afterClosed(),
    );
  }
  async close(afterClose?: () => void) {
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
    if (afterClose) this.ref.afterClosed().subscribe(afterClose);
    this.ref.close();
  }
  originalBoxes = this.boxes().map((b) => ({ ...b }));

  hasChanges() {
    return this.tabs.some(([section]) => this.hasSectionChanges(section));
  }

  hasSectionChanges(section: SettingsSection) {
    const v = this.form.getRawValue();
    switch (section) {
      case "general":
        try {
          return (
            v.business.trim() !== this.original.business ||
            v.opening_date !== this.original.opening_date ||
            parseMoney(v.opening, true) !== this.original.opening_cents
          );
        } catch {
          return true;
        }
      case "backups":
        return (
          v.backup_dir !== this.original.backup_dir ||
          v.retention !== this.original.retention
        );
      case "app":
        return (
          v.check_updates !== this.original.check_updates ||
          v.density !== this.store.density()
        );
      case "boxes":
        return (
          !!this.newBox.value.trim() ||
          this.boxes().some((box) => {
            const saved = this.originalBoxes.find(
              (entry) => entry.id === box.id,
            );
            return (
              !saved ||
              box.name.trim() !== saved.name ||
              box.active !== saved.active
            );
          })
        );
      default:
        return false;
    }
  }

  updateBox(id: string, patch: Partial<CashBox>) {
    this.boxes.update((bs) =>
      bs.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    );
  }

  lastActive = (box: CashBox) =>
    this.originalBoxes.some((saved) => saved.id === box.id && saved.active) &&
    !this.originalBoxes.some((saved) => saved.id !== box.id && saved.active);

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
  private invalidField(
    name: "business" | "opening_date" | "opening" | "backup_dir" | "retention",
    message: string,
  ) {
    this.tab.set(
      name === "backup_dir" || name === "retention" ? "backups" : "general",
    );
    const control = this.form.controls[name];
    control.setErrors({ message });
    control.markAsTouched();
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>(`[formControlName="${name}"]`)
          ?.focus(),
      { injector: this.injector },
    );
  }
  async save(section: SaveSection) {
    if (this.busy() || this.updater.locked() || this.store.refreshRequired())
      return;
    this.error.set("");
    this.message.set("");
    const v = this.form.getRawValue();
    const next: Settings = { ...this.original };

    switch (section) {
      case "general": {
        if (!v.business.trim())
          return this.invalidField(
            "business",
            "Escribe el nombre de tu negocio.",
          );
        if (!isBookDate(v.opening_date))
          return this.invalidField(
            "opening_date",
            "Elige una fecha entre 1900 y 9999.",
          );
        try {
          next.opening_cents = parseMoney(v.opening, true);
        } catch (error) {
          return this.invalidField("opening", errorText(error));
        }
        next.business = v.business.trim();
        next.opening_date = v.opening_date;
        if (
          next.opening_cents !== this.original.opening_cents ||
          next.opening_date !== this.original.opening_date
        ) {
          this.busy.set(true);
          try {
            if (
              !(await this.confirm(
                "¿Modificar la apertura?",
                "Se recalcularán los saldos. Se conservarán una copia previa y el historial.",
                "Guardar apertura",
              ))
            )
              return;
          } finally {
            this.busy.set(false);
          }
        }
        break;
      }
      case "backups":
        if (!v.backup_dir.trim())
          return this.invalidField(
            "backup_dir",
            "Indica dónde guardar tus copias.",
          );
        if (
          !Number.isInteger(v.retention) ||
          v.retention < 1 ||
          v.retention > 365
        ) {
          return this.invalidField(
            "retention",
            "Conserva entre 1 y 365 copias automáticas.",
          );
        }
        next.backup_dir = v.backup_dir;
        next.retention = v.retention;
        break;
      case "app":
        next.check_updates = v.check_updates;
        break;
    }

    const persistBook = JSON.stringify(next) !== JSON.stringify(this.original);
    await this.work(
      async () => {
        if (persistBook) {
          await api.mutate({ type: "save_settings", settings: next });
          this.original = next;
        }
        if (section === "general") {
          this.form.controls.business.reset(next.business);
          this.form.controls.opening_date.reset(next.opening_date);
          this.form.controls.opening.reset(inputMoney(next.opening_cents));
        } else if (section === "backups") {
          this.form.controls.backup_dir.reset(next.backup_dir);
          this.form.controls.retention.reset(next.retention);
        } else {
          if (v.density !== this.store.density()) {
            if (this.data) this.data.setDensity(v.density);
            else this.store.setDensity(v.density);
          }
          this.form.controls.density.reset(v.density);
          this.form.controls.check_updates.reset(next.check_updates);
        }
      },
      "Ajustes guardados.",
      persistBook ? "write" : "none",
    );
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
    if (!box.name || (!box.active && this.lastActive(box))) return;
    await this.work(async () => {
      const id = await api.mutate({ type: "save_box", cash_box: box });
      this.boxes.update((bs) =>
        box.id
          ? bs.map((b) => (b.id === id ? { ...box, id } : b))
          : [...bs, { ...box, id }],
      );
      if (!box.id) this.newBox.setValue("");
      this.originalBoxes = this.originalBoxes.some((b) => b.id === id)
        ? this.originalBoxes.map((b) => (b.id === id ? { ...box, id } : b))
        : [...this.originalBoxes, { ...box, id }];
    }, "Caja guardada.");
  }
  async backup(alternate = false) {
    if (this.busy() || this.updater.locked()) return;
    let destination = this.original.backup_dir;
    if (alternate) {
      this.busy.set(true);
      try {
        destination = (await chooseDirectory()) ?? "";
      } catch (error) {
        this.error.set(errorText(error));
        return;
      } finally {
        this.busy.set(false);
      }
    }
    if (!destination.trim() || this.destroyRef.destroyed) return;
    await this.work(
      async () => {
        this.recentCopy.set(await api.backup(destination));
      },
      "Copia de seguridad creada y comprobada.",
      "backup",
    );
  }

  async inspectRecentCopy() {
    const recent = this.recentCopy();
    if (!recent || this.busy() || this.updater.locked()) return;
    if (
      this.restorePath.value &&
      this.restorePath.value !== recent.path &&
      !(await this.confirm(
        "¿Comprobar la copia recién creada?",
        "Esto sustituirá la copia que tienes seleccionada para restaurar.",
        "Comprobar esta copia",
      ))
    )
      return;
    this.restorePath.setValue(recent.path);
    await this.inspect();
  }

  private clearCandidate() {
    const candidate = this.candidate();
    this.candidate.set(null);
    if (desktop && candidate) void discardBackup(candidate);
  }

  async changeProtection(change: ProtectionChange) {
    if (this.busy() || this.updater.locked()) return;
    this.busy.set(true);
    try {
      const updated = await firstValueFrom(
        this.dialogs
          .open(SecurityChangeComponent, {
            data: change,
            width: "520px",
            maxWidth: "calc(100vw - 24px)",
            maxHeight: "calc(100dvh - 24px)",
            disableClose: true,
            ariaLabelledBy: "security-change-title",
          })
          .afterClosed(),
      );
      if (updated && !this.destroyRef.destroyed) {
        this.clearCandidate();
        this.message.set(
          change === "disable"
            ? "Cifrado desactivado."
            : "Protección del libro actualizada.",
        );
      }
    } finally {
      this.busy.set(false);
    }
  }

  async pickRestore() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        filters: [
          { name: "Copia de Nexora", extensions: ["sqlite", "nexora"] },
        ],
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
  async pickRecentRestore() {
    if (this.busy() || this.updater.locked()) return;
    const { chooseRecentBackup } = await import("./recent-backups.component");
    const path = await chooseRecentBackup(this.dialogs);
    if (!path || this.destroyRef.destroyed) return;
    this.restorePath.setValue(path);
    await this.inspect();
  }
  async inspect() {
    if (this.busy() || this.updater.locked() || this.destroyRef.destroyed)
      return;
    const revision = ++this.inspectionRevision;
    const path = this.restorePath.value;
    this.clearCandidate();
    this.busy.set(true);
    this.error.set("");
    this.message.set("");
    try {
      const inspected = desktop
        ? await inspectBackup(this.dialogs, path)
        : await api.inspect(path);
      if (!inspected) return;
      if (this.destroyRef.destroyed || revision !== this.inspectionRevision) {
        if (desktop) void discardBackup(inspected);
        return;
      }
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
        c.encrypted && !this.security.state()?.protected
          ? "Se conservará una copia de recuperación. El libro restaurado quedará sin cifrar porque el cifrado está desactivado en este equipo."
          : "Se sustituirá el libro actual después de conservar una copia de recuperación.",
        "Restaurar copia",
        [
          { label: "Negocio", value: c.business },
          { label: "Fecha de la copia", value: this.date(c.created_at) },
          { label: "Movimientos", value: String(c.entries) },
        ],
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
      data: {
        id: null,
        reveal: this.data?.revealHistoryEntry
          ? (entry: Entry) => this.close(() => this.data?.revealHistoryEntry?.(entry))
          : undefined,
      },
      ariaLabelledBy: "history-title",
      autoFocus: "#history-title",
      width: "980px",
      maxWidth: "calc(100vw - 24px)",
      height: "min(760px, calc(100dvh - 24px))",
      maxHeight: "calc(100dvh - 24px)",
      disableClose: true,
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
