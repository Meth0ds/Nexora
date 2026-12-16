import { FormsModule } from "@angular/forms";
import { DateFieldComponent } from "./date-field.component";
import { MatButtonModule } from "@angular/material/button";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatDialogModule, MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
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
import { api, desktop } from "./api";
import { HistoryRecovery } from "./history-recovery";
import { SecurityHistoryComponent } from "./security-history.component";
import { BookService, errorText } from "./book.service";
import { kindLabels } from "./domain";
import { dateLabel, isBookDate, money } from "./money";
import {
  changeDay,
  changeTime,
  eventDescription,
  eventTitle,
  historyActions,
  historyChanges,
  historyDateBoundary,
} from "./history-model";
import type {
  Audit,
  Entry,
  HistoryPage,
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
});
const emptyPage = (): HistoryPage => ({
  items: [],
  next_before: null,
  current: null,
});

@Component({
  standalone: true,
  imports: [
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
  readonly expanded = signal(new Set<number>());
  readonly ordered = signal(new Map<string, Audit[]>());
  readonly orderState = signal(new Map<string, "loading" | "error">());
  readonly notice = signal("");
  readonly paged = signal(false);
  readonly labels = kindLabels;
  readonly actions = historyActions;
  readonly dateLabel = dateLabel;
  readonly money = money;
  readonly time = changeTime;
  readonly day = changeDay;
  readonly validation = computed(() => {
    const { from, to } = this.filters();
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
      const important = changes.find(
        (change) => change.key === "date" || change.key === "cents",
      );
      const edited =
        item.action === "edición" || item.action === "recuperación de valores";
      return {
        item,
        changes,
        day,
        description,
        title: eventTitle(item, changes),
        separator:
          index === 0 || changeDay(items[index - 1].occurred_at) !== day,
        summary:
          edited && important
            ? `${important.label}: ${important.before} → ${important.after}`
            : edited && changes.length
              ? changes.map(({ label }) => label).join(" · ")
              : "",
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
  private queryRevision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private checkpoint?: {
    page: HistoryPage;
    applied: HistoryQuery | null;
    expanded: Set<number>;
    scroll: number;
    focus: string;
    paged: boolean;
    failed: FailedHistoryRead | null;
    error: string;
  };
  readonly restore = new HistoryRecovery(
    this.page, this.scope, this.notice,
    (selector, top) => this.focus(selector, top),
    () => this.content()?.scrollTop ?? 0,
    async (preserveScroll) => {
      if (!preserveScroll || this.applied()) await this.load(this.query(), { preserveScroll });
    },
  );

  constructor() {
    this.ref
      .keydownEvents()
      .pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event.key !== "Escape" || event.defaultPrevented || this.restore.busy())
          return;
        event.preventDefault();
        if (this.restore.recovery() && this.restore.review() && !this.restore.committed()) this.restore.changeFields();
        else if (this.restore.recovery() && !this.restore.committed()) this.restore.leaveRecovery();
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

  private query(): HistoryQuery {
    const id = this.scope();
    const filters = id ? emptyFilters() : this.filters();
    return {
      entry_id: id,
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
          this.expanded.set(new Set());
          this.paged.set(false);
          this.scroll(0);
        }
        this.applied.set(query);
      } else {
        page.items = [...this.page().items, ...page.items];
      }
      const focusedRetry = retry && document.activeElement?.id === "audit-more";
      this.page.set(page);
      this.error.set("");
      this.failedPage.set(null);
      if (
        focusedRetry && query.before === null &&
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

  openMovement(item: Audit) {
    if (!item.entry_id) return;
    this.checkpoint = {
      page: this.page(),
      applied: this.applied(),
      expanded: this.expanded(),
      scroll: this.content()?.scrollTop ?? 0,
      focus: `#audit-movement-${item.id}`,
      paged: this.paged(),
      failed: this.failedPage(),
      error: this.error(),
    };
    this.cancelRead();
    this.scope.set(item.entry_id);
    this.page.set(emptyPage());
    this.expanded.set(new Set());
    this.applied.set(null);
    this.paged.set(false);
    this.notice.set("");
    this.focus("#history-title");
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
    this.expanded.set(checkpoint.expanded);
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

  toggle(item: Audit, group: boolean) {
    const expanded = new Set(this.expanded());
    if (expanded.delete(item.id)) {
      this.expanded.set(expanded);
      return;
    }
    expanded.add(item.id);
    this.expanded.set(expanded);
    if (group && item.operation_id && !this.ordered().has(item.operation_id))
      void this.loadOrder(item.operation_id);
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
    return this.host.nativeElement.querySelector<HTMLElement>(".audit-content");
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
