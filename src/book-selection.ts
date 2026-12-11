import { computed, signal, type Signal } from "@angular/core";
import { api } from "./api";
import { errorText } from "./ipc-error";
import { sameDaySelectionTotals } from "./selection-totals";
import type { EntryView, LedgerPage, LedgerSelection, LedgerSelectionChange } from "./types";

export class BookSelection {
  private revision = 0;
  private queued = 0;
  constructor(
    private readonly page: Signal<LedgerPage | null>,
    private readonly visibleById: Signal<ReadonlyMap<string, EntryView>>,
    private readonly reportError: (message: string) => void,
  ) {}

  readonly selected = signal(new Set<string>());
  readonly nativeSelection = signal<LedgerSelection | null>(null);
  readonly selectedCount = computed(() => this.page() ? this.nativeSelection()?.total ?? 0 : this.selected().size);
  readonly selectedOutsideCount = computed(() => this.page() ? this.nativeSelection()?.outside ?? 0 : this.selectedOutside().size);
  private readonly markedRows = computed(() => new Set(this.nativeSelection()?.marked ?? []));
  isSelected = (id: string) => this.page() ? this.markedRows().has(id) : this.selected().has(id);
  readonly selectingDay = signal(false);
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
  readonly selectedOutside = computed<ReadonlySet<string>>(() => this.selection().outside);
  readonly selectedByDay = computed<ReadonlyMap<string, number>>(() => this.page()
    ? new Map(Object.entries(this.nativeSelection()?.by_day ?? {})) : this.selection().byDay);
  readonly selectedDayTotals = computed(() => {
    if (this.page()) {
      const totals = this.nativeSelection()?.totals;
      return totals ? { income: BigInt(totals.income), outgoing: BigInt(totals.outgoing), net: BigInt(totals.net) } : null;
    }
    const selected = this.selected();
    return selected.size < 2 ? null : sameDaySelectionTotals(selected, this.visibleById());
  });
  async toggle(id: string) {
    if (this.page()) {
      await this.updateNativeSelection({ type: "toggle", id });
      return;
    }
    this.selected.update((old) => {
      const next = new Set(old);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }
  async selectDay(entries: readonly EntryView[], day?: string) {
    if (this.page() && day) {
      await this.updateNativeSelection({ type: "day", date: day });
      return;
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
  private selectionWork: Promise<void> = Promise.resolve();
  private updateNativeSelection(change: LedgerSelectionChange): Promise<void> {
    const session = this.revision;
    const run = async () => {
      const current = this.page();
      if (!current || session !== this.revision) return;
      this.selectingDay.set(true);
      this.reportError("");
      try {
        const selection = await api.updateLedgerSelection(current.cursor.view, change, current.entries.map(({ id }) => id));
        if (session !== this.revision) return;
        const latest = this.page();
        if (latest?.cursor.view === current.cursor.view) {
          this.nativeSelection.set(selection);
          if (latest !== current) void this.updateNativeSelection({ type: "inspect" });
        }
      } catch (error) {
        if (session === this.revision && this.page()?.cursor.view === current.cursor.view)
          this.reportError(errorText(error));
      } finally {
        if (session === this.revision) this.selectingDay.set(false);
      }
    };
    ++this.queued;
    this.selectionWork = this.selectionWork.then(run).finally(() => {
      if (session === this.revision) --this.queued;
    });
    return this.selectionWork;
  }
  reset() {
    ++this.revision;
    this.queued = 0;
    this.selected.set(new Set());
    this.nativeSelection.set(null);
    this.selectingDay.set(false);
    this.selectionWork = Promise.resolve();
  }

  inspectPage() {
    if (this.queued || this.nativeSelection()?.total) void this.updateNativeSelection({ type: "inspect" });
  }
}
