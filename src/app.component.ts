import { MatDividerModule } from "@angular/material/divider";
import { DeviceSettings } from "./device-preferences";
import { inject as injectDevice } from "@angular/core";
import { DeferredLoad } from "./deferred-load";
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
  untracked,
  inject,
  Injector,
  signal,
  HostListener,
  viewChild,
  viewChildren,
} from "@angular/core";
import { LedgerComponent } from "./ledger.component";
import { QueryControlsComponent } from "./query-controls.component";
import { CdkScrollable } from "@angular/cdk/scrolling";
import { MatChip, MatChipRemove, MatChipSet } from "@angular/material/chips";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { Icon, ErrorMessage } from "./ui";
import { BookViewNavigation } from "./book-view-navigation";
import { BookService, errorText } from "./book.service";
import { DayViewComponent } from "./day-view.component";
import { LicenseComponent } from "./license.component";
import { LicensingService } from "./licensing.service";
import { UpdaterService } from "./updater.service";
import { SetupComponent } from "./setup.component";
import { kindFilterLabels } from "./domain";
import { dateLabel, money, today, isBookDate } from "./money";
import type { Query } from "./types";
import { MovementDialogs } from "./movement-dialogs";
import { currentBookSession, desktop, previewOnly } from "./api";
import { BookSecurity } from "./book-security.service";
import { CatalogRecoveryComponent } from "./catalog-recovery.component";
import { SecurityLockComponent } from "./security-lock.component";
import { movementShortcut } from "./platform";
import { BookDialogs } from "./book-dialogs";
import { MovementActions } from "./movement-actions";
import { BookSession } from "./book-session";
import { pendingRecurrences } from "./pending-recurrences";
import { SelectionTotalsComponent } from "./selection-totals.component";
import { BookPanels } from "./book-panels";
import { ReportDialogs } from "./report-dialogs";

