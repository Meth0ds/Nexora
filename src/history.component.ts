import { dayDialogSize } from "./book-workflows";
import { MovementSummaryComponent } from "./movement-summary.component";
import { firstValueFrom } from "rxjs";
import { FormsModule } from "@angular/forms";
import { DateFieldComponent } from "./date-field.component";
import { MatButtonModule } from "@angular/material/button";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatCheckboxModule } from "@angular/material/checkbox";
import {
  MatDialog,
  MatDialogModule,
  MAT_DIALOG_DATA,
  MatDialogRef,
} from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule } from "@angular/material/select";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ErrorMessage, Icon } from "./ui";
import { api, call, currentBookSession, desktop } from "./api";
import { HistoryRecovery } from "./history-recovery";
import { SecurityHistoryComponent } from "./security-history.component";
import { BookService, errorText } from "./book.service";
import { kindLabels, sign } from "./domain";
import { dateLabel, isBookDate, money, shiftBookDay, today } from "./money";
import {
  dayHistoryActions,
  changeDay,
  changeTime,
  entrySnapshot,
  eventDescription,
  eventTitle,
  historyActions,
  historyChanges,
  historyDateBoundary,
} from "./history-model";
import type {
  Audit,
  Entry,
  HistoryItem,
  HistoryPage,
  HistorySide,
  HistoryQuery,
} from "./types";

export interface HistoryDialogData {
  id: string | null;
  reveal?: (entry: Entry) => void;
}

interface Filters {
  text: string;
  from: string;
  to: string;
  action: number | null;
  accountingDate: string;
  boxId: string;
}

interface FailedHistoryRead {
  query: HistoryQuery;
  preserveScroll: boolean;
}

const emptyFilters = (): Filters => ({
  text: "",
  from: "",
  to: "",
  action: null,
  accountingDate: "",
  boxId: "",
});
const emptyPage = (): HistoryPage => ({
  items: [],
  next_before: null,
  current: null,
});

