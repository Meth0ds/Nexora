import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatButtonModule } from "@angular/material/button";
import { FinancialSummaryComponent } from "./financial-summary.component";
import {
  ChangeDetectionStrategy,
  DestroyRef,
  ElementRef,
  afterNextRender,
  Component,
  computed,
  effect,
  inject,
  Injector,
  signal,
  HostListener,
  NgZone,
  untracked,
  viewChild,
  viewChildren,
} from "@angular/core";
import { LedgerComponent } from "./ledger.component";
import { QueryControlsComponent } from "./query-controls.component";
import { CdkScrollable } from "@angular/cdk/scrolling";
import { MatChipsModule } from "@angular/material/chips";
import { MatDialog, MatDialogState } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { firstValueFrom } from "rxjs";
import { Icon, ErrorMessage } from "./ui";
import { BookService, emptyQuery, errorText, resetMovementFilters, SavedRefreshError } from "./book.service";
import { DayViewComponent } from "./day-view.component";
import { LicenseComponent } from "./license.component";
import { LicensingService } from "./licensing.service";
import { UpdaterService } from "./updater.service";
import { SetupComponent } from "./setup.component";
import type { EntryData } from "./entry.component";
import { ConfirmComponent } from "./confirm.component";
import { kindFilterLabels, kindLabels } from "./domain";
import { dateLabel, isBookDate, money, shiftBookDay, today } from "./money";
import type { BackupHealth, Entry, EntryView, Kind, Query } from "./types";
import { isTemplateKind } from "./movement-templates";
import { api, call, currentBookSession, desktop, previewOnly } from "./api";
import { BookSecurity } from "./book-security.service";
import { SecurityLockComponent } from "./security-lock.component";
import { listen } from "@tauri-apps/api/event";
import { errorCode } from "./ipc-error";
import { movementShortcut } from "./platform";
import { backupReviewDetails } from "./backup-display";
import type { WorkflowDialogData, WorkflowDialogResult } from "./book-workflows.component";
import type { Recurrence, RecurrenceNavigation } from "./recurrences.component";
import { SelectionTotalsComponent } from "./selection-totals.component";
import { sameDaySelectionTotals, type SelectionTotals } from "./selection-totals";

interface SelectionRead {
  ids: ReadonlySet<string>;
  query: Query;
  session: string | null;
}

type BookViewMode = "movements" | "summary" | "day";
interface ViewNavigation {
  mode: BookViewMode;
  query: Query;
  reveal?: string;
}

type EntryOptions = Omit<EntryData, "kind" | "restoreReading" | "reveal"> & {
  trigger?: EventTarget | null;
};

