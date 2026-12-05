import { FinancialSummaryComponent } from "./financial-summary.component";
import {
  ChangeDetectionStrategy,
  DestroyRef,
  afterNextRender,
  Component,
  computed,
  effect,
  inject,
  Injector,
  signal,
  HostListener,
  NgZone,
  viewChild,
} from "@angular/core";
import { LedgerComponent } from "./ledger.component";
import { QueryControlsComponent } from "./query-controls.component";
import { MatChipsModule } from "@angular/material/chips";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { firstValueFrom } from "rxjs";
import { UI, Icon, ErrorMessage } from "./ui";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { UpdaterService } from "./updater.service";
import { SetupComponent } from "./setup.component";
import { EntryComponent, EntryData } from "./entry.component";
import { ConfirmComponent } from "./confirm.component";
import { kindLabels } from "./domain";
import { dateLabel, money, today } from "./money";
import type { BackupHealth, Entry, EntryView, Kind } from "./types";
import { isTemplateKind } from "./movement-templates";
import { call, currentBookSession, desktop, previewOnly } from "./api";
import { BookSecurity } from "./book-security.service";
import { SecurityLockComponent } from "./security-lock.component";
import { listen } from "@tauri-apps/api/event";
import { errorCode } from "./ipc-error";
import { movementShortcut } from "./platform";
import { backupReviewDetails } from "./backup-display";

@Component({
  selector: "nx-app",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ...UI,
    Icon,
    ErrorMessage,
    SetupComponent,
    SecurityLockComponent,
    MatChipsModule,
    FinancialSummaryComponent,
    QueryControlsComponent,
    LedgerComponent,
  ],
  templateUrl: "./app.component.html",
  styleUrl: "./app.component.scss",
})
export class AppComponent {
  private readonly injector = inject(Injector);
  store = inject(BookService);
  readonly security = inject(BookSecurity);
  private readonly destroy = inject(DestroyRef);
  private showedProtectionNotice = false;
  private displayedSession: string | null = null;
  readonly protectedScreen = computed(() => {
    const state = this.security.state();
    return Boolean(state && ((state.protected && !state.session) || state.phase === "locking"));
  });
  updater = inject(UpdaterService);
  dialogs = inject(MatDialog);
  snack = inject(MatSnackBar);
  zone = inject(NgZone);
  newSet = new Set<string>();
  today = today;
  operationError = signal("");
  retryingBookError = signal("");
  retryOperation: (() => Promise<void>) | null = null;
  money = money;
  previewOnly = previewOnly;
  summary = signal(false);
  collapsed = signal(new Set<string>());
  activeDate = signal("");
  ledger = viewChild(LedgerComponent);
  private readonly queryControls = viewChild(QueryControlsComponent);
  recordingDate = computed(() => {
    const date = this.activeDate();
    const now = today();
    return !date || date === now
      ? "Hoy"
      : dateLabel(date, {
          day: "numeric",
          month: "long",
          year: date.slice(0, 4) === now.slice(0, 4) ? undefined : "numeric",
        });
  });
  undo = signal<EntryView | null>(null);
  days = this.store.days;
  chips = computed(() => {
    const q = this.store.query();
    return [
      ...(q.text ? [{ key: "text", label: "Búsqueda: " + q.text }] : []),
      ...(q.kind
        ? [{ key: "kind", label: kindLabels[q.kind as Kind] ?? q.kind }]
        : []),
      ...(q.category ? [{ key: "category", label: q.category }] : []),
      ...(q.min_cents
        ? [{ key: "min_cents", label: "Desde " + money(q.min_cents) }]
        : []),
      ...(q.max_cents
        ? [{ key: "max_cents", label: "Hasta " + money(q.max_cents) }]
        : []),
      ...q.boxes.map((id) => ({
        key: "box:" + id,
        label: this.store.book()?.boxes.find((b) => b.id === id)?.name ?? id,
      })),
      ...(q.include_voided
        ? [{ key: "include_voided", label: "Incluye anulados" }]
        : []),
    ];
  });
  constructor() {
    if (desktop) {
      void this.security.connect();
      effect(() => {
        const state = this.security.state();
        if (!state) return;
        if (this.protectedScreen()) {
          if (this.displayedSession) {
            this.displayedSession = null;
            for (const dialog of this.dialogs.openDialogs) {
              dialog.addPanelClass("nx-session-closing");
            }
            this.dialogs.closeAll();
            this.snack.dismiss();
            this.store.clearSession();
            this.undo.set(null);
            this.newSet.clear();
            this.collapsed.set(new Set());
            this.activeDate.set("");
            this.summary.set(false);
            this.operationError.set("");
            this.retryOperation = null;
          }
          return;
        }
        if (state.session && !["locking", "working", "unlocking"].includes(state.phase)
          && this.displayedSession !== state.session) {
          const focus = !this.store.book();
          this.displayedSession = state.session;
          if (state.notice && !this.showedProtectionNotice) {
            this.showedProtectionNotice = true;
            this.snack.open(state.notice, "Cerrar");
          }
          if (focus) void this.retryStartup();
          else void this.store.load();
        }
      });
    } else {
      void this.store.load();
    }
    effect(() => {
      this.updater.configure(
        this.store.book()?.settings?.check_updates ?? false,
      );
    });
    if (desktop) {
      this.nativeEvent("nexora:settings", () => void this.settings());
      this.nativeEvent("nexora:about", () => void this.about());
      void listen<[string, BackupHealth]>("nexora:backup-status", ({ payload }) => {
        if (payload[0] === currentBookSession())
          this.zone.run(() => this.store.applyBackupHealth(payload[1]));
      }).then((stop) => {
        if (this.destroy.destroyed) stop();
        else this.destroy.onDestroy(stop);
      }).catch(() => {});
      void listen<string>("nexora:security-error", ({ payload }) => {
        this.zone.run(() => this.snack.open(payload, "Cerrar"));
      }).then((stop) => {
        if (this.destroy.destroyed) stop();
        else this.destroy.onDestroy(stop);
      }).catch(() => {});
    }
  }
  private nativeEvent(event: string, action: () => void) {
    void listen(event, () => this.zone.run(action)).then((stop) => {
      if (this.destroy.destroyed) stop();
      else this.destroy.onDestroy(stop);
    }).catch(() => {});
  }

