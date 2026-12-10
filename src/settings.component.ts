import { DateFieldComponent } from "./date-field.component";
import { MoneyInputDirective } from "./money-input.directive";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule } from "@angular/material/select";
import { MatTooltipModule } from "@angular/material/tooltip";
import {
  afterNextRender,
  Component,
  ChangeDetectionStrategy,
  computed,
  ElementRef,
  inject,
  Injector,
  signal,
  DestroyRef,
} from "@angular/core";
import { ReactiveFormsModule, FormControl, FormGroup } from "@angular/forms";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogRef,
} from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { Icon, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { UpdaterService } from "./updater.service";
import { AppearanceService } from "./appearance.service";
import { LicenseComponent } from "./license.component";
import { LegacyBackupsComponent } from "./legacy-backups.component";
import { LicensingService } from "./licensing.service";
import { ConfirmComponent } from "./confirm.component";
import { api, chooseDirectory, currentBookSession, desktop } from "./api";
import {
  inputMoney,
  parseMoney,
  isBookDate,
} from "./money";
import type { BackupInfo, RestorePreview, CashBox, Entry, Settings } from "./types";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { isMacPlatform } from "./platform";
import {
  BookSecurity,
  defaultAutoLock,
  ProtectionChange,
} from "./book-security.service";
import { SecurityChangeComponent } from "./security-change.component";
import { discardBackup, inspectBackup } from "./security-backup.component";
import { backupFileName, backupReviewDetails, backupTimestamp } from "./backup-display";
type SettingsSection = "general" | "boxes" | "backups" | "app" | "security" | "license";
type SaveSection = "general" | "backups" | "app";
interface SettingsDialogData {
  section?: SettingsSection;
  setDensity: (value: string) => void;
  revealHistoryEntry?: (entry: Entry) => void;
  restoredBook?: () => void;
  importBookCopy?: (copy: RestorePreview) => void;
}

function acceptSavedValue<T>(control: FormControl<T>, submitted: T, saved: T) {
  if (control.value === submitted) control.reset(saved);
}

@Component({
  standalone: true,
  imports: [
    DateFieldComponent,
    MoneyInputDirective,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatTooltipModule,
    MatSelectModule,
    ReactiveFormsModule,
    Icon,
    ErrorMessage,
    MatSlideToggleModule,
    LicenseComponent,
    LegacyBackupsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./settings.component.html",
  styleUrl: "./settings.component.scss",
})
export class SettingsComponent {
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private inspectionRevision = 0;
  readonly restorePending = signal(false);
  store = inject(BookService);
  readonly appearance = inject(AppearanceService);
  readonly security = inject(BookSecurity);
  readonly licensing = inject(LicensingService);
  readonly autoLockForm = new FormGroup({
    enabled: new FormControl(this.savedAutoLock().enabled, { nonNullable: true }),
    minutes: new FormControl<number | null>(
      this.savedAutoLock().minutes,
      ({ value }) => Number.isInteger(value) && value >= 1 && value <= 120
        ? null
        : { minutes: true },
    ),
  });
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
  readonly bookWriteBlocked = computed(() =>
    this.busy() || this.updater.locked() || this.store.refreshRequired() || this.licensing.readOnly(),
  );
  readonly checkingBackup = signal("");
  readonly backupError = signal<{ heading: string; message: string; canRetry: boolean } | null>(null);
  readonly backupDestinations = computed(() => {
    const health = this.store.book()?.backup_health;
    return health ? [
      { label: "Copia local", at: health.local_at, current: health.local_current, error: health.local_error },
      { label: "Copia en la carpeta configurada", at: health.external_at, current: health.external_current, error: health.external_error },
    ] : [];
  });
  readonly backupCheckBlocked = computed(() =>
    this.store.backupRepairing() || this.busy() || this.store.saving() || this.updater.locked(),
  );
  candidate = signal<RestorePreview | null>(null);
  readonly otherBookCopy = computed(() => {
    const active = this.store.book()?.book_id;
    const source = this.candidate()?.book_id;
    return !!active && !!source && active !== source;
  });
  readonly currentBusiness = computed(() => this.store.book()?.settings?.business ?? "");
  restorePath = new FormControl("", { nonNullable: true });
  desktop = desktop;
  mac = isMacPlatform();
  constructor() {
    this.destroyRef.onDestroy(() => this.clearCandidate());
    this.restorePath.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      ++this.inspectionRevision;
      this.clearCandidate();
      this.backupError.set(null);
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
  readonly tabs = computed(() => [
    ["general", "Negocio y apertura", "book"],
    ["boxes", "Cajas", "folder"],
    ["backups", "Copias de seguridad", "shield"],
    ...(desktop ? [["security", "Seguridad", "lock"] as const] : []),
    ...(this.licensing.status()?.required ? [["license", "Licencia", "check"] as const] : []),
    ["app", "Aplicación", "settings"],
  ] as const);

  sectionTitle() {
    return (
      this.tabs().find(([section]) => section === this.tab())?.[1] ?? "Ajustes"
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
    if (this.dialogs.openDialogs.at(-1) !== this.ref) return false;
    return firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          width: "460px",
          maxWidth: "calc(100vw - 24px)",
          maxHeight: "calc(100dvh - 24px)",
          data: { title, message, action, details },
        })
        .afterClosed(),
    );
  }
  async close(afterClose?: () => void) {
    if (this.busy() || this.updater.locked()) return;
    if (this.restorePending()) {
      this.ref.close("restored");
      return;
    }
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
    return this.tabs().some(([section]) => this.hasSectionChanges(section));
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
            const saved = this.savedBox(box.id);
            return (
              !saved ||
              box.name.trim() !== saved.name ||
              box.active !== saved.active
            );
          })
        );
      case "security": {
        const saved = this.savedAutoLock();
        const draft = this.autoLockForm.getRawValue();
        return (
          this.security.state()?.protected === true &&
          (draft.enabled !== saved.enabled || draft.minutes !== saved.minutes)
        );
      }
    }
  }

  private savedAutoLock() {
    return this.security.state()?.autoLock ?? defaultAutoLock;
  }

  async saveAutoLock() {
    if (
      this.busy() ||
      this.updater.locked() ||
      this.security.state()?.phase !== "unlocked"
    )
      return;
    const { enabled, minutes } = this.autoLockForm.getRawValue();
    const control = this.autoLockForm.controls.minutes;
    if (enabled && (minutes === null || control.invalid)) {
      control.markAsTouched();
      this.host.nativeElement
        .querySelector<HTMLInputElement>("#auto-lock-minutes")
        ?.focus();
      return;
    }
    const preference = {
      enabled,
      minutes: control.valid && minutes !== null ? minutes : this.savedAutoLock().minutes,
    };
    const saved = await this.work(
      () => this.security.run("security_set_auto_lock", { preference }),
      "Bloqueo automático guardado.",
      "none",
    );
    if (saved && !this.destroyRef.destroyed) this.autoLockForm.reset(preference);
  }

  updateBox(id: string, patch: Partial<CashBox>) {
    this.boxes.update((bs) =>
      bs.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    );
  }

  savedBox(id: string) {
    return this.originalBoxes.find((box) => box.id === id);
  }

  canSaveBox(box: CashBox) {
    const saved = this.savedBox(box.id);
    return !this.busy() &&
      !this.updater.locked() &&
      !this.store.refreshRequired() &&
      !!box.name.trim() &&
      (box.active || !this.lastActive(box)) &&
      (!saved || box.name !== saved.name || box.active !== saved.active);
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
    const session = currentBookSession();
    const isCurrent = () => !this.destroyRef.destroyed && session === currentBookSession();
    try {
      await fn();
      if (!isCurrent()) return false;
      if (refresh !== "none") {
        const result = await this.store.refresh();
        if (!isCurrent()) return false;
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
      if (isCurrent()) this.error.set(errorText(e));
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
    if (refreshed && this.restorePending() && !this.destroyRef.destroyed)
      this.ref.close("restored");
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
          .querySelector<HTMLElement>(`[formControlName="${name}"]${name === "opening_date" ? " input" : ""}`)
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
    if (!this.canSaveBox(input)) return;
    const box = { ...input, name: input.name.trim() };
    const saved = this.savedBox(box.id);
    if (saved && saved.name === box.name && saved.active === box.active) {
      this.updateBox(box.id, box);
      this.error.set("");
      this.message.set("Caja guardada.");
      return;
    }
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

  checkBackups() {
    if (!this.backupCheckBlocked()) void this.store.retryBackup();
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

  async changeProtection(change: ProtectionChange, event: Event) {
    if (this.busy() || this.updater.locked()) return;
    const trigger = event.currentTarget as HTMLButtonElement;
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
            delayFocusTrap: false,
            restoreFocus: false,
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
      if (!this.destroyRef.destroyed) {
        afterNextRender(() => {
          if (this.dialogs.openDialogs.at(-1) !== this.ref) return;
          if (trigger.isConnected && !trigger.disabled) trigger.focus();
          else this.host.nativeElement.querySelector<HTMLElement>("#encryption-status")?.focus();
        }, { injector: this.injector });
      }
    }
  }

  async pickRestore() {
    if (this.busy() || this.updater.locked()) return;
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
      if (!this.destroyRef.destroyed) this.showInspectionError(e);
    }
  }
  async pickRecentRestore() {
    if (this.busy() || this.updater.locked()) return;
    try {
      const { chooseRecentBackup } = await import("./recent-backups.component");
      if (this.destroyRef.destroyed || this.dialogs.openDialogs.at(-1) !== this.ref) return;
      const path = await chooseRecentBackup(this.dialogs);
      if (!path || this.destroyRef.destroyed) return;
      this.restorePath.setValue(path);
      await this.inspect();
    } catch (error) {
      if (!this.destroyRef.destroyed) this.showInspectionError(error);
    }
  }
  async inspect() {
    if (this.busy() || this.updater.locked() || this.destroyRef.destroyed)
      return;
    const revision = ++this.inspectionRevision;
    const path = this.restorePath.value;
    if (!path.trim()) return;
    this.clearCandidate();
    this.checkingBackup.set(backupFileName(path));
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
      this.backupError.set(null);
      this.candidate.set(inspected);
      this.focusRestoreResult("#backup-review-title");
    } catch (error) {
      if (!this.destroyRef.destroyed && revision === this.inspectionRevision)
        this.showInspectionError(error, path);
    } finally {
      this.checkingBackup.set("");
      this.busy.set(false);
    }
  }
  private showInspectionError(error: unknown, path?: string) {
    this.showBackupError(
      path ? "No se ha podido comprobar " + backupFileName(path) : "No se ha podido seleccionar la copia",
      errorText(error),
      !!path,
    );
  }
  private showBackupError(heading: string, message: string, canRetry: boolean) {
    this.backupError.set({ heading, message, canRetry });
    this.focusRestoreResult(canRetry ? "#backup-retry" : "#backup-operation-error");
  }
  private focusRestoreResult(selector: string) {
    afterNextRender(() => {
      if (this.dialogs.openDialogs.at(-1) === this.ref)
        this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
    }, { injector: this.injector });
  }
  async restore() {
    const c = this.candidate();
    if (
      !c || this.otherBookCopy() || this.bookWriteBlocked() ||
      c.path !== this.restorePath.value ||
      !(await this.confirm(
        "¿Restaurar esta copia?",
        "Se sustituirá el libro actual después de conservar una copia de recuperación." +
          (c.encrypted && !this.security.state()?.protected
            ? " El libro restaurado quedará sin cifrar porque el cifrado está desactivado en este equipo."
            : "") +
          (this.hasChanges() ? " Se descartarán los ajustes que aún no hayas guardado." : ""),
        "Restaurar copia",
        backupReviewDetails(c),
      ))
    )
      return;
    if (
      this.destroyRef.destroyed ||
      this.licensing.readOnly() ||
      this.candidate()?.token !== c.token ||
      c.path !== this.restorePath.value
    )
      return;
    let applied = false;
    const restored = await this.work(async () => {
      this.candidate.set(null);
      await api.restore(c.token);
      applied = true;
      this.store.selected.set(new Set());
      this.data?.restoredBook?.();
    }, "Copia restaurada.");
    if (this.destroyRef.destroyed) return;
    if (restored) this.ref.close("restored");
    else if (applied) {
      this.restorePending.set(true);
      this.focusRestoreResult("#settings-refresh-book");
    } else if (this.error()) {
      this.showBackupError(
        "No se ha podido restaurar " + backupFileName(c.path),
        this.error(),
        true,
      );
      this.error.set("");
    }
  }
  async importBookCopy() {
    const copy = this.candidate();
    if (!copy || !this.data?.importBookCopy || this.bookWriteBlocked()) return;
    if (this.hasChanges() && !(await this.confirm(
      "¿Descartar los cambios?",
      "Hay ajustes que todavía no has guardado.",
      "Descartar",
    ))) return;
    if (this.destroyRef.destroyed || this.bookWriteBlocked() || this.candidate()?.token !== copy.token) return;
    const open = this.data.importBookCopy;
    this.candidate.set(null);
    this.ref.afterClosed().subscribe(() => open(copy));
    this.ref.close();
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
  readonly date = backupTimestamp;
  readonly fileName = backupFileName;
  progress = () =>
    this.updater.status().total
      ? Math.round(
          (100 * this.updater.status().received) / this.updater.status().total,
        )
      : 0;
}