@Component({
  selector: "nx-app",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DeferredLoad,
    MatButtonModule,
    MatButtonToggleModule,
    MatCheckboxModule,
    MatProgressBarModule,
    MatTooltipModule,
    MatMenuModule, MatDividerModule,
    Icon,
    ErrorMessage,
    SetupComponent,
    SecurityLockComponent,
    CatalogRecoveryComponent,
    MatChipSet,
    MatChip,
    MatChipRemove,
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
  readonly device = injectDevice(DeviceSettings);
  private readonly injector = inject(Injector);
  protected readonly localDay = signal(today());
  store = inject(BookService);
  readonly security = inject(BookSecurity);
  protected readonly activeBookName = computed(() => this.security.state()?.bookAlias ||
    this.store.book()?.settings?.business || "");
  readonly licensing = inject(LicensingService);
  private readonly destroy = inject(DestroyRef);
  private bookRevision = 0;
  readonly protectedScreen = computed(() => {
    const state = this.security.state();
    return Boolean(state && ((state.protected && !state.session) || state.phase === "locking"));
  });
  updater = inject(UpdaterService);
  dialogs = inject(MatDialog);
  snack = inject(MatSnackBar);
  today = today;
  retryingBookError = signal("");
  money = (value: Parameters<typeof money>[0]) => this.device.value().privacy ? "••••" : money(value);
  previewOnly = previewOnly;
  readonly views = new BookViewNavigation(
    this.store,
    () => this.ledger(),
    () => this.ledgerSurface()?.nativeElement,
    () => this.queryControls()?.filtersForDayChange(),
  );
  readonly viewMode = this.views.viewMode;
  readonly summary = this.views.summary;
  readonly dayMode = this.views.dayMode;
  readonly viewPending = this.views.viewPending;
  readonly openingDate = this.views.openingDate;
  readonly queryUnconfirmed = this.views.queryUnconfirmed;
  readonly writesBlocked = computed(() =>
    this.updater.locked() || this.store.saving() || this.store.backupBlocked()
    || this.store.refreshRequired() || this.queryUnconfirmed() || this.licensing.readOnly()
  );
  readonly dayLabel = (date: string) => dateLabel(date, {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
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
  days = this.store.days;
  chips = computed(() => this.filterChips(this.store.query()));
  private filterChips(q: Query) {
    return [
      ...(q.text ? [{ key: "text", label: "Búsqueda: " + q.text }] : []),
      ...(q.kind
        ? [{ key: "kind", label: kindFilterLabels[q.kind] ?? q.kind }]
        : []),
      ...(q.category ? [{ key: "category", label: q.category_group ? "Grupo «" + q.category + "»" : q.category === "Sin categoría" ? "Categoría «Sin categoría»" : q.category }] : []),
      ...(q.without_category ? [{ key: "without_category", label: "Sin categoría" }] : []),
      ...(q.min_cents
        ? [{ key: "min_cents", label: "Desde " + this.money(q.min_cents) }]
        : []),
      ...(q.max_cents
        ? [{ key: "max_cents", label: "Hasta " + this.money(q.max_cents) }]
        : []),
      ...q.boxes.map((id) => ({
        key: "box:" + id,
        label: this.store.boxName(id),
      })),
      ...(q.attributed_box ? [{ key: "attributed_box", label: "Importe atribuido a " +
        this.store.boxName(q.attributed_box) }] : []),
      ...(q.include_voided
        ? [{ key: "include_voided", label: "Incluye anulados" }]
        : []),
    ];
  }
  readonly editor = new MovementDialogs({
    ledger: this.ledger,
    views: this.views,
    activeDate: this.activeDate,
    writesBlocked: this.writesBlocked,
    currentBookGuard: () => this.currentBookGuard(),
    reveal: (entry) => this.views.revealFromHistory(entry),
  });
  readonly workflows = new BookDialogs(this.views, this.protectedScreen, () => this.editor.reviewPending());
  readonly panels = new BookPanels(this.views, this.protectedScreen, this.workflows, () => this.resetBookView());
  readonly reportDialogs = new ReportDialogs(this.views, this.protectedScreen, this.chips);
  readonly movements = new MovementActions(
    this.ledger, this.writesBlocked, this.queryUnconfirmed, () => this.currentBookGuard(),
  );
  private readonly now = signal(new Date());
  readonly closingDue = computed(() => {
    const b = this.store.book();
    const clock = this.now().toTimeString().slice(0,5);
    return this.desktop && !!b?.alerts?.closing_time && clock >= b.alerts.closing_time &&
      this.localDay() >= (b.settings?.opening_date || "") && this.localDay() !== b.last_closed_day;
  });
  readonly reviewReturn = signal<{filtered:boolean; query: Query; position:number; focus:string}|null>(null);
  async openReview(resume=false) {
    const active = this.currentBookGuard();
    try {
      const {ReviewCenterComponent} = await import("./review-center.component");
      if (!active() || this.dialogs.openDialogs.length) return;
      const previous = resume ? this.reviewReturn() : null;
      const query = previous?.query ?? this.store.query();
      const dialog = this.dialogs.open(ReviewCenterComponent, {
        width:"660px", maxWidth:"calc(100vw - 24px)", maxHeight:"calc(100dvh - 24px)",
        data:{query, filtered:previous?.filtered ?? false, position:previous?.position ?? -1, focus:previous?.focus ?? "", recurring:this.pendingRecurrences()},
        ariaLabelledBy:"review-title", autoFocus:"first-heading"
      });
      this.reviewReturn.set(null);
      dialog.afterClosed().subscribe((result: {choice:import("./review-center.component").ReviewChoice; position:number; filtered:boolean}|undefined) => {
        if (!result || !active()) return;
        const {choice,filtered}=result;
        this.reviewReturn.set({query, filtered,position:result.position,focus:typeof choice==="string" ? "" : choice.id || choice.date});
        if (choice==="copies") void this.panels.settings("backups");
        else if (choice==="recurrences") void this.workflows.openBookTool("recurrence");
        else if (!choice.id) void this.workflows.openWorkflow({mode:"day",date:choice.date});
        else void this.views.revealFromHistory({id:choice.id,date:choice.date,voided:false});
      });
    } catch (e) {if(active()) this.snack.open(errorText(e),"Cerrar");}
  }
  readonly pendingRecurrences = pendingRecurrences(this.store, this.localDay, this.protectedScreen);

  readonly ordering = signal(false);
  async changeOrder(order: "newest" | "oldest") {
    if (this.ordering() || order === this.store.dayOrder()) return;
    this.ordering.set(true);
    try {
      if (await this.store.orderDays(order)) {
        this.device.update({dayOrder:order});
        this.ledger()?.resetScroll();
        if (this.device.temporary()) this.snack.open("Orden aplicado solo en esta sesión.", "Cerrar");
      } else {
        this.device.update({dayOrder:this.store.dayOrder()});
      }
    } finally { this.ordering.set(false); }
  }
  constructor() {
    // A settings reset or undo may also change the preferred order.
    const preferred = computed(() => this.device.value().dayOrder);
    effect(() => {
      const order = preferred();
      untracked(() => void this.changeOrder(order));
    });
    new BookSession(this.protectedScreen, {
      reset: () => {
        this.resetBookView();
        this.retryingBookError.set("");
      },
      startup: () => void this.retryStartup(),
      settings: () => void this.panels.settings(),
      about: () => void this.panels.about(),
      progress: value => this.updater.onProgress(value),
      installing: () => this.updater.onInstalling(),
      updates: () => void this.openUpdates(true),
      updateExit: () => void this.updateOnExit(),
    });
    void this.updater.initialize(() => {
      const id=this.store.book()?.book_id;
      const {from,to}=this.store.query();
      return id ? {id,from,to,mode:this.viewMode()} : null;
    }, () => this.readyForUpdate());
    effect(() => {
      const book=this.store.book();
      if (this.updater.status().phase==="pending" && book?.settings && !this.store.loading() &&
          !this.store.refreshRequired() && !this.protectedScreen()) {
        untracked(() => void this.updater.confirmBook());
      }
    });
    const checkNetwork = () => this.updater.checkWhenDue(true);
    const checkWake = () => this.updater.checkWhenDue();
    window.addEventListener("online",checkNetwork);
    window.addEventListener("focus",checkWake);
    this.destroy.onDestroy(() => {
      window.removeEventListener("online",checkNetwork);
      window.removeEventListener("focus",checkWake);
    });
    effect(() => {
      const book=this.store.book();
      if (!book?.settings || this.store.loading() || this.protectedScreen() || !this.updater.completed()) return;
      const view=this.updater.pendingView();
      untracked(() => {
        this.updater.completed.set(false);
        this.updater.pendingView.set(null);
        this.snack.open("Nexora se ha actualizado correctamente.", "Cerrar");
        if (!view || view.id!==book.book_id || !isBookDate(view.from) || !isBookDate(view.to) || view.from>view.to) return;
        if (view.mode==="day") this.views.openDay(view.from);
        else {
          this.views.chooseView(view.mode);
          void this.store.load({from:view.from,to:view.to});
        }
      });
    });
    effect(() => {
      if (this.updater.scheduled() && (!this.store.book()?.settings || this.protectedScreen()))
        untracked(() => void this.updater.schedule(false));
    });
    effect(() => {
      const locked=this.updater.locked();
      const dialog=this.dialogs.getDialogById("updates");
      if(dialog)dialog.disableClose=locked;
    });
    effect(() => {
      this.updater.configure(
        this.store.book()?.settings?.check_updates ?? false,
      );
    });
    const refreshLocalDay = () => {this.localDay.set(today()); this.now.set(new Date());};
    const clock = window.setInterval(refreshLocalDay, 60_000);
    window.addEventListener("focus", refreshLocalDay);
    this.destroy.onDestroy(() => {
      window.clearInterval(clock);
      window.removeEventListener("focus", refreshLocalDay);
    });
  }

  @HostListener("window:focus") syncSecurity() {
    void this.security.sync();
  }

  private readyForUpdate() {
    return !!this.store.book()?.settings && !this.protectedScreen() && !this.store.saving()
      && !this.store.loading() && !this.store.backupBlocked() && !this.store.backupRepairing()
      && !this.store.refreshRequired() && !this.queryUnconfirmed() && !this.restoringBook();
  }

  private async updateOnExit() {
    if (this.dialogs.openDialogs.some(d=>d.id!=="updates")) {
      await this.updater.schedule(false);
      this.snack.open("Termina el trabajo pendiente antes de actualizar y salir.", "Cerrar");
      return;
    }
    await this.openUpdates();
    if (!await this.updater.exit() && this.updater.status().phase!=="error")
      this.snack.open("Se aplazó la actualización. Revisa el libro antes de salir.", "Cerrar");
  }

  async openUpdates(check=false) {
    if (
      !desktop || this.updater.channelUnavailable() || this.protectedScreen() ||
      !this.store.book()?.settings
    ) return;
    if (this.dialogs.openDialogs.length) return;
    const { UpdateCenterComponent }=await import("./update-center.component");
    if (this.updater.channelUnavailable() || this.dialogs.openDialogs.length ||
        this.protectedScreen() || this.destroy.destroyed) return;
    this.dialogs.open(UpdateCenterComponent, {
      id:"updates", ariaLabel:"Actualizaciones",width:"540px",maxWidth:"calc(100vw - 20px)",
      maxHeight:"calc(100dvh - 24px)",disableClose:this.updater.locked(),
    });
    if(check&&["idle","current","unavailable","error"].includes(this.updater.status().phase))
      void this.updater.check();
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
    const movement = movementShortcut(event, undefined, this.device.value());
    if (movement) {
      event.preventDefault();
      void this.editor.openEntry(movement);
    }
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
    this.store.clearSelection();
  }
  private currentBookGuard() {
    const revision = this.bookRevision;
    const session = currentBookSession();
    return () => revision === this.bookRevision && session === currentBookSession()
      && !this.destroy.destroyed && !this.protectedScreen();
  }

  private resetBookView() {
    ++this.bookRevision;
    this.reviewReturn.set(null);
    this.views.reset();
    this.activeDate.set("");
    this.movements.reset();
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
        : key === "category" ? { category: "", category_group: false }
        : { [key]: key === "include_voided" || key === "without_category" ? false : "" },
    );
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
    const session = currentBookSession();
    const isCurrent = () => !this.destroy.destroyed && session === currentBookSession();
    try {
      if (!desktop) throw Error("Abre la aplicación de escritorio para recuperar el libro.");
      const { recoverFromCopy } = await import("./book-recovery");
      if (isCurrent() && !this.dialogs.openDialogs.length)
        await recoverFromCopy(this.dialogs, this.security, this.store, isCurrent, recentPath);
    } catch (e) {
      if (this.destroy.destroyed) return;
      if (this.protectedScreen()) this.snack.open(errorText(e), "Cerrar");
      else this.store.error.set(errorText(e));
    } finally {
      this.restoringBook.set(false);
    }
  }
}