  @HostListener("window:focus") syncSecurity() {
    void this.security.sync();
  }

  async lockBook() {
    try {
      await this.security.run("security_lock");
    } catch (error) {
      this.snack.open(errorText(error), "Cerrar");
    }
  }

  @HostListener("window:keydown", ["$event"]) shortcut(event: KeyboardEvent) {
    if (this.dialogs.openDialogs.length || !this.store.book()?.settings) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      document.querySelector<HTMLInputElement>(".search-form input")?.focus();
    }
    const movement = movementShortcut(event);
    if (movement) {
      event.preventDefault();
      this.openEntry(movement);
    }
  }
  toggleDay(date: string) {
    if (this.summary()) {
      this.summary.set(false);
      this.collapsed.update(
        (days) => new Set([...days].filter((day) => day !== date)),
      );
      return;
    }
    this.collapsed.update((s) => {
      const n = new Set(s);
      n.has(date) ? n.delete(date) : n.add(date);
      return n;
    });
  }
  collapseAll() {
    this.collapsed.set(new Set(this.days().map((d) => d.date)));
  }
  clearFilters() {
    if (document.activeElement?.closest(".active-filters"))
      this.queryControls()?.focusFilters();
    void this.store.clearFilters();
  }
  choosePeriod() {
    this.queryControls()?.openPeriodSelector();
  }
  clearSelection() {
    document.getElementById("ledger-toolbar")?.focus({ preventScroll: true });
    this.store.selected.set(this.newSet);
  }
  setDensity(value: string) {
    const anchor = this.ledger()?.captureAnchor();
    this.store.setDensity(value);
    if (anchor)
      requestAnimationFrame(() => this.ledger()?.restoreAnchor(anchor));
  }
  jumpToLast() {
    const last = this.ledger()?.lastEntry();
    if (last) this.revealMovement(last.date, last.id);
  }
  private revealMovement(date: string, id?: string) {
    this.summary.set(false);
    this.collapsed.update(
      (days) => new Set([...days].filter((day) => day !== date)),
    );
    requestAnimationFrame(() => {
      const ledger = this.ledger();
      const target = id ?? ledger?.entries(date).at(-1)?.id;
      if (target) ledger?.focusMovement(target, { jump: true });
    });
  }
  private async revealFromHistory(entry: Pick<Entry, "id" | "date" | "voided">) {
    const alreadyVisible = this.store.book()?.entries.some(({ id }) => id === entry.id);
    if (!alreadyVisible) {
      const applied = await this.store.navigate({
        from: entry.date,
        to: entry.date,
        text: "",
        boxes: [],
        kind: "",
        category: "",
        min_cents: "",
        max_cents: "",
        include_voided: entry.voided,
      });
      if (!applied) return;
    }
    this.revealMovement(entry.date, entry.id);
  }
  removeChip(key: string) {
    if (this.chips().length === 1 && document.activeElement?.closest(".active-filters"))
      this.queryControls()?.focusFilters();
    void this.store.navigate(
      key.startsWith("box:")
        ? {
            boxes: this.store.requestedQuery().boxes.filter((id) => id !== key.slice(4)),
          }
        : { [key]: key === "include_voided" ? false : "" },
    );
  }
  openEntry(
    kind: Kind,
    initial?: EntryView,
    position?: { beforeId?: string; afterId?: string; date?: string },
    flow?: Pick<EntryData, "duplicate" | "allocationOnly" | "template">,
  ) {
    if (
      this.protectedScreen() ||
      initial?.voided ||
      flow?.duplicate?.voided ||
      this.updater.locked() ||
      this.store.saving() ||
      this.store.backupBlocked() ||
      this.store.refreshRequired()
    )
      return;
    const anchor = this.ledger()?.captureAnchor();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const data: EntryData = {
      ...flow,
      kind,
      initial,
      date: initial?.date ?? position?.date ?? (this.activeDate() || today()),
      beforeId: position?.beforeId,
      afterId: position?.afterId,
      restoreReading: () => {
        if (anchor)
          requestAnimationFrame(() => this.ledger()?.restoreAnchor(anchor));
      },
      reveal: (date, id) => this.revealMovement(date, id),
    };
    const ref = this.dialogs.open<EntryComponent, EntryData, "next">(EntryComponent, {
      data,
      disableClose: true,
      ariaLabelledBy: "entry-title",
      width: innerWidth >= 1100 ? "480px" : "560px",
      maxWidth: "calc(100vw - 32px)",
      maxHeight: "100dvh",
      height: innerWidth >= 1100 ? "100dvh" : undefined,
      panelClass: "entry-overlay",
      position: innerWidth >= 1100 ? { right: "0", top: "0" } : undefined,
      autoFocus: false,
      delayFocusTrap: false,
      enterAnimationDuration: reduced ? 0 : 180,
      exitAnimationDuration: reduced ? 0 : 160,
    });
    if (flow?.allocationOnly) return ref;
    ref.afterClosed().subscribe(() => {
      requestAnimationFrame(() => {
        const ledger = this.ledger();
        const source = initial ?? flow?.duplicate;
        if (ledger && anchor) ledger.restoreAnchor(anchor, source?.id);
        else if (source) document.getElementById("ledger-toolbar")?.focus();
      });
    });
    return ref;
  }
  duplicateEntry(entry: EntryView) {
    this.openEntry(entry.kind, undefined, undefined, { duplicate: entry });
  }
  async movementTemplates(source?: EntryView) {
    if (previewOnly || source?.voided || (source && !isTemplateKind(source.kind))) return;
    const session = currentBookSession();
    try {
      const { MovementTemplatesComponent, movementTemplatesDialog } =
        await import("./movement-templates.component");
      if (this.protectedScreen() || session !== currentBookSession() || this.dialogs.openDialogs.length) return;
      const ref = this.dialogs.open(MovementTemplatesComponent, {
        ...movementTemplatesDialog,
        data: { source },
      });
      ref.afterClosed().subscribe((template) => {
        if (template && session === currentBookSession() && !this.protectedScreen())
          this.openEntry(template.kind, undefined, { date: today() }, { template });
      });
    } catch (error) {
      if (!this.protectedScreen() && session === currentBookSession())
        this.snack.open(errorText(error), "Cerrar", { duration: 6000 });
    }
  }
  async reviewPending() {
    const session = currentBookSession();
    const { PendingAllocationsComponent } = await import("./pending-allocations.component");
    if (this.protectedScreen() || session !== currentBookSession() || this.dialogs.openDialogs.length) return;
    const ref = this.dialogs.open(PendingAllocationsComponent, {
      ariaLabelledBy: "pending-title",
      autoFocus: "first-heading",
      delayFocusTrap: false,
      width: "620px",
      maxWidth: "calc(100vw - 24px)",
      data: { open: (entry: EntryView) => this.openEntry(entry.kind, entry, undefined, { allocationOnly: true }) },
    });
    ref.afterClosed().subscribe(() => {
      if (!this.protectedScreen() && document.activeElement === document.body)
        document.getElementById("ledger-toolbar")?.focus();
    });
  }
  async cashCount(history = false) {
    const session = currentBookSession();
    const { CashCountComponent } = await import("./cash-count.component");
    if (this.protectedScreen() || session !== currentBookSession() || this.dialogs.openDialogs.length) return;
    const ref = this.dialogs.open(CashCountComponent, {
      ariaLabelledBy: "cash-count-title",
      autoFocus: "first-heading",
      delayFocusTrap: false,
      width: "640px",
      maxWidth: "calc(100vw - 24px)",
      maxHeight: "calc(100dvh - 24px)",
      data: { history },
    });
    ref.afterClosed().subscribe((result: { id: string; date: string; voided: boolean } | undefined) => {
      if (result && session === currentBookSession() && !this.protectedScreen())
        void this.revealFromHistory(result);
    });
  }
  async persistMove(
    e: EntryView,
    before_id: string | null,
    after_id: string | null,
    autoRetried = false,
  ) {
    const useHandle = document.activeElement?.classList.contains("drag-handle");
    const restoreFocus = () =>
      requestAnimationFrame(() =>
        this.ledger()?.focusMovement(e.id, { handle: useHandle }),
      );
    this.operationError.set("");
    this.retryOperation = null;
    try {
      await this.store.mutate({
        type: "move_entry",
        id: e.id,
        version: e.version,
        before_id,
        after_id,
      });
      this.store.highlight(e.id);
      restoreFocus();
      this.snack.open("Orden guardado.", "", { duration: 4000 });
    } catch (err) {
      if (err instanceof SavedRefreshError) return;
      const text = errorText(err);
      if (!autoRetried && errorCode(err) === "CONFLICT") {
        await this.store.load();
        const fresh = this.store.book()?.entries.find((x) => x.id === e.id);
        if (fresh && fresh.version !== e.version) {
          await this.persistMove(fresh, before_id, after_id, true);
          return;
        }
      }
      this.operationError.set(text);
      restoreFocus();
      this.retryOperation = async () => {
        if (!(await this.store.load())) return;
        const fresh = this.store.book()?.entries.find((x) => x.id === e.id);
        if (fresh) await this.persistMove(fresh, before_id, after_id, true);
      };
    }
  }
  async voidEntry(e: EntryView) {
    if (!e.voided) {
      const yes = await firstValueFrom(
        this.dialogs
          .open(ConfirmComponent, {
            width: "440px",
            data: {
              title: "¿Anular este movimiento?",
              message: `${e.concept} · ${money(e.cents)}. Se conservará en el historial.`,
              action: "Anular movimiento",
            },
          })
          .afterClosed(),
      );
      if (!yes) return;
    }
    try {
      const updated = await this.store.mutate({
        type: "void_entry",
        id: e.id,
        version: e.version,
        voided: !e.voided,
      });
      if (!e.voided) {
        const fresh = updated.entries.find((x) => x.id === e.id);
        this.undo.set(fresh ?? { ...e, version: e.version + 1, voided: true });
        const ref = this.snack.open("Movimiento anulado.", "Deshacer", {
          duration: 10000,
        });
        ref.onAction().subscribe(() => void this.restoreUndo());
      } else this.snack.open("Movimiento recuperado.", "", { duration: 3000 });
    } catch (err) {
      this.snack.open(errorText(err), "Cerrar");
    }
  }
  async restoreUndo() {
    const e = this.undo();
    if (!e) return;
    try {
      await this.store.mutate({
        type: "void_entry",
        id: e.id,
        version: e.version,
        voided: false,
      });
      this.undo.set(null);
    } catch (err) {
      this.snack.open(errorText(err), "Cerrar");
    }
  }
  async reviewSelection() {
    const session = currentBookSession();
    try {
      const { SelectionComponent } = await import("./selection.component");
      if (this.destroy.destroyed || this.protectedScreen() ||
          session !== currentBookSession() || this.dialogs.openDialogs.length ||
          !this.store.selected().size) return;
      const ref = this.dialogs.open(SelectionComponent, {
        width: "680px",
        maxWidth: "calc(100vw - 24px)",
        maxHeight: "calc(100dvh - 24px)",
        ariaLabelledBy: "selection-title",
        autoFocus: "first-heading",
        delayFocusTrap: false,
      });
      ref.afterClosed().subscribe((result) => {
        if (this.destroy.destroyed || this.protectedScreen() || session !== currentBookSession()) return;
        if (result === "report") {
          void this.reports("selection");
        } else if (document.activeElement === document.body) {
          document.getElementById("ledger-toolbar")?.focus();
        }
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar");
    }
  }
  async reports(scope: "query" | "selection" = "query") {
    try {
      const session = currentBookSession();
      const { ReportsComponent } = await import("./reports.component");
      if (this.dialogs.openDialogs.length || this.protectedScreen() || session !== currentBookSession()) return;
      this.dialogs.open(ReportsComponent, {
        data: { scope, filters: this.chips().map(({ label }) => label) },
        ariaLabelledBy: "report-title",
        width: "1240px",
        maxWidth: "calc(100vw - clamp(24px, 5vw, 48px))",
        height: "calc(100dvh - clamp(24px, 6dvh, 48px))",
        maxHeight: "100dvh",
        disableClose: true,
        panelClass: "report-overlay",
        autoFocus: "first-heading",
        delayFocusTrap: false,
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar");
    }
  }
  async retryBookQuery(event: Event) {
    const error = this.store.error();
    if (!error || this.retryingBookError()) return;
    const trigger = event.currentTarget;
    this.retryingBookError.set(error);
    try {
      await this.store.refresh();
    } finally {
      if (!this.store.error() && document.activeElement === trigger)
        document.getElementById("ledger-toolbar")?.focus();
      this.retryingBookError.set("");
    }
  }
  async settings(section?: "general" | "backups" | "app") {
    if (!this.store.book()?.settings || this.dialogs.openDialogs.length) return;
    try {
      const session = currentBookSession();
      const { SettingsComponent } = await import("./settings.component");
      if (this.dialogs.openDialogs.length || this.protectedScreen() || session !== currentBookSession()) return;
      const ref = this.dialogs.open(SettingsComponent, {
        ariaLabelledBy: "settings-title",
        autoFocus: !section && window.matchMedia("(max-width: 599px)").matches ? ".settings-nav button" : "#settings-section-title",
        data: {
          section,
          setDensity: (value: string) => this.setDensity(value),
          revealHistoryEntry: (entry: Entry) => this.revealFromHistory(entry),
        },
        panelClass: "settings-overlay",
        width: "960px",
        maxWidth: "calc(100vw - var(--settings-inset, 32px))",
        height: "min(760px, calc(100dvh - var(--settings-inset, 32px)))",
        maxHeight: "calc(100dvh - var(--settings-inset, 32px))",
        disableClose: true,
        delayFocusTrap: false,
      });
      ref.afterClosed().subscribe((result) => {
        if (result !== "restored" || this.destroy.destroyed ||
            session !== currentBookSession() || this.protectedScreen()) return;
        this.activeDate.set("");
        this.collapsed.set(new Set());
        this.snack.open("Copia restaurada.", "Cerrar", { duration: 5000 });
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar");
    }
  }
  async about() {
    const { AboutComponent } = await import("./about.component");
    this.dialogs.open(AboutComponent, {
      width: "440px",
      maxWidth: "calc(100vw - 32px)",
    });
  }
  async history(id: string | null, trigger: { focus(): void }) {
    try {
      const session = currentBookSession();
      const { HistoryComponent } = await import("./history.component");
      if (this.dialogs.openDialogs.length || this.protectedScreen() || session !== currentBookSession()) return;
      const ref = this.dialogs.open(HistoryComponent, {
        data: { id, reveal: (entry: Entry) => this.revealFromHistory(entry) },
        ariaLabelledBy: "history-title",
        autoFocus: "#history-title",
        delayFocusTrap: false,
        width: id ? "760px" : "980px",
        maxWidth: "calc(100vw - 24px)",
        height: "min(760px, calc(100dvh - 24px))",
        maxHeight: "calc(100dvh - 24px)",
        disableClose: true,
        restoreFocus: false,
      });
      ref.afterClosed().subscribe(() => {
        trigger.focus();
        if (document.activeElement === document.body)
          document.getElementById("ledger-toolbar")?.focus();
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar");
    }
  }
  async retryStartup() {
    const initial = this.store.loadResult();
    afterNextRender(
      () => {
        document.querySelector<HTMLElement>(".boot-status")?.focus();
      },
      { injector: this.injector },
    );
    const result = await initial;
    if (result === "superseded") return;
    afterNextRender(
      () => {
        document
          .querySelector<HTMLElement>(
            "#retry-boot, #main-book, #setup-start-title",
          )
          ?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  readonly restoringBook = signal(false);
  readonly desktop = desktop;
  async recoverRecent() {
    if (!desktop || this.restoringBook() || this.dialogs.openDialogs.length) return;
    try {
      const { chooseRecentBackup } = await import("./recent-backups.component");
      if (this.destroy.destroyed || this.restoringBook() || this.dialogs.openDialogs.length) return;
      const path = await chooseRecentBackup(this.dialogs);
      if (path && !this.destroy.destroyed) await this.recover(path);
    } catch (error) {
      this.snack.open(errorText(error), "Cerrar");
    }
  }
  async recover(recentPath?: string) {
    if (this.restoringBook()) return;
    this.restoringBook.set(true);
    let discardPreview: (() => Promise<void>) | undefined;
    try {
      if (!desktop)
        throw Error(
          "Abre la aplicación de escritorio para recuperar el libro.",
        );
      let path: string | null | string[] | undefined = recentPath;
      if (!path) {
        const { open } = await import("@tauri-apps/plugin-dialog");
        path = await open({
          multiple: false,
          title: "Seleccionar copia de recuperación",
          filters: [{ name: "Copia de Nexora", extensions: ["sqlite", "nexora"] }],
        });
      }
      if (typeof path !== "string") return;
      const { discardBackup, inspectBackup, recoverWithBookCredential } =
        await import("./security-backup.component");
      if (this.destroy.destroyed) return;
      const copy = await inspectBackup(this.dialogs, path);
      if (!copy) return;
      discardPreview = () => discardBackup(copy);
      if (this.destroy.destroyed) return;
      const protectedBook = this.security.state()?.protected ?? false;
      const verifyBook = protectedBook && this.security.state()?.metadataAvailable;
      const yes = await firstValueFrom(
        this.dialogs
          .open(ConfirmComponent, {
            data: {
              title: "¿Recuperar el libro?",
              message: protectedBook && !verifyBook
                ? "El libro recuperado se abrirá con las credenciales de esta copia cifrada."
                : copy.encrypted && !protectedBook
                  ? "El libro restaurado quedará sin cifrar porque la protección está desactivada en este equipo."
                  : "Se sustituirá el libro actual.",
              details: backupReviewDetails(copy),
              action: "Recuperar libro",
            },
            width: "460px",
            maxWidth: "calc(100vw - 24px)",
            maxHeight: "calc(100dvh - 24px)",
          })
          .afterClosed(),
      );
      if (!yes) return;
      if (verifyBook) {
        await recoverWithBookCredential(this.dialogs, copy.token);
        return;
      }
      await this.security.run("recover_book", { token: copy.token });
      if (!protectedBook) await this.store.load();
    } catch (e) {
      if (this.protectedScreen()) this.snack.open(errorText(e), "Cerrar");
      else this.store.error.set(errorText(e));
    } finally {
      if (discardPreview) void discardPreview();
      this.restoringBook.set(false);
    }
  }
}
