import { attachmentSize } from "./movement-attachment";
import { MatRadioModule } from "@angular/material/radio";
import { MatMenuModule } from "@angular/material/menu";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatExpansionModule } from "@angular/material/expansion";
import { UpdateCenterComponent } from "./update-center.component";
import { RecycleComponent } from "./recycle.component";
import { CategorySettingsComponent } from "./category-settings.component";
import { BudgetSettingsComponent } from "./budget-settings.component";
import { DateFieldComponent } from "./date-field.component";
import { dateLabel, money } from "./money";
import { MoneyInputDirective } from "./money-input.directive";
import { MatButtonModule } from "@angular/material/button";
import { BoxListComponent } from "./settings-box-list.component";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule } from "@angular/material/select";
import {
  afterNextRender,
  viewChild,
  Component,
  ChangeDetectionStrategy,
  computed,
  ElementRef,
  inject,
  Injector,
  signal,
  DestroyRef,
} from "@angular/core";
import { ReactiveFormsModule } from "@angular/forms";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogRef,
} from "@angular/material/dialog";
import { firstValueFrom, map } from "rxjs";
import { Icon, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { UpdaterService } from "./updater.service";
import { AppearanceService } from "./appearance.service";
import { LicenseComponent } from "./license.component";
import { LegacyBackupsComponent } from "./legacy-backups.component";
import { LicensingService } from "./licensing.service";
import { ConfirmComponent } from "./confirm.component";
import { api, chooseDirectory, desktop } from "./api";
import type { BackupInfo, RestorePreview, CashBox, Entry } from "./types";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { SettingsDraft, type SaveSection } from "./settings-draft";
import { isMacPlatform } from "./platform";
import { BookSecurity } from "./book-security.service";
import { SettingsOperations } from "./settings-operations";
import { SettingsProtection } from "./settings-protection";
import { SettingsSecurityComponent } from "./settings-security.component";
import { SettingsBoxes } from "./settings-boxes";
import { SettingsCopyInspection } from "./settings-copy-inspection";
import {
  backupFileName,
  backupReviewDetails,
  backupTimestamp,
} from "./backup-display";
import { normalizeSearch } from "./search-text";
import {
  backupViewFor,
  settingsHint,
  settingsDestination,
  settingsIndex,
  settingsMatches,
  type SettingsSection,
} from "./settings-index";
import { SettingsShortcuts } from "./settings-shortcuts.component";
import { SettingsLedgerPreview } from "./settings-ledger-preview.component";
import { SettingsPreferences } from "./settings-preferences";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { BreakpointObserver } from "@angular/cdk/layout";
import { deviceOptions } from "./device-preferences";
interface SettingsDialogData {
  section?: SettingsSection;
  openVoided?: () => void;
  setDensity: (value: string) => void;
  revealHistoryEntry?: (entry: Entry) => void;
  restoredBook?: () => void;
  importBookCopy?: (copy: RestorePreview) => void;
}

@Component({
  standalone: true,
  imports: [
    SettingsSecurityComponent,
    SettingsShortcuts,
    SettingsLedgerPreview,
    MatExpansionModule,
    MatButtonToggleModule,
    RecycleComponent,
    CategorySettingsComponent,
    BudgetSettingsComponent,
    DateFieldComponent,
    MoneyInputDirective,
    MatButtonModule,
    BoxListComponent,
    MatCheckboxModule,
    MatMenuModule,
    MatRadioModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    ReactiveFormsModule,
    Icon,
    ErrorMessage,
    UpdateCenterComponent,
    MatSlideToggleModule,
    LicenseComponent,
    LegacyBackupsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./settings.component.html",
  styleUrl: "./settings.component.scss",
})
export class SettingsComponent {
  readonly rehearsalMoney = money;
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  readonly restorePending = signal(false);
  store = inject(BookService);
  readonly appearance = inject(AppearanceService);
  readonly security = inject(BookSecurity);
  readonly licensing = inject(LicensingService);
  updater = inject(UpdaterService);
  ref = inject(MatDialogRef<SettingsComponent>);
  dialogs = inject(MatDialog);
  private readonly data = inject<SettingsDialogData | null>(MAT_DIALOG_DATA);
  readonly tab = signal<SettingsSection>(this.data?.section ?? "general");
  readonly showIndex = signal(!this.data?.section);
  readonly backupTab = signal<"status" | "options" | "restore">("status");
  readonly recentCopy = signal<BackupInfo | null>(null);
  protected readonly operations = new SettingsOperations();
  readonly error = this.operations.error;
  readonly message = this.operations.message;
  readonly trash = viewChild(RecycleComponent);
  readonly categoryPanel = viewChild(CategorySettingsComponent);
  readonly budgetPanel = viewChild(BudgetSettingsComponent);
  readonly visited = signal(new Set<SettingsSection>([this.tab()]));
  readonly busy = computed(
    () =>
      this.operations.busy() ||
      !!this.trash()?.busy() ||
      !!this.categoryPanel()?.busy() ||
      !!this.budgetPanel()?.busy(),
  );
  readonly bookWriteBlocked = computed(
    () =>
      this.busy() ||
      this.updater.locked() ||
      this.store.refreshRequired() ||
      this.licensing.readOnly(),
  );
  readonly copies = new SettingsCopyInspection(
    this.dialogs,
    this.ref,
    this.operations.busy,
    () => {
      this.error.set("");
      this.message.set("");
    },
    (selector) => this.focusRestoreResult(selector),
  );
  readonly protection = new SettingsProtection(this.operations, () =>
    this.copies.clearCandidate(),
  );
  protected readonly storedSize = attachmentSize;
  readonly backupDestinations = computed(() => {
    const health = this.store.book()?.backup_health;
    return health
      ? [
          {
            label: "Copia local",
            at: health.local_at,
            current: health.local_current,
            error: health.local_error,
          },
          {
            label: "Copia en la carpeta configurada",
            at: health.external_at,
            current: health.external_current,
            error: health.external_error,
          },
        ]
      : [];
  });
  readonly backupCheckBlocked = computed(
    () =>
      this.store.backupRepairing() ||
      this.busy() ||
      this.store.saving() ||
      this.updater.locked(),
  );
  readonly otherBookCopy = computed(() => {
    const active = this.store.book()?.book_id;
    const source = this.copies.candidate()?.book_id;
    return !!active && !!source && active !== source;
  });
  readonly currentBusiness = computed(
    () => this.store.book()?.settings?.business ?? "",
  );
  desktop = desktop;
  mac = isMacPlatform();
  constructor() {
    const narrow = matchMedia("(max-width: 599px)");
    const adapt = () => {
      const current = document.activeElement;
      if (current?.closest(".settings-body")) this.showIndex.set(false);
      if (current?.closest(".settings-nav")) this.showIndex.set(true);
      if (!narrow.matches && current?.closest(".back-to-settings"))
        this.host.nativeElement
          .querySelector<HTMLElement>("#settings-section-title")
          ?.focus();
    };
    narrow.addEventListener("change", adapt);
    this.destroyRef.onDestroy(() =>
      narrow.removeEventListener("change", adapt),
    );
    this.ref
      .keydownEvents()
      .pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (
          event.defaultPrevented ||
          event.isComposing ||
          this.dialogs.openDialogs.at(-1) !== this.ref
        )
          return;
        if (!this.restorePending() && !this.busy() && !this.updater.locked()) {
          if (
            (event.ctrlKey || event.metaKey) &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() === "f"
          ) {
            event.preventDefault();
            this.showIndex.set(true);
            afterNextRender(
              () => {
                const input =
                  this.host.nativeElement.querySelector<HTMLInputElement>(
                    ".settings-search input",
                  );
                input?.focus();
                input?.select();
              },
              { injector: this.injector },
            );
            return;
          }
          if (event.key === "Escape" && this.search()) {
            this.host.nativeElement
              .querySelector<HTMLInputElement>(".settings-search input")
              ?.focus();
            event.preventDefault();
            this.search.set("");
            return;
          }
        }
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
  private readonly draft = new SettingsDraft(this.store.book()!.settings!);
  readonly form = this.draft.form;
  readonly original = this.draft.original;
  private readonly values = toSignal(
    this.form.valueChanges.pipe(map(() => this.form.getRawValue())),
    { initialValue: this.form.getRawValue() },
  );
  private readonly changes = computed(() => this.draft.changes(this.values()));
  readonly boxEditor = new SettingsBoxes(
    this.store.book()!.boxes,
    () => this.busy() || this.updater.locked() || this.store.refreshRequired(),
  );
  readonly preferences = new SettingsPreferences(
    this.operations,
    this.draft,
    (value) =>
      this.data ? this.data.setDensity(value) : this.store.setDensity(value),
  );
  readonly options = deviceOptions;
  readonly compactProfiles = toSignal(
    inject(BreakpointObserver).observe("(max-width: 860px)"),
  );
  readonly themes = [
    ["system", "Sistema"],
    ["light", "Claro"],
    ["dark", "Oscuro"],
  ] as const;
  readonly accentLabels = {
    teal: "Verde Nexora",
    blue: "Azul tinta",
    violet: "Violeta",
    clay: "Terracota",
  } as const;
  readonly search = signal("");
  readonly section = computed(() => settingsIndex[this.tab()]);
  readonly resetScope = signal<"device" | "book" | "both">(
    this.licensing.readOnly() ? "device" : "both",
  );
  readonly canOpenVoided = !!this.data?.openVoided;
  showVoided() {
    return this.close(this.data?.openVoided);
  }

  jump(selector: string) {
    const target = this.host.nativeElement.querySelector<HTMLElement>(
      ".settings-body " + selector,
    );
    if (
      !target ||
      !target.getClientRects().length ||
      target.matches(":disabled")
    )
      return false;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
    return true;
  }
  showThreshold() {
    this.selectSection("categories", "#category-limit");
  }
  readonly pendingSections = () =>
    this.tabs().filter(([key]) => this.hasSectionChanges(key));

  readonly tabs = computed(() =>
    (Object.keys(settingsIndex) as SettingsSection[])

      .filter((id) => id !== "security" || desktop)
      .filter((id) => id !== "license" || this.licensing.status()?.required)
      .map((id) => [id, ...settingsIndex[id]] as const),
  );
  readonly hint = settingsHint;
  readonly results = computed(() => {
    const term = normalizeSearch(this.search());
    if (!term) return this.tabs();
    // An exact section title takes precedence over an incidental keyword.
    const rank = (title: string) =>
      normalizeSearch(title) === term
        ? 0
        : normalizeSearch(title).startsWith(term)
          ? 1
          : 2;
    return this.tabs()
      .filter(([id]) => settingsMatches(id, term))
      .sort((a, b) => rank(a[1]) - rank(b[1]));
  });

  moveInIndex(event: KeyboardEvent) {
    if (
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const host = this.host.nativeElement;
    const search = host.querySelector<HTMLInputElement>(
      ".settings-search input",
    );
    const fromSearch = event.target === search;
    if (fromSearch && (event.key === "Home" || event.key === "End")) return;
    const options = Array.from(
      host.querySelectorAll<HTMLButtonElement>(
        ".settings-nav nav button:enabled",
      ),
    );
    if (!options.length) return;
    const i = options.findIndex((button) => button === event.target);
    if (!fromSearch && i < 0) return;
    event.preventDefault();
    const last = options.length - 1;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? last
          : event.key === "ArrowUp"
            ? fromSearch
              ? last
              : i - 1
            : i + 1;
    (options[next] ?? search)?.focus();
  }
  readonly discard = (section: SaveSection) => this.draft.discard(section);
  async resetPreferences() {
    const group = this.preferences.retry();
    const book = group ? group === "book" : this.resetScope() !== "device";
    const device = group ? group === "device" : this.resetScope() !== "book";
    if (book && this.bookWriteBlocked()) return;
    if (this.busy() || this.updater.locked() || this.store.refreshRequired())
      return;
    if (
      book &&
      (this.preferences.dirty() || this.hasSectionChanges("updates"))
    ) {
      this.error.set(
        "Guarda o descarta los cambios pendientes en Avisos y Actualizaciones antes de restablecer.",
      );
      return;
    }

    const action = group
      ? "Reintentar pendientes"
      : book
        ? "Restablecer preferencias"
        : "Restablecer equipo";
    if (
      !(await this.confirm(
        "¿" + action + "?",
        "Se conservarán los datos del negocio, los movimientos, las copias y la seguridad.",
        action,
        [
          ...(!device
            ? []
            : [
                {
                  label: "Este equipo",
                  value: "Apariencia, columnas, inicio, privacidad y atajos.",
                },
              ]),
          ...(book
            ? [
                {
                  label: "Este libro",
                  value:
                    "Avisos, búsqueda de actualizaciones y opciones del último informe.",
                },
              ]
            : []),
        ],
      ))
    )
      return;
    if (this.destroyRef.destroyed || (book && this.bookWriteBlocked())) return;
    await this.preferences.resetAll(book, group, device);
  }

  sectionTitle() {
    return (
      this.tabs().find(([section]) => section === this.tab())?.[1] ?? "Ajustes"
    );
  }

  reviewPending(section: SettingsSection) {
    if (section === "backups") this.backupTab.set("options");
    this.search.set("");
    this.selectSection(section);
  }

  selectSection(section: SettingsSection, selector?: string) {
    this.visited.update((old) => new Set(old).add(section));
    const term = normalizeSearch(this.search());
    const destination = selector ?? settingsDestination(section, term);
    if (section === "backups" && (term || selector))
      this.backupTab.set(backupViewFor(destination));
    this.search.set("");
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
        this.host.nativeElement
          .querySelector<HTMLElement>(".settings-nav nav .active")
          ?.scrollIntoView({ block: "nearest" });

        if (destination && this.jump(destination)) return;
        if (panel && term) {
          const field = Array.from(
            panel.querySelectorAll<HTMLElement>(
              "mat-form-field, mat-checkbox, mat-slide-toggle",
            ),
          )
            .filter((el) => el.getClientRects().length)
            .find((el) => normalizeSearch(el.textContent ?? "").includes(term))
            ?.querySelector<HTMLElement>("input, mat-select, button");
          if (field && !field.matches(":disabled")) {
            field.focus();
            field.scrollIntoView({ block: "center" });
            return;
          }
        }
        panel
          ?.querySelector<HTMLElement>("#settings-section-title")
          ?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  backToIndex() {
    this.showIndex.set(true);
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>(".settings-nav nav .active")
          ?.focus(),
      { injector: this.injector },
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
        this.pendingSections().map(([, label]) => ({
          label,
          value: "Sin guardar",
        })),
      ))
    )
      return;
    if (afterClose) this.ref.afterClosed().subscribe(afterClose);
    this.ref.close();
  }

  hasChanges() {
    return this.tabs().some(([section]) => this.hasSectionChanges(section));
  }

  hasSectionChanges(section: SettingsSection) {
    switch (section) {
      case "general":
      case "backups":
        return this.changes()[section];
      case "updates":
        return this.changes().app;
      case "boxes":
        return this.boxEditor.hasChanges();
      case "security":
        return this.protection.hasChanges();
      case "trash":
        return !!this.trash()?.hasChanges();
      case "categories":
        return !!this.categoryPanel()?.hasChanges();
      case "budgets":
        return !!this.budgetPanel()?.hasChanges();
      case "alerts":
        return this.preferences.dirty();
      default:
        return false;
    }
  }

  async refreshBook() {
    const refreshed = await this.operations.run(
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
          .querySelector<HTMLElement>(
            `[formControlName="${name}"]${name === "opening_date" ? " input" : ""}`,
          )
          ?.focus(),
      { injector: this.injector },
    );
  }
  async save(section: SaveSection) {
    if (this.bookWriteBlocked()) return;
    this.error.set("");
    this.message.set("");
    const submission = this.draft.prepare(section);
    if ("field" in submission)
      return this.invalidField(submission.field, submission.message);
    if (submission.openingChanged) {
      this.operations.busy.set(true);
      try {
        if (
          !(await this.confirm(
            "¿Modificar la apertura?",
            "Se recalcularán los saldos. Se conservarán una copia previa y el historial.",
            "Guardar apertura",
            [
              {
                label: "Fecha de apertura",
                value:
                  dateLabel(this.original().opening_date) +
                  " → " +
                  dateLabel(submission.settings.opening_date),
              },
              {
                label: "Efectivo inicial",
                value:
                  money(this.original().opening_cents) +
                  " → " +
                  money(submission.settings.opening_cents),
              },
              {
                label: "Variación del efectivo inicial",
                value: money(
                  BigInt(submission.settings.opening_cents) -
                    BigInt(this.original().opening_cents),
                ),
              },
            ],
          ))
        )
          return;
      } finally {
        this.operations.busy.set(false);
      }
    }
    const { persistBook, settings } = submission;
    const saved = await this.operations.run(
      async () => {
        if (persistBook) await api.mutate({ type: "save_settings", settings });
        if (this.destroyRef.destroyed) return;
        this.draft.accept(submission);
      },
      "Ajustes guardados.",
      persistBook ? "write" : "none",
    );
    if (saved && this.changes()[section])
      this.message.set(
        "Se guardaron los ajustes enviados. Quedan cambios sin guardar.",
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
    if (this.bookWriteBlocked() || !this.boxEditor.canSaveBox(input)) return;
    const box = { ...input, name: input.name.trim() };
    if (this.boxEditor.matchesSaved(box)) {
      this.boxEditor.updateBox(box.id, box);
      this.error.set("");
      this.message.set("Caja guardada.");
      return;
    }
    await this.operations.run(async () => {
      const id = await api.mutate({ type: "save_box", cash_box: box });
      this.boxEditor.accept(box, id);
    }, "Caja guardada.");
  }
  async backup(alternate = false) {
    if (this.busy() || this.updater.locked()) return;
    let destination = this.original().backup_dir;
    if (alternate) {
      this.operations.busy.set(true);
      try {
        destination = (await chooseDirectory()) ?? "";
      } catch (error) {
        this.error.set(errorText(error));
        return;
      } finally {
        this.operations.busy.set(false);
      }
    }
    if (!destination.trim() || this.destroyRef.destroyed) return;
    await this.operations.run(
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
      this.copies.path.value &&
      this.copies.path.value !== recent.path &&
      !(await this.confirm(
        "¿Comprobar la copia recién creada?",
        "Esto sustituirá la copia que tienes seleccionada para restaurar.",
        "Comprobar esta copia",
      ))
    )
      return;
    this.backupTab.set("restore");
    this.copies.path.setValue(recent.path);
    await this.copies.inspect();
  }

  private focusRestoreResult(selector: string) {
    afterNextRender(
      () => {
        if (this.dialogs.openDialogs.at(-1) === this.ref)
          this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
      },
      { injector: this.injector },
    );
  }
  async restore() {
    const c = this.copies.candidate();
    if (
      !c ||
      this.otherBookCopy() ||
      this.bookWriteBlocked() ||
      c.path !== this.copies.path.value ||
      !(await this.confirm(
        "¿Restaurar esta copia?",
        "Se sustituirá el libro actual después de conservar una copia de recuperación." +
          (c.encrypted && !this.security.state()?.protected
            ? " El libro restaurado quedará sin cifrar porque el cifrado está desactivado en este equipo."
            : "") +
          (this.hasChanges()
            ? " Se descartarán los ajustes que aún no hayas guardado."
            : ""),
        "Restaurar copia",
        backupReviewDetails(c),
      ))
    )
      return;
    if (
      this.destroyRef.destroyed ||
      this.licensing.readOnly() ||
      this.copies.candidate()?.token !== c.token ||
      c.path !== this.copies.path.value
    )
      return;
    let applied = false;
    const restored = await this.operations.run(async () => {
      this.copies.candidate.set(null);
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
      this.copies.showProblem(
        "No se ha podido restaurar " + backupFileName(c.path),
        this.error(),
        true,
      );
      this.error.set("");
    }
  }
  async importBookCopy() {
    const copy = this.copies.candidate();
    if (!copy || !this.data?.importBookCopy || this.bookWriteBlocked()) return;
    if (
      this.hasChanges() &&
      !(await this.confirm(
        "¿Descartar los cambios?",
        "Hay ajustes que todavía no has guardado.",
        "Descartar",
      ))
    )
      return;
    if (
      this.destroyRef.destroyed ||
      this.bookWriteBlocked() ||
      this.copies.candidate()?.token !== copy.token
    )
      return;
    const open = this.data.importBookCopy;
    this.copies.candidate.set(null);
    this.ref.afterClosed().subscribe(() => open(copy));
    this.ref.close();
  }
  async history() {
    const { HistoryComponent } = await import("./history.component");
    if (this.destroyRef.destroyed) return;
    this.dialogs.open(HistoryComponent, {
      data: {
        id: null,
        reveal: this.data?.revealHistoryEntry
          ? (entry: Entry) =>
              this.close(() => this.data?.revealHistoryEntry?.(entry))
          : undefined,
      },
      ariaLabelledBy: "history-title",
      autoFocus: "#history-title",
      width: "1240px",
      maxWidth: "calc(100vw - 24px)",
      height: "min(760px, calc(100dvh - 24px))",
      maxHeight: "calc(100dvh - 24px)",
      disableClose: true,
    });
  }
  readonly date = backupTimestamp;
  readonly fileName = backupFileName;
}