@Component({
  selector: "nx-app",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatButtonToggleModule,
    MatCheckboxModule,
    MatProgressBarModule,
    MatTooltipModule,
    MatMenuModule,
    Icon,
    ErrorMessage,
    SetupComponent,
    SecurityLockComponent,
    MatChipsModule,
    FinancialSummaryComponent,
    DayViewComponent,
    LicenseComponent,
    QueryControlsComponent,
    LedgerComponent,
    SelectionTotalsComponent,
    CdkScrollable,
  ],
  templateUrl: "./app.component.html",
  styleUrl: "./app.component.scss",
})
export class AppComponent {
  private readonly injector = inject(Injector);
  private readonly recurrenceDay = signal(today());
  private readonly recurrenceDates = signal<string[]>([]);
  private recurrenceRequest = 0;
  readonly pendingRecurrences = computed(() => {
    const now = this.recurrenceDay();
    return this.recurrenceDates().filter((due) => due <= now).length;
  });
  async openWorkflow(data: WorkflowDialogData) {
    if (previewOnly || this.dialogs.openDialogs.length || this.store.saving()) return;
    const session = currentBookSession();
    try {
      const { BookWorkflowsComponent } = await import("./book-workflows.component");
      if (this.destroy.destroyed || session !== currentBookSession() || this.dialogs.openDialogs.length) return;
      const ref = this.dialogs.open<InstanceType<typeof BookWorkflowsComponent>, WorkflowDialogData, WorkflowDialogResult>(
        BookWorkflowsComponent, {
          data, ariaLabelledBy: "workflow-title", width: "620px",
          maxWidth: "calc(100vw - 24px)", maxHeight: "calc(100dvh - 24px)",
          autoFocus: "first-heading", delayFocusTrap: false,
        },
      );
      ref.afterClosed().subscribe((result) => {
        if (!result || this.destroy.destroyed || session !== currentBookSession()) return;
        if ("refresh" in result) void this.refreshAfterWorkflow();
        else if ("pendingDate" in result) void this.openDayAllocations(result.pendingDate);
        else if (this.dayMode()) void this.navigateView("movements", { ...emptyQuery(), ...result.query });
        else void this.store.navigate({ ...emptyQuery(), ...result.query });
      });
    } catch (error) {
      if (!this.destroy.destroyed && session === currentBookSession()) this.snack.open(errorText(error), "Cerrar");
    }
  }
  async openBookTool(tool: "import" | "recurrence" | "comparison", trigger?: { focus(): void }) {
    if (!desktop || this.protectedScreen() || this.queryUnconfirmed() || this.dialogs.openDialogs.length) return;
    const session = currentBookSession();
    try {
      const component = await (tool === "import"
        ? import("./import-wizard.component").then(({ ImportWizardComponent }) => ImportWizardComponent)
        : tool === "recurrence"
          ? import("./recurrences.component").then(({ RecurrencesComponent }) => RecurrencesComponent)
          : import("./comparison.component").then(({ ComparisonComponent }) => ComparisonComponent));
      if (this.destroy.destroyed || session !== currentBookSession() || this.protectedScreen() || this.dialogs.openDialogs.length) return;
      const ref = this.dialogs.open<InstanceType<typeof component>, undefined, boolean | Query | RecurrenceNavigation>(component, {
        ariaLabelledBy: "workflow-title", width: tool === "comparison" ? "850px" : "680px",
        maxWidth: "calc(100vw - 24px)", maxHeight: "calc(100dvh - 24px)",
        autoFocus: "first-heading", delayFocusTrap: false, restoreFocus: !trigger,
      });
      const instance = ref.componentInstance;
      ref.afterClosed().subscribe((result) => {
        if (this.destroy.destroyed || session !== currentBookSession()) return;
        if (trigger && typeof result !== "object") requestAnimationFrame(() => {
          if (!this.destroy.destroyed && session === currentBookSession() && !this.protectedScreen() && !this.dialogs.openDialogs.length) {
            trigger.focus();
          }
        });
        if (typeof result === "object" && result && "reopenDate" in result) {
          if ("changed" in instance && instance.changed()) void this.refreshAfterWorkflow();
          void this.openWorkflow({ mode: "day", date: result.reopenDate });
        } else if ("changed" in instance && instance.changed()) {
          void this.refreshAfterWorkflow();
        } else if (typeof result === "object" && result) {
          if (this.dayMode()) void this.navigateView("movements", result);
          else void this.store.navigate(result);
        }
      });
    } catch (error) {
      if (!this.destroy.destroyed && session === currentBookSession()) this.snack.open(errorText(error), "Cerrar");
    }
  }
  private async refreshAfterWorkflow() {
    this.store.refreshRequired.set(true);
    const result = await this.store.refresh();
    if (result === "failed") this.store.requireRefresh();
  }
  private async openDayAllocations(date: string) {
    const result = await this.navigateView("day", { ...emptyQuery(), from: date, to: date });
    if (result) await this.reviewPending();
  }
  private async updatePendingRecurrences() {
    const request = ++this.recurrenceRequest;
    if (!desktop || this.protectedScreen() || !this.store.book()?.settings) {
      this.recurrenceDates.set([]);
      return;
    }
    const session = currentBookSession();
    try {
      const rules = await call<Recurrence[]>("recurrences");
      if (!this.destroy.destroyed && session === currentBookSession() && request === this.recurrenceRequest) {
        this.recurrenceDates.set(rules.flatMap(({ schedule, due }) => !schedule.paused && due ? [due] : []));
      }
    } catch {
      // Keep the last confirmed due dates when a refresh fails.
    }
  }
  store = inject(BookService);
  private readonly selectionRead = computed<SelectionRead | null>(() => {
    const ids = this.store.selected();
    if (ids.size < 2 || !this.store.selectedOutside().size ||
        this.store.selectedByDay().size > 1 || this.protectedScreen()) return null;
    return { ids, query: this.store.query(), session: currentBookSession() };
  });
  private readonly selectionReadResult = signal<{ request: SelectionRead; totals: SelectionTotals | null } | null>(null);
  readonly selectedDayTotals = computed(() => {
    const current = this.selectionReadResult();
    const request = this.selectionRead();
    return request && current?.request === request ? current.totals : this.store.selectedDayTotals();
  });
  readonly security = inject(BookSecurity);
  readonly licensing = inject(LicensingService);
  private readonly destroy = inject(DestroyRef);
  private showedProtectionNotice = false;
  private displayedSession: string | null = null;
  private displayedLockRevision = 0;
  private bookRevision = 0;
  private loadingEntry = false;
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
  private readonly appliedMode = signal<BookViewMode>("movements");
  private readonly viewNavigation = signal<ViewNavigation | null>(null);
  private overviewQuery: Query | null = null;
  private overviewAnchor: ReturnType<LedgerComponent["captureAnchor"]> | null = null;
  private overviewScroll = { page: 0, surface: 0 };
  private dailyQuery: Query | null = null;
  readonly viewMode = computed(() => {
    const navigation = this.viewNavigation();
    return navigation?.query === this.store.query() ? navigation.mode : this.appliedMode();
  });
  readonly summary = computed(() => this.viewMode() === "summary");
  readonly dayMode = computed(() => this.viewMode() === "day");
  readonly viewPending = computed(() => {
    const navigation = this.viewNavigation();
    return navigation && navigation.query !== this.store.query() ? navigation : null;
  });
  readonly openingDate = computed(() => this.store.book()?.settings?.opening_date ?? today());
  readonly writesBlocked = computed(() =>
    this.updater.locked() || this.store.saving() || this.store.backupBlocked()
    || this.store.refreshRequired() || this.queryUnconfirmed() || this.licensing.readOnly()
  );
  readonly queryUnconfirmed = computed(() =>
    !!this.viewPending() || (this.dayMode() && this.store.requestedQuery() !== this.store.query())
  );
  readonly dayLabel = (date: string) => dateLabel(date, {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
  collapsed = signal(new Set<string>());
  activeDate = signal("");
  ledger = viewChild(LedgerComponent);
  private readonly ledgerSurface = viewChild<ElementRef<HTMLElement>>("ledgerSurface");
  private readonly queryControls = viewChild(QueryControlsComponent);
  private readonly removeFilterButtons =
    viewChildren<ElementRef<HTMLButtonElement>>("removeFilterButton");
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
  chips = computed(() => this.filterChips(this.store.query()));
  private filterChips(q: Query) {
    return [
      ...(q.text ? [{ key: "text", label: "Búsqueda: " + q.text }] : []),
      ...(q.kind
        ? [{ key: "kind", label: kindFilterLabels[q.kind] ?? q.kind }]
        : []),
      ...(q.category ? [{ key: "category", label: q.category }] : []),
      ...(q.without_category ? [{ key: "without_category", label: "Sin categoría" }] : []),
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
      ...(q.attributed_box ? [{ key: "attributed_box", label: "Importe atribuido a " +
        (this.store.book()?.boxes.find((b) => b.id === q.attributed_box)?.name ?? q.attributed_box) }] : []),
      ...(q.include_voided
        ? [{ key: "include_voided", label: "Incluye anulados" }]
        : []),
    ];
  }
  constructor() {
    effect((onCleanup) => {
      const request = this.selectionRead();
      this.selectionReadResult.set(null);
      if (!request) return;
      let active = true;
      onCleanup(() => { active = false; });
      void api.snapshot(request.query, [...request.ids], "custom", false).then(({ entries }) => {
        if (!active || this.selectionRead() !== request || currentBookSession() !== request.session) return;
        this.selectionReadResult.set({
          request,
          totals: sameDaySelectionTotals(request.ids, new Map(entries.map((entry) => [entry.id, entry]))),
        });
      }).catch(() => {
        // The review dialog can still retry the selection read and report its error.
      });
    });
    effect(() => {
      this.store.book();
      this.protectedScreen();
      untracked(() => void this.updatePendingRecurrences());
    });
    if (desktop) {
      void this.security.connect();
      effect(() => {
        const state = this.security.state();
        if (!state) return;
        const protectedScreen = this.protectedScreen();
        const lockRevision = state.lockRevision ?? 0;
        if (this.displayedSession && (protectedScreen || this.displayedLockRevision !== lockRevision)) {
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
          this.resetDayView();
          this.operationError.set("");
          this.retryOperation = null;
          this.retryingBookError.set("");
        }
        this.displayedLockRevision = lockRevision;
        if (protectedScreen) return;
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
      const navigation = this.viewNavigation();
      if (navigation?.query === this.store.query())
        untracked(() => this.finishViewNavigation(navigation));
    });
    effect(() => {
      this.updater.configure(
        this.store.book()?.settings?.check_updates ?? false,
      );
    });
    if (desktop) {
      const refreshRecurrenceDay = () => this.recurrenceDay.set(today());
      const clock = window.setInterval(refreshRecurrenceDay, 60_000);
      window.addEventListener("focus", refreshRecurrenceDay);
      this.destroy.onDestroy(() => {
        window.clearInterval(clock);
        window.removeEventListener("focus", refreshRecurrenceDay);
      });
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
    if (event.defaultPrevented || !this.store.book()?.settings ||
        this.dialogs.openDialogs.length ||
        (event.target instanceof Element && event.target.closest('[role="dialog"]'))) return;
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
      this.chooseView("movements");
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
    if (this.viewPending()) return;
    if (document.activeElement?.closest(".active-filters, .day-empty"))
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
  chooseView(mode: BookViewMode) {
    if (this.store.saving() || this.store.refreshRequired()) return;
    const current = this.viewMode();
    const pending = this.viewPending();
    if (mode === current && !pending) return;
    if (mode === "day") {
      const date = current === "day"
        ? this.store.query().from
        : this.dailyQuery?.from ?? today();
      void this.openDay(date, current === "day");
      return;
    }
    if (current === "day") {
      this.dailyQuery = this.store.query();
      void this.navigateView(mode, this.overviewQuery ?? emptyQuery());
      return;
    }
    if (pending) {
      void this.navigateView(mode, this.store.query());
      return;
    }
    this.appliedMode.set(mode);
  }

  stepDay(delta: -1 | 1) {
    const pending = this.viewPending();
    const date = shiftBookDay(pending?.mode === "day" ? pending.query.from : this.store.query().from, delta);
    if (date && date >= this.openingDate()) void this.openDay(date);
  }

  openDay(date: string, keepAppliedFilters = false) {
    if (this.store.saving() || this.store.refreshRequired() || !isBookDate(date)) return;
    const current = this.viewMode();
    const applied = this.store.query();
    if (current !== "day" && this.viewPending()?.mode !== "day") {
      this.overviewQuery = applied;
      this.overviewAnchor = this.ledger()?.captureAnchor() ?? null;
      this.overviewScroll = {
        page: window.scrollY,
        surface: this.ledgerSurface()?.nativeElement.scrollTop ?? 0,
      };
    }
    const pending = this.viewPending();
    const returningToOverview = pending && pending.mode !== "day";
    const base = current === "day"
      ? (keepAppliedFilters || returningToOverview ? applied : this.store.requestedQuery())
      : this.dailyQuery ?? emptyQuery();
    const day = date < this.openingDate() ? this.openingDate() : date;
    return this.navigateView("day", {
      ...base,
      ...(current === "day" && !keepAppliedFilters && !returningToOverview
        ? this.queryControls()?.filtersForDayChange()
        : null),
      from: day,
      to: day,
      show_empty: false,
    });
  }

  private navigateView(mode: BookViewMode, query: Query, reveal?: string) {
    const result = this.store.navigate(query);
    this.viewNavigation.set({ mode, query: this.store.requestedQuery(), reveal });
    return result;
  }

  cancelViewNavigation() {
    if (!this.viewPending() || this.store.refreshRequired()) return;
    this.viewNavigation.set(null);
    this.store.cancelQueryChange();
    document.getElementById("ledger-toolbar")?.focus({ preventScroll: true });
  }

  private finishViewNavigation(navigation: ViewNavigation) {
    const previous = this.appliedMode();
    this.appliedMode.set(navigation.mode);
    this.viewNavigation.set(null);
    const anchor = previous === "day" ? this.overviewAnchor : null;
    const scroll = this.overviewScroll;
    if (previous === "day" && navigation.mode !== "day")
      this.overviewAnchor = null;
    afterNextRender(() => {
      if (this.destroy.destroyed || this.viewPending() || this.store.query() !== navigation.query) return;
      const ledger = this.ledger();
      const surface = this.ledgerSurface()?.nativeElement;
      if (navigation.reveal) {
        this.revealMovement(navigation.query.from, navigation.reveal);
      } else if (navigation.mode === "day") {
        ledger?.resetScroll();
        if (previous !== "day") {
          if (surface) surface.scrollTop = 0;
          if (surface && surface.getBoundingClientRect().top < 0)
            surface.scrollIntoView({ block: "start" });
          if (document.activeElement === document.body)
            document.querySelector<HTMLButtonElement>('.workspace .view-switch [aria-checked="true"]')
              ?.focus({ preventScroll: true });
        }
      } else if (previous === "day") {
        if (anchor) ledger?.restoreAnchor(anchor);
        if (surface) surface.scrollTop = scroll.surface;
        window.scrollTo({ top: scroll.page, behavior: "instant" });
      }
    }, { injector: this.injector });
  }

  private resetDayView() {
    ++this.bookRevision;
    this.appliedMode.set("movements");
    this.viewNavigation.set(null);
    this.dailyQuery = null;
    this.overviewQuery = null;
    this.overviewAnchor = null;
    this.overviewScroll = { page: 0, surface: 0 };
  }

  private revealMovement(date: string, id?: string) {
    if (!this.dayMode()) this.appliedMode.set("movements");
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
    if (alreadyVisible && this.viewPending()) this.cancelViewNavigation();
    if (!alreadyVisible) {
      const patch = {
        ...resetMovementFilters,
        from: entry.date,
        to: entry.date,
        include_voided: entry.voided,
      };
      if (this.dayMode() || this.viewPending()) {
        await this.navigateView(this.dayMode() ? "day" : "movements", {
          ...this.store.query(), ...patch,
        }, entry.id);
        return;
      }
      const applied = await this.store.navigate(patch);
      if (!applied) return;
    }
    this.revealMovement(entry.date, entry.id);
  }
  removeChip(key: string, index: number) {
    if (this.viewPending()) return;
    if (document.activeElement?.closest(".active-filters")) {
      const requested = new Set(this.filterChips(this.store.requestedQuery()).map(({ key }) => key));
      const available = this.chips().map((chip, position) => position !== index && requested.has(chip.key));
      const next = available.indexOf(true, index + 1);
      const adjacent = next >= 0 ? next : available.lastIndexOf(true);
      const button = this.removeFilterButtons()[adjacent]?.nativeElement;
      if (button) button.focus();
      else this.queryControls()?.focusFilters();
    }
    void this.store.navigate(
      key.startsWith("box:")
        ? {
            boxes: this.store.requestedQuery().boxes.filter((id) => id !== key.slice(4)),
          }
        : { [key]: key === "include_voided" || key === "without_category" ? false : "" },
    );
  }
  async openEntry(
    kind: Kind,
    { trigger, ...options }: EntryOptions = {},
  ) {
    if (
      this.protectedScreen() ||
      options.initial?.voided ||
      options.duplicate?.voided ||
      this.writesBlocked() ||
      this.loadingEntry
    )
      return;
    const parent = this.dialogs.openDialogs.at(-1);
    if (parent && !options.allocationOnly) return;
    const session = currentBookSession();
    const isCurrent = this.currentBookGuard();
    const query = this.store.query();
    const date = options.initial?.date ?? options.date
      ?? (this.dayMode() ? query.from : this.activeDate() || today());
    this.loadingEntry = true;
    try {
      const { EntryComponent } = await import("./entry.component");
      if (!isCurrent() || this.writesBlocked() || query !== this.store.query() ||
          parent !== this.dialogs.openDialogs.at(-1) ||
          (parent && parent.getState() !== MatDialogState.OPEN)) return;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
      return this.showEntry(EntryComponent, { ...options, kind, date }, session);
    } catch (error) {
      if (isCurrent()) this.snack.open(errorText(error), "Cerrar", { duration: 6000 });
    } finally {
      this.loadingEntry = false;
    }
  }
  private showEntry(
    component: typeof import("./entry.component").EntryComponent,
    data: EntryData,
    session: ReturnType<typeof currentBookSession>,
  ) {
    const anchor = this.ledger()?.captureAnchor();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ref = this.dialogs.open<InstanceType<typeof component>, EntryData, "next">(component, {
      data: {
        ...data,
        restoreReading: () => {
          if (anchor)
            requestAnimationFrame(() => {
              if (session === currentBookSession()) this.ledger()?.restoreAnchor(anchor);
            });
        },
        reveal: (date, id) => this.revealFromHistory({ date, id, voided: false }),
      },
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
    if (data.allocationOnly) return ref;
    ref.afterClosed().subscribe(() => {
      requestAnimationFrame(() => {
        if (session !== currentBookSession() || this.protectedScreen()) return;
        const ledger = this.ledger();
        const source = data.initial ?? data.duplicate;
        if (ledger && anchor) ledger.restoreAnchor(anchor, source?.id);
        else if (source) document.getElementById("ledger-toolbar")?.focus();
      });
    });
    return ref;
  }
  duplicateEntry(entry: EntryView) {
    void this.openEntry(entry.kind, { duplicate: entry });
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
          void this.openEntry(template.kind, { template, date: this.dayMode() ? undefined : today() });
      });
    } catch (error) {
      if (!this.protectedScreen() && session === currentBookSession())
        this.snack.open(errorText(error), "Cerrar", { duration: 6000 });
    }
  }
  async reviewPending() {
    if (this.queryUnconfirmed()) return;
    const session = currentBookSession();
    const { PendingAllocationsComponent } = await import("./pending-allocations.component");
    if (this.protectedScreen() || session !== currentBookSession() || this.dialogs.openDialogs.length || this.queryUnconfirmed()) return;
    const ref = this.dialogs.open(PendingAllocationsComponent, {
      ariaLabelledBy: "pending-title",
      autoFocus: "first-heading",
      delayFocusTrap: false,
      width: "620px",
      maxWidth: "calc(100vw - 24px)",
      data: { open: (entry: EntryView) => this.openEntry(entry.kind, { initial: entry, allocationOnly: true }) },
    });
    ref.afterClosed().subscribe(() => {
      if (!this.protectedScreen() && document.activeElement === document.body)
        document.getElementById("ledger-toolbar")?.focus();
    });
  }
  async cashCount(history = false) {
    if (!history && this.queryUnconfirmed()) return;
    const session = currentBookSession();
    const { CashCountComponent } = await import("./cash-count.component");
    if (this.protectedScreen() || session !== currentBookSession() || this.dialogs.openDialogs.length ||
        (!history && this.queryUnconfirmed())) return;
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
    if (this.queryUnconfirmed()) return;
    const isCurrent = this.currentBookGuard();
    const useHandle = document.activeElement?.classList.contains("drag-handle");
    const restoreFocus = () =>
      requestAnimationFrame(() => {
        if (isCurrent()) this.ledger()?.focusMovement(e.id, { handle: useHandle });
      });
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
      if (!isCurrent()) return;
      this.store.highlight(e.id);
      restoreFocus();
      this.snack.open("Orden guardado.", "", { duration: 4000 });
    } catch (err) {
      if (!isCurrent() || err instanceof SavedRefreshError) return;
      const text = errorText(err);
      if (!autoRetried && errorCode(err) === "CONFLICT") {
        await this.store.load();
        if (!isCurrent()) return;
        const fresh = this.store.book()?.entries.find((x) => x.id === e.id);
        if (fresh && fresh.version !== e.version) {
          await this.persistMove(fresh, before_id, after_id, true);
          return;
        }
      }
      this.operationError.set(text);
      restoreFocus();
      this.retryOperation = async () => {
        if (!isCurrent()) return;
        const applied = await this.store.load();
        if (!applied || !isCurrent()) return;
        const fresh = this.store.book()?.entries.find((x) => x.id === e.id);
        if (fresh) await this.persistMove(fresh, before_id, after_id, true);
      };
    }
  }
  private currentBookGuard() {
    const revision = this.bookRevision;
    const session = currentBookSession();
    return () => revision === this.bookRevision && session === currentBookSession()
      && !this.destroy.destroyed && !this.protectedScreen();
  }

  async voidEntry(e: EntryView) {
    if (this.writesBlocked()) return;
    const isCurrent = this.currentBookGuard();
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
      if (!yes || !isCurrent() || this.writesBlocked()) return;
    }
    try {
      const updated = await this.store.mutate({
        type: "void_entry",
        id: e.id,
        version: e.version,
        voided: !e.voided,
      });
      if (!isCurrent()) return;
      if (!e.voided) {
        const fresh = updated.entries.find((x) => x.id === e.id);
        this.undo.set(fresh ?? { ...e, version: e.version + 1, voided: true });
        const ref = this.snack.open("Movimiento anulado.", "Deshacer", {
          duration: 10000,
        });
        ref.onAction().subscribe(() => void this.restoreUndo());
      } else this.snack.open("Movimiento recuperado.", "", { duration: 3000 });
    } catch (err) {
      if (isCurrent()) this.snack.open(errorText(err), "Cerrar");
    }
  }
  async restoreUndo() {
    const e = this.undo();
    if (!e || this.writesBlocked()) return;
    const isCurrent = this.currentBookGuard();
    try {
      await this.store.mutate({
        type: "void_entry",
        id: e.id,
        version: e.version,
        voided: false,
      });
      if (isCurrent()) this.undo.set(null);
    } catch (err) {
      if (isCurrent()) this.snack.open(errorText(err), "Cerrar");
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
    if (this.queryUnconfirmed()) return;
    try {
      const session = currentBookSession();
      const { ReportsComponent } = await import("./reports.component");
      if (this.dialogs.openDialogs.length || this.protectedScreen() ||
          session !== currentBookSession() || this.queryUnconfirmed()) return;
      this.dialogs.open(ReportsComponent, {
        data: {
          scope,
          filters: this.chips().map(({ label }) => label),
          day: this.dayMode(),
        },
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
  async settings(section?: "general" | "backups" | "app" | "license") {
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
          importBookCopy: (checkedCopy: import("./types").RestorePreview) => this.openWorkflow({ mode: "catalog", checkedCopy }),
          restoredBook: () => {
            this.resetDayView();
            this.store.resetQueryForRestore();
            this.activeDate.set("");
            this.collapsed.set(new Set());
            this.undo.set(null);
            this.operationError.set("");
            this.retryOperation = null;
            this.snack.dismiss();
          },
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
        if (this.destroy.destroyed || session !== currentBookSession() ||
            this.protectedScreen()) return;
        if (result === "restored") {
          this.snack.open("Copia restaurada.", "Cerrar", { duration: 5000 });
        } else if (this.dayMode() && this.store.query().from < this.openingDate()) {
          void this.openDay(this.openingDate());
        }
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

  async retryLicenseStartup() {
    const check = this.licensing.load();
    afterNextRender(
      () => document.getElementById("license-opening-status")?.focus(),
      { injector: this.injector },
    );
    await check;
    if (!this.destroy.destroyed && this.licensing.startupCheck() === "error") {
      afterNextRender(
        () => document.getElementById("retry-license-startup")?.focus(),
        { injector: this.injector },
      );
    }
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
