import { MatSelectModule } from "@angular/material/select";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatInputModule } from "@angular/material/input";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatButtonModule } from "@angular/material/button";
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
import { MatDialogModule, MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ErrorMessage, Icon } from "./ui";
import { api, desktop } from "./api";
import { SecurityHistoryComponent } from "./security-history.component";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { kindLabels } from "./domain";
import { errorCode } from "./ipc-error";
import { LicenseWriteNoticeComponent } from "./license-write-notice.component";
import { LicensingService } from "./licensing.service";
import { dateLabel, isBookDate, money } from "./money";
import {
  changeDay,
  changeTime,
  entrySnapshot,
  eventDescription,
  eventTitle,
  historyActions,
  historyChanges,
  historyDateBoundary,
  recoveryOptions,
} from "./history-model";
import type {
  Audit,
  Entry,
  HistoryField,
  HistoryPage,
  HistoryQuery,
  HistoryRecoveryPreview,
  HistoryRecoverySelection,
  HistorySide,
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

const recoveryChangeKeys: Record<HistoryField, readonly string[]> = {
  date: ["date"],
  concept: ["concept"],
  amount: ["cents"],
  cash: ["kind", "cents", "boxes", "allocated", "allocations"],
  category: ["category"],
  notes: ["notes"],
};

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
    LicenseWriteNoticeComponent,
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
  readonly licensing = inject(LicensingService);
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
  readonly recovery = signal<{
    item: Audit;
    side: HistorySide;
    historical: Entry;
  } | null>(null);
  readonly fields = signal<HistoryField[]>([]);
  readonly review = signal<HistoryRecoveryPreview | null>(null);
  readonly recoveryError = signal("");
  readonly fieldError = computed(() => {
    const error = this.recoveryError();
    const [label, ...message] = error.split(":");
    const fields: Record<string, HistoryField> = {
      fecha: "date",
      concepto: "concept",
      importe: "amount",
      cajas: "cash",
      desglose: "cash",
      observaciones: "notes",
      categoría: "category",
    };
    const field =
      fields[label] === "amount" && !this.fields().includes("amount")
        ? "cash"
        : fields[label];
    return message.length && this.fields().includes(field)
      ? { field, message: message.join(":").trim() }
      : null;
  });
  readonly busy = signal(false);
  readonly committed = signal(false);
  readonly paged = signal(false);
  readonly labels = kindLabels;
  readonly actions = historyActions;
  readonly dateLabel = dateLabel;
  readonly money = money;
  readonly time = changeTime;
  readonly day = changeDay;
  readonly options = computed(() => {
    const current = this.page().current;
    const source = this.recovery()?.historical;
    if (!current || !source) return [];
    const changes = this.compareEntries(current, source);
    const fields = recoveryOptions(current, source);
    const separateAmount = fields.some(({ key }) => key === "amount");
    return fields.map((option) => ({
      ...option,
      changes: changes.filter(
        ({ key }) =>
          recoveryChangeKeys[option.key].includes(key) &&
          !(option.key === "cash" && key === "cents" && separateAmount),
      ),
    }));
  });
  readonly selectedFields = computed(() =>
    this.options()
      .filter(({ key }) => this.fields().includes(key))
      .map(({ key }) => key),
  );
  readonly validation = computed(() => {
    if (this.invalidDates().size)
      return "Completa las fechas para aplicar el intervalo.";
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
  readonly comparison = computed(() => {
    const comparison = this.review();
    return comparison ? this.compareEntries(comparison.current, comparison.proposed) : [];
  });
  private queryRevision = 0;
  private readonly invalidDates = signal(new Set<"from" | "to">());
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
  private recoveryFocus = "";
  private recoveryScroll = 0;

  constructor() {
    this.ref
      .keydownEvents()
      .pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event.key !== "Escape" || event.defaultPrevented || this.busy())
          return;
        event.preventDefault();
        if (this.recovery() && this.review() && !this.committed()) this.changeFields();
        else if (this.recovery() && !this.committed()) this.leaveRecovery();
        else this.ref.close();
      });
    this.destroy.onDestroy(() => {
      clearTimeout(this.timer);
      this.queryRevision++;
    });
    void this.load(this.query());
  }

  changes(item: Audit) {
    const boxes = this.store.book()?.boxes ?? [];
    return historyChanges(
      item,
      (id) => boxes.find((box) => box.id === id)?.name ?? id,
    );
  }

  private compareEntries(current: Entry, proposed: Entry) {
    return this.changes({
      id: 0,
      entry_id: current.id,
      occurred_at: "",
      action: "edición",
      before_json: JSON.stringify(current),
      after_json: JSON.stringify(proposed),
    });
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

  changeDate(key: "from" | "to", input: HTMLInputElement) {
    this.invalidDates.update((dates) => {
      const next = new Set(dates);
      if (input.validity.badInput) next.add(key);
      else next.delete(key);
      return next;
    });
    this.filters.update((filters) => ({ ...filters, [key]: input.value }));
    this.queueFilter();
  }

  clearFilters() {
    this.invalidDates.set(new Set());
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

  canRecover(item: Audit, side: HistorySide) {
    return (
      !!this.page().current &&
      !this.page().current?.voided &&
      ["creación", "edición", "recuperación de valores"].includes(
        item.action,
      ) &&
      !!entrySnapshot(item, side)
    );
  }

  chooseVersion(item: Audit, side: HistorySide) {
    const historical = entrySnapshot(item, side);
    if (!historical || !this.canRecover(item, side)) return;
    this.recoveryScroll = this.content()?.scrollTop ?? 0;
    this.recoveryFocus = `#audit-restore-${item.id}-${side}`;
    this.recovery.set({ item, side, historical });
    this.fields.set([]);
    this.review.set(null);
    this.recoveryError.set("");
    this.focus("#history-title", 0);
  }

  leaveRecovery() {
    if (this.busy() || this.committed()) return;
    this.recovery.set(null);
    this.review.set(null);
    this.recoveryError.set("");
    this.focus(this.recoveryFocus, this.recoveryScroll);
  }

  selectField(field: HistoryField, checked: boolean) {
    if (this.busy()) return;
    this.fields.update((fields) =>
      checked ? [...fields, field] : fields.filter((key) => key !== field),
    );
    this.review.set(null);
    this.recoveryError.set("");
  }

  changeFields() {
    if (this.busy() || this.committed()) return;
    const first = this.selectedFields()[0];
    this.review.set(null);
    this.recoveryError.set("");
    this.focus(first ? `#audit-field-${first} input` : ".audit-fields input");
  }

  private selection(): HistoryRecoverySelection | null {
    const source = this.recovery();
    const fields = this.selectedFields();
    if (!source?.item.entry_id || !fields.length) return null;
    return {
      entry_id: source.item.entry_id,
      event_id: source.item.id,
      side: source.side,
      fields,
    };
  }

  async preview() {
    const selection = this.selection();
    if (!selection || this.busy()) return;
    this.busy.set(true);
    this.recoveryError.set("");
    try {
      const review = await api.previewHistoryRecovery(selection);
      if (this.destroy.destroyed) return;
      this.review.set(review);
      this.focus("#audit-preview-title");
    } catch (error) {
      if (this.destroy.destroyed) return;
      this.recoveryError.set(errorText(error));
      this.focusRecoveryError();
    } finally {
      this.busy.set(false);
    }
  }

  async confirm() {
    const selection = this.selection();
    const preview = this.review()?.preview;
    if (!selection || !preview || this.busy() || this.committed() || this.licensing.readOnly()) return;
    this.busy.set(true);
    this.recoveryError.set("");
    try {
      await this.store.mutate({
        type: "recover_history",
        request: { selection, preview },
      });
      if (!this.destroy.destroyed) await this.recovered(selection.entry_id);
    } catch (error) {
      if (this.destroy.destroyed) return;
      if (error instanceof SavedRefreshError) {
        this.committed.set(true);
        this.focus("#audit-refresh");
      } else if (errorCode(error).startsWith("LICENSE_")) {
        this.recoveryError.set(errorText(error));
        this.focusRecoveryError();
        void this.licensing.load();
      } else {
        this.review.set(null);
        this.recoveryError.set(errorText(error));
        if (this.applied()) {
          await this.load(this.query(), { preserveScroll: true });
          this.fields.set(this.selectedFields());
        }
        this.focusRecoveryError();
      }
    } finally {
      this.busy.set(false);
    }
  }

  async refreshBook() {
    const id = this.scope();
    if (!id || !this.committed() || this.busy()) return;
    this.busy.set(true);
    this.recoveryError.set("");
    try {
      const refreshed = await this.store.refresh();
      if (this.destroy.destroyed) return;
      if (refreshed === "applied") await this.recovered(id);
      else
        this.recoveryError.set(
          "No se ha podido actualizar el libro. Vuelve a intentarlo.",
        );
    } finally {
      this.busy.set(false);
    }
  }

  private async recovered(id: string) {
    this.committed.set(false);
    this.recovery.set(null);
    this.review.set(null);
    this.fields.set([]);
    this.store.highlight(id);
    this.notice.set(
      "Valores recuperados. El cambio está registrado en el historial.",
    );
    await this.load(this.query());
    this.focus("#history-title", 0);
  }

  private focusRecoveryError() {
    const field = this.fieldError()?.field;
    this.focus(field ? `#audit-field-${field} input` : "#audit-recovery-error");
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