@Component({
  standalone: true,
  imports: [
    MovementSummaryComponent,
    DateFieldComponent,
    FormsModule,
    MatButtonModule,
    MatButtonToggleModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    ErrorMessage,
    Icon,
    SecurityHistoryComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./history.component.scss",
  templateUrl: "./history.component.html",
})
export class HistoryComponent {
  readonly data = inject<HistoryDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<HistoryComponent>);
  private readonly dialogs = inject(MatDialog);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly store = inject(BookService);
  readonly scope = signal(this.data.id);
  readonly desktop = desktop;
  readonly tab = signal<"book" | "security">("book");
  readonly filters = signal<Filters>(emptyFilters());
  readonly page = signal<HistoryPage>(emptyPage());
  readonly applied = signal<HistoryQuery | null>(null);
  readonly loading = signal(false);
  readonly pendingFilter = signal(false);
  readonly error = signal("");
  readonly failedPage = signal<FailedHistoryRead | null>(null);
  readonly selected = signal<number | null>(null);
  readonly detailOpen = signal(false);
  readonly securityVisited = signal(false);
  readonly business = computed(() => this.store.book()?.settings?.business);
  readonly datesOpen = signal(false);
  readonly advancedOpen = signal(false);
  readonly boxes = computed(() => this.store.book()?.boxes ?? []);
  readonly boxName = this.store.boxName;
  readonly dateRange = computed(() => {
    const { from, to } = this.appliedDates();
    if (from && to)
      return from === to
        ? dateLabel(from)
        : `${dateLabel(from)} a ${dateLabel(to)}`;
    if (from) return `Desde ${dateLabel(from)}`;
    return to ? `Hasta ${dateLabel(to)}` : "";
  });
  private readonly appliedDates = signal({ from: "", to: "" });
  readonly appliedType = computed(() =>
    this.actions.find(
      ({ actions }) =>
        actions.length === this.applied()?.actions.length &&
        actions.every((action) => this.applied()?.actions.includes(action)),
    ),
  );
  readonly ordered = signal(new Map<string, Audit[]>());
  readonly orderState = signal(new Map<string, "loading" | "error">());
  readonly notice = signal("");
  readonly paged = signal(false);
  readonly labels = kindLabels;
  readonly zero = 0n;
  readonly actions = historyActions;
  readonly actionGroups = [
    "Movimientos",
    "Jornadas",
    "Organización",
    "Copias",
  ].map((label) => ({
    label,
    options: historyActions.flatMap((action, index) =>
      action.group === label ? [{ label: action.label, index }] : [],
    ),
  }));
  readonly dateLabel = dateLabel;
  readonly money = money;
  readonly time = changeTime;
  readonly day = changeDay;
  readonly validation = computed(() => {
    const { from, to, accountingDate } = this.filters();
    if (accountingDate && !isBookDate(accountingDate))
      return "Introduce una fecha contable válida.";
    if ((from && !isBookDate(from)) || (to && !isBookDate(to)))
      return "Introduce fechas válidas para consultar el historial.";
    return from && to && from > to
      ? "La fecha final debe ser igual o posterior a la inicial."
      : "";
  });
  readonly models = computed(() =>
    this.page().items.map((item, index, items) => {
      const changes = this.changes(item);
      const day = changeDay(item.occurred_at);
      const description = eventDescription(item);
      const important = changes.filter(
        ({ key }) => key === "date" || key === "cents",
      );
      const snapshot =
        entrySnapshot(item, "after") ?? entrySnapshot(item, "before");
      const amount =
        snapshot && /^\d+$/.test(snapshot.cents) ? money(snapshot.cents) : "";
      const edited =
        item.action === "edición" || item.action === "recuperación de valores";
      const other = changes.length - important.length;
      const previousConcept = changes.find(
        ({ key }) => key === "concept",
      )?.before;
      const copyBoundary =
        item.action === "restauración" ||
        item.action === "recuperación al iniciar";
      return {
        item,
        changes,
        day,
        description,
        copyBoundary,
        dateSummarized: edited && important.some(({ key }) => key === "date"),
        previousConcept:
          previousConcept && previousConcept !== "—" ? previousConcept : "",
        title: eventTitle(item, changes),
        separator:
          index === 0 || changeDay(items[index - 1].occurred_at) !== day,
        summary:
          edited && important.length
            ? [
                ...important.map(
                  ({ label, before, after }) => `${label} ${before} → ${after}`,
                ),
                ...(other
                  ? [`${other} ${other === 1 ? "campo más" : "campos más"}`]
                  : []),
              ].join(" · ")
            : amount &&
                ["creación", "anulación", "recuperación"].includes(
                  item.action,
                ) &&
                snapshot
              ? [kindLabels[snapshot.kind], amount].filter(Boolean).join(" · ")
              : changes
                  .slice(0, 3)
                  .map(({ label }) => label)
                  .join(" · "),
        impact: this.eventImpact(item),
        group:
          this.scope() === null &&
          !!item.operation_id &&
          item.affected_count > 1,
        renamedLegacy:
          !item.context?.boxes &&
          changes.some(
            ({ key, before, after }) =>
              (key === "boxes" || key === "allocations") &&
              (before !== "—" || after !== "—"),
          ),
      };
    }),
  );
  readonly detail = computed(() =>
    this.models().find(({ item }) => item.id === this.selected()),
  );
  private anchor: number | null = null;
  private queryRevision = 0;

  isDayEvent(item: Audit) {
    return dayHistoryActions.some((action) => action === item.action);
  }

  async openDay(date: string) {
    const session = currentBookSession();
    try {
      const { BookWorkflowsComponent } =
        await import("./book-workflows.component");
      if (
        this.destroy.destroyed ||
        session !== currentBookSession() ||
        this.dialogs.openDialogs.at(-1) !== this.ref
      )
        return;
      const ref = this.dialogs.open(BookWorkflowsComponent, {
        data: {
          mode: "day",
          date,
          historyOnly: true,
          canReveal: !!this.data.reveal,
        },
        ariaLabelledBy: "workflow-title",
        ...dayDialogSize,
        autoFocus: "first-heading",
        delayFocusTrap: false,
      });
      const result = await firstValueFrom(ref.afterClosed());
      if (!result || this.destroy.destroyed || session !== currentBookSession())
        return;
      if ("refresh" in result && result.refresh) {
        await this.store.refresh();
        if (this.applied())
          await this.load(this.query(), { preserveScroll: true });
      }
      if ("movement" in result && this.data.reveal) {
        const entry = await call<Entry>("ledger_entry", {
          id: result.movement,
        });
        if (this.destroy.destroyed || session !== currentBookSession()) return;
        this.ref.afterClosed().subscribe(() => this.data.reveal?.(entry));
        this.ref.close();
      }
    } catch (issue) {
      if (!this.destroy.destroyed && session === currentBookSession())
        this.notice.set(errorText(issue));
    }
  }

  private timer?: ReturnType<typeof setTimeout>;
  private checkpoint?: {
    page: HistoryPage;
    applied: HistoryQuery | null;
    selected: number | null;
    detailOpen: boolean;
    dates: { from: string; to: string };
    detailScroll: number;
    scroll: number;
    focus: string;
    paged: boolean;
    failed: FailedHistoryRead | null;
    error: string;
  };
  readonly restore = new HistoryRecovery(
    this.page,
    this.scope,
    this.notice,
    (selector, top) => this.focus(selector, top),
    () => this.content()?.scrollTop ?? 0,
    async (preserveScroll) => {
      if (!preserveScroll) {
        this.anchor = null;
        this.anchored.set(false);
      }
      if (!preserveScroll || this.applied())
        await this.load(this.query(), { preserveScroll });
    },
  );

  constructor() {
    this.ref
      .keydownEvents()
      .pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (
          !event.defaultPrevented &&
          !event.isComposing &&
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === "f"
        ) {
          const input =
            this.host.nativeElement.querySelector<HTMLInputElement>(
              "#audit-search",
            );
          if (input && this.dialogs.openDialogs.at(-1) === this.ref) {
            event.preventDefault();
            if (this.isCompact()) this.detailOpen.set(false);
            afterNextRender(
              () => {
                input.focus();
                input.select();
              },
              { injector: this.injector },
            );
          }
          return;
        }
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          this.restore.busy()
        )
          return;
        event.preventDefault();
        if (
          this.restore.recovery() &&
          this.restore.review() &&
          !this.restore.committed()
        )
          this.restore.changeFields();
        else if (this.restore.recovery() && !this.restore.committed())
          this.restore.leaveRecovery();
        else if (this.tab() === "book" && this.isCompact() && this.detailOpen())
          this.closeDetail();
        else if (this.tab() === "book" && this.checkpoint)
          this.returnToHistory();
        else this.ref.close();
      });
    this.destroy.onDestroy(() => {
      clearTimeout(this.timer);
      this.queryRevision++;
    });
    void this.load(this.query());
  }

  changes(item: Audit) {
    return historyChanges(item, this.store.boxName);
  }

  description(item: Audit) {
    return eventDescription(item).concept || "Movimiento";
  }

  switchTab(tab: "book" | "security") {
    if (tab === "security") this.securityVisited.set(true);
    this.tab.set(tab);
  }

  private eventImpact(item: Audit) {
    if (!item.entry_id) return null;
    const value = (side: HistorySide) => {
      const entry = entrySnapshot(item, side);
      if (
        !entry ||
        !Object.hasOwn(kindLabels, entry.kind) ||
        typeof entry.voided !== "boolean" ||
        !/^\d+$/.test(entry.cents)
      )
        return null;
      return entry.voided ? 0n : BigInt(entry.cents) * BigInt(sign(entry.kind));
    };
    const before =
      item.action === "creación" && item.before_json === null
        ? 0n
        : value("before");
    const after = value("after");
    return before === null || after === null ? null : after - before;
  }

  versionValue(item: Audit, side: HistorySide) {
    const snapshot = entrySnapshot(item, side);
    return snapshot && /^\d+$/.test(snapshot.cents)
      ? money(snapshot.cents)
      : "";
  }

  setDatePreset(days: 1 | 7) {
    const end = today();
    let start = end;
    for (let day = 1; day < days; day++)
      start = shiftBookDay(start, -1) ?? start;
    this.filters.update((filters) => ({ ...filters, from: start, to: end }));
    this.queueFilter();
  }

  clearDates() {
    this.filters.update((filters) => ({ ...filters, from: "", to: "" }));
    this.queueFilter();
    this.focus("#audit-date-toggle");
  }

  private query(): HistoryQuery {
    const id = this.scope();
    const filters = id ? emptyFilters() : this.filters();
    return {
      entry_id: id,
      ...(filters.accountingDate
        ? { accounting_date: filters.accountingDate }
        : {}),
      ...(filters.boxId ? { box_id: filters.boxId } : {}),
      before: null,
      text: filters.text.trim(),
      from: filters.from ? historyDateBoundary(filters.from) : null,
      until:
        filters.to && filters.to !== "9999-12-31"
          ? historyDateBoundary(filters.to, true)
          : null,
      actions:
        filters.action === null
          ? []
          : [...historyActions[filters.action].actions],
    };
  }

  changeFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    if (this.filters()[key] === value) return;
    this.filters.update((filters) => ({ ...filters, [key]: value }));
    this.queueFilter();
  }

  focusSearch() {
    this.focus("#audit-search");
  }

  clearFilters() {
    this.filters.set(emptyFilters());
    this.queueFilter();
    this.focus("#audit-search");
  }

  private queueFilter() {
    this.cancelRead();
    this.error.set("");
    this.failedPage.set(null);
    if (this.validation()) return;
    this.pendingFilter.set(true);
    this.timer = setTimeout(() => {
      this.pendingFilter.set(false);
      void this.load(this.query());
    }, 300);
  }

  private cancelRead() {
    clearTimeout(this.timer);
    this.pendingFilter.set(false);
    this.queryRevision++;
    this.loading.set(false);
  }

  loadEarlier() {
    const page = this.page();
    const applied = this.applied();
    if (
      this.loading() ||
      this.pendingFilter() ||
      !applied ||
      page.next_before === null
    )
      return;
    this.paged.set(true);
    void this.load({ ...applied, before: page.next_before });
  }

  retry() {
    const failed = this.failedPage();
    if (failed && !this.loading()) {
      void this.load(failed.query, {
        preserveScroll: failed.preserveScroll,
        retry: true,
      });
    }
  }

  private async load(
    query: HistoryQuery,
    { preserveScroll = false, retry = false } = {},
  ) {
    const revision = ++this.queryRevision;
    this.loading.set(true);
    if (!retry) {
      this.error.set("");
      this.failedPage.set(null);
    }
    try {
      const page = await api.history(query);
      if (revision !== this.queryRevision) return;
      if (query.before === null) {
        const anchor = this.anchor;
        this.anchored.set(false);
        if (
          anchor !== null &&
          query.entry_id &&
          !page.items.some(({ id }) => id === anchor)
        ) {
          const anchored = await api.history({ ...query, before: anchor + 1 });
          if (revision !== this.queryRevision) return;
          if (anchored.items[0]?.id === anchor) {
            this.anchored.set(true);
            page.items = anchored.items;
            page.next_before = anchored.next_before;
          } else if (this.scope()) {
            this.notice.set(
              "El cambio de origen no está disponible en este libro.",
            );
          }
        }
        if (preserveScroll && this.scope() === null) {
          const previousCount = this.page().items.length;
          while (
            page.next_before !== null &&
            page.items.length < previousCount
          ) {
            const older = await api.history({
              ...query,
              before: page.next_before,
            });
            if (revision !== this.queryRevision) return;
            page.items.push(...older.items);
            page.next_before = older.next_before;
          }
        } else if (!preserveScroll) {
          this.detailOpen.set(this.anchor !== null);
          this.selected.set(this.anchor);
          this.paged.set(false);
          this.scroll(0);
        }
        this.applied.set(query);
        if (!query.entry_id) {
          const { from, to } = this.filters();
          this.appliedDates.set({ from, to });
        }
      } else {
        page.items = [...this.page().items, ...page.items];
      }
      const focusedRetry = retry && document.activeElement?.id === "audit-more";
      this.page.set(page);
      if (!page.items.some(({ id }) => id === this.selected())) {
        this.selected.set(page.items[0]?.id ?? null);
      }
      const model = this.detail();
      if (
        model?.group &&
        model.item.operation_id &&
        !this.ordered().has(model.item.operation_id) &&
        !this.orderState().has(model.item.operation_id)
      )
        void this.loadOrder(model.item.operation_id);
      this.error.set("");
      this.failedPage.set(null);
      if (
        focusedRetry &&
        query.before === null &&
        (!preserveScroll || (page.next_before === null && !this.paged()))
      ) {
        this.focus(this.scope() ? "#history-title" : "#audit-search", 0);
      }
    } catch (error) {
      if (revision !== this.queryRevision) return;
      this.failedPage.set({ query, preserveScroll });
      this.error.set(errorText(error));
    } finally {
      if (revision === this.queryRevision) this.loading.set(false);
    }
  }

  openMovement(item: Audit, eventId = item.id, origin = false) {
    if (!item.entry_id) return;
    this.checkpoint = {
      page: this.page(),
      applied: this.applied(),
      selected: this.selected(),
      detailOpen: this.detailOpen(),
      dates: this.appliedDates(),
      detailScroll: this.detailScroll,
      scroll: this.content()?.scrollTop ?? 0,
      focus: origin ? "#audit-origin" : `#audit-movement-${item.id}`,
      paged: this.paged(),
      failed: this.failedPage(),
      error: this.error(),
    };
    this.cancelRead();
    this.scope.set(item.entry_id);
    this.page.set(emptyPage());
    this.anchor = eventId;
    this.anchored.set(false);
    this.selected.set(eventId);
    this.detailOpen.set(true);
    this.applied.set(null);
    this.paged.set(false);
    this.notice.set("");
    this.focus("#history-title", 0);
    void this.load(this.query());
  }

  returnToHistory() {
    const checkpoint = this.checkpoint;
    if (!checkpoint) return;
    this.cancelRead();
    this.scope.set(null);
    this.checkpoint = undefined;
    this.page.set(checkpoint.page);
    this.applied.set(checkpoint.applied);
    this.anchor = null;
    this.selected.set(checkpoint.selected);
    this.detailOpen.set(checkpoint.detailOpen);
    this.appliedDates.set(checkpoint.dates);
    this.detailScroll = checkpoint.detailScroll;
    this.paged.set(checkpoint.paged);
    this.failedPage.set(checkpoint.failed);
    this.error.set(checkpoint.error);
    if (!this.validation()) {
      const requested = this.query();
      if (
        !checkpoint.failed &&
        JSON.stringify(requested) !== JSON.stringify(checkpoint.applied)
      ) {
        this.focus("#audit-search", 0);
        void this.load(requested);
        return;
      }
      if (this.notice() && checkpoint.applied)
        void this.load(checkpoint.applied, { preserveScroll: true });
    }
    this.focus(checkpoint.focus, checkpoint.scroll);
  }

  revealCurrent() {
    const current = this.page().current;
    if (current && this.data.reveal) {
      this.ref.afterClosed().subscribe(() => this.data.reveal?.(current));
      this.ref.close();
    }
  }

  showLatest() {
    this.anchor = null;
    this.anchored.set(false);
    void this.load(this.query());
    this.focus("#history-title");
  }

  readonly anchored = signal(false);

  openOrigin(item: HistoryItem, id: number) {
    if (!this.scope()) {
      this.openMovement(item, id, true);
      return;
    }
    const original = this.page().items.find((event) => event.id === id);
    if (original) {
      this.openDetail(original);
      if (!this.isCompact()) this.focus("#audit-detail-title");
      return;
    }
    this.anchor = id;
    void this.load(this.query()).then(() => this.focus("#audit-detail-title"));
  }

  selectEvent(item: HistoryItem) {
    this.selected.set(item.id);
    this.detailOpen.set(true);
    if (
      item.operation_id &&
      !this.scope() &&
      item.affected_count > 1 &&
      !this.ordered().has(item.operation_id) &&
      !this.orderState().has(item.operation_id)
    )
      void this.loadOrder(item.operation_id);
    if (this.isCompact()) this.focus("#audit-detail-title");
  }

  moveEvent(event: KeyboardEvent, index: number) {
    const items = this.page().items;
    const target =
      event.key === "ArrowDown"
        ? index + 1
        : event.key === "ArrowUp"
          ? index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : null;
    if (target === null) return;
    event.preventDefault();
    const item = items[target];
    if (!item) return;
    if (!this.isCompact()) this.selectEvent(item);
    else this.selected.set(item.id);
    this.focus(`#audit-event-${item.id}`);
  }

  closeDetail() {
    this.detailOpen.set(false);
    this.focus(`#audit-event-${this.selected()}`, this.detailScroll);
  }

  private detailScroll = 0;

  openDetail(item: HistoryItem) {
    this.detailScroll = this.content()?.scrollTop ?? 0;
    this.selectEvent(item);
    const panel =
      this.host.nativeElement.querySelector<HTMLElement>(".audit-detail");
    if (panel) panel.scrollTop = 0;
  }

  private isCompact() {
    return matchMedia("(max-width: 950px)").matches;
  }

  async loadOrder(operation: string) {
    if (this.orderState().get(operation) === "loading") return;
    this.orderState.update((states) =>
      new Map(states).set(operation, "loading"),
    );
    try {
      const events = await api.historyOrder(operation);
      if (this.destroy.destroyed) return;
      this.ordered.update((orders) => new Map(orders).set(operation, events));
      this.orderState.update((states) => {
        const next = new Map(states);
        next.delete(operation);
        return next;
      });
    } catch {
      if (!this.destroy.destroyed)
        this.orderState.update((states) =>
          new Map(states).set(operation, "error"),
        );
    }
  }

  private content() {
    const host = this.host.nativeElement;
    if (matchMedia("(min-width: 951px) and (min-height: 560px)").matches) {
      const timeline = host.querySelector<HTMLElement>(".audit-list");
      if (timeline) return timeline;
    }
    return host.querySelector<HTMLElement>(".audit-content");
  }

  private scroll(top: number) {
    const content = this.content();
    if (content) content.scrollTop = top;
  }

  private focus(selector: string, top?: number) {
    if (this.destroy.destroyed) return;
    afterNextRender(
      () => {
        if (top !== undefined) this.scroll(top);
        const target =
          this.host.nativeElement.querySelector<HTMLElement>(selector) ??
          this.host.nativeElement.querySelector<HTMLElement>("#history-title");
        target?.focus({ preventScroll: top !== undefined });
      },
      { injector: this.injector },
    );
  }
}
