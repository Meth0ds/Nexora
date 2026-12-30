import { computed, signal, type Signal } from "@angular/core";
import { api } from "./api";
import { errorText } from "./ipc-error";
import { sameDaySelectionTotals } from "./selection-totals";
import type {
  EntryView,
  LedgerPage,
  LedgerSelection,
  LedgerSelectionChange,
} from "./types";

export class BookSelection {
  private revision = 0;
  private readonly queued = signal(0);
  readonly pending = computed(() => this.queued() > 0);
  private inspectionQueued = false;
  constructor(
    private readonly page: Signal<LedgerPage | null>,
    private readonly visibleById: Signal<ReadonlyMap<string, EntryView>>,
    private readonly reportError: (message: string) => void,
  ) {}

  readonly selected = signal(new Set<string>());
  readonly nativeSelection = signal<LedgerSelection | null>(null);
  readonly selectedCount = computed(() =>
    this.page() ? (this.nativeSelection()?.total ?? 0) : this.selected().size,
  );
  readonly selectedOutsideCount = computed(() =>
    this.page()
      ? (this.nativeSelection()?.outside ?? 0)
      : this.selectedOutside().size,
  );
  private readonly markedRows = computed(
    () => new Set(this.nativeSelection()?.marked ?? []),
  );
  isSelected = (id: string) =>
    this.page() ? this.markedRows().has(id) : this.selected().has(id);
  private readonly selection = computed(() => {
    const outside = new Set<string>();
    const byDay = new Map<string, number>();
    const selected = this.selected();
    if (selected.size) {
      const entries = this.visibleById();
      for (const id of selected) {
        const date = entries.get(id)?.date;
        if (date === undefined) outside.add(id);
        else byDay.set(date, (byDay.get(date) ?? 0) + 1);
      }
    }
    return { outside, byDay };
  });
  readonly selectedOutside = computed<ReadonlySet<string>>(
    () => this.selection().outside,
  );
  readonly selectedByDay = computed<ReadonlyMap<string, number>>(() =>
    this.page()
      ? new Map(Object.entries(this.nativeSelection()?.by_day ?? {}))
      : this.selection().byDay,
  );
  readonly selectedDayTotals = computed(() => {
    if (this.page()) {
      const totals = this.nativeSelection()?.totals;
      return totals
        ? {
            income: BigInt(totals.income),
            outgoing: BigInt(totals.outgoing),
            net: BigInt(totals.net),
          }
        : null;
    }
    const selected = this.selected();
    return selected.size < 2
      ? null
      : sameDaySelectionTotals(selected, this.visibleById());
  });
  async toggle(id: string, onError?: (message: string) => void) {
    if (this.page()) {
      return this.updateNativeSelection({ type: "toggle", id }, onError);
    }
    this.selected.update((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  /** Marks or clears consecutive rows as one change: all of them or none. */
  async selectRun(ids: string[], selected: boolean) {
    if (this.page())
      return this.updateNativeSelection({ type: "run", ids, selected });
    this.selected.update((old) => {
      const next = new Set(old);
      for (const id of ids) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }
  async selectDay(entries: readonly EntryView[], day?: string) {
    if (this.page() && day) {
      return this.updateNativeSelection({ type: "day", date: day });
    }
    this.selected.update((old) => {
      const next = new Set(old);
      const all = entries.every((entry) => next.has(entry.id));
      for (const { id } of entries) {
        if (all) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }
  clearSelection() {
    if (this.page()) void this.updateNativeSelection({ type: "clear" });
    else this.selected.set(new Set());
  }
  private selectionWork: Promise<void | string> = Promise.resolve();
  private updateNativeSelection(
    change: LedgerSelectionChange,
    onError = this.reportError,
  ) {
    const session = this.revision;
    const requested = this.page();
    const inspect = change.type === "inspect";
    this.queued.update((count) => count + 1);
    const run = async () => {
      if (session !== this.revision) return;
      // A day is defined by the filters in effect at click time. An inspection
      // only needs the most recent page, even after several navigations.
      if (inspect) this.inspectionQueued = false;
      const current = inspect ? this.page() : requested;
      if (!current) return;
      this.reportError("");
      try {
        const selection = await api.updateLedgerSelection(
          current.cursor.view,
          change,
          current.entries.map(({ id }) => id),
        );
        if (session !== this.revision) return;
        if (this.page() === current) this.nativeSelection.set(selection);
        else this.inspectPage();
      } catch (error) {
        if (
          session !== this.revision ||
          this.page()?.cursor.view !== current.cursor.view
        )
          return;
        const message =
          errorText(error) || "No se ha podido actualizar la selección.";
        onError(message);
        return message;
      }
    };
    this.selectionWork = this.selectionWork.then(run).finally(() => {
      if (session === this.revision) this.queued.update((count) => count - 1);
    });
    return this.selectionWork;
  }

  reset() {
    ++this.revision;
    this.queued.set(0);
    this.inspectionQueued = false;
    this.selected.set(new Set());
    this.nativeSelection.set(null);
    this.selectionWork = Promise.resolve();
  }

  inspectPage() {
    if (
      this.inspectionQueued ||
      !this.page() ||
      (!this.pending() && !this.nativeSelection()?.total)
    )
      return;
    this.inspectionQueued = true;
    void this.updateNativeSelection({ type: "inspect" });
  }
}
