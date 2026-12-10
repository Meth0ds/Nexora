import { Injectable, computed, signal } from "@angular/core";
import { api } from "./api";
import { monthRange } from "./money";
import { sameDaySelectionTotals } from "./selection-totals";
import type { Action, BackupHealth, Book, EntryView, Query } from "./types";
import { errorText, writeCommitted } from "./ipc-error";
export { errorText } from "./ipc-error";

export function emptyQuery(): Query {
  return {
    ...monthRange(),
    ...resetMovementFilters,
    show_empty: false,
  };
}
export const resetMovementFilters = {
  text: "",
  boxes: [] as string[],
  attributed_box: "",
  kind: "",
  category: "",
  without_category: false,
  min_cents: "",
  max_cents: "",
  include_voided: false,
};
export function hasMovementFilters(query: Query): boolean {
  return Boolean(
    query.text ||
    query.boxes.length ||
    query.attributed_box ||
    query.kind ||
    query.category ||
    query.without_category ||
    query.min_cents ||
    query.max_cents,
  );
}
export class SavedRefreshError extends Error {
  constructor() {
    super(
      "El cambio se ha guardado, pero no se ha podido actualizar el libro. Actualiza la vista para continuar.",
    );
  }
}
export type BookReadResult = "applied" | "failed" | "superseded";

interface BookRead {
  id: number;
  query: Query;
  finish: (result: BookReadResult) => void;
}

@Injectable({ providedIn: "root" })
export class BookService {
  readonly book = signal<Book | null>(null);
  readonly days = computed(() =>
    [...(this.book()?.days ?? [])].sort((a, b) => a.date.localeCompare(b.date)),
  );
  readonly query = signal<Query>(emptyQuery());
  readonly requestedQuery = signal<Query>(this.query());
  readonly navigation = signal(0);
  readonly periodNavigation = signal(0);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly refreshRequired = signal(false);
  readonly backupRepairing = signal(false);
  readonly backupRetryError = signal("");
  readonly backupBlocked = computed(
    () => this.book()?.backup_health?.blocked ?? false,
  );
  readonly error = signal("");
  readonly selected = signal(new Set<string>());
  private readonly visibleEntries = computed(() =>
    new Map((this.book()?.entries ?? []).map((entry) => [entry.id, entry])),
  );
  private readonly selection = computed(() => {
    const outside = new Set<string>();
    const byDay = new Map<string, number>();
    const selected = this.selected();
    if (selected.size) {
      const entries = this.visibleEntries();
      for (const id of selected) {
        const date = entries.get(id)?.date;
        if (date === undefined) outside.add(id);
        else byDay.set(date, (byDay.get(date) ?? 0) + 1);
      }
    }
    return { outside, byDay };
  });
  readonly selectedOutside = computed<ReadonlySet<string>>(() => this.selection().outside);
  readonly selectedByDay = computed<ReadonlyMap<string, number>>(() => this.selection().byDay);
  readonly selectedDayTotals = computed(() => {
    const selected = this.selected();
    return selected.size < 2 ? null : sameDaySelectionTotals(selected, this.visibleEntries());
  });
  readonly highlighted = signal("");
  readonly density = signal(this.readDensity());
  readonly filtered = computed(() => {
    const q = this.query();
    return hasMovementFilters(q) || q.include_voided;
  });
  private revision = 0;
  private sessionRevision = 0;
  private readContext = 0;
  private activeRead?: BookRead;
  private pendingRead?: BookRead;
  private latestRead?: Promise<BookReadResult>;
  private highlightTimer?: ReturnType<typeof setTimeout>;
  clearSession() {
    ++this.sessionRevision;
    this.discardReads();
    clearTimeout(this.highlightTimer);
    this.book.set(null);
    const query = emptyQuery();
    this.query.set(query);
    this.requestedQuery.set(query);
    this.loading.set(false);
    this.saving.set(false);
    this.refreshRequired.set(false);
    this.backupRepairing.set(false);
    this.backupRetryError.set("");
    this.error.set("");
    this.selected.set(new Set());
    this.highlighted.set("");
  }
  async load(patch?: Partial<Query>): Promise<boolean> {
    return (await this.loadResult(patch)) === "applied";
  }
  loadResult(patch?: Partial<Query>): Promise<BookReadResult> {
    const requested = patch
      ? { ...this.requestedQuery(), ...patch }
      : this.requestedQuery();
    this.requestedQuery.set(requested);
    const id = ++this.revision;
    this.loading.set(true);
    this.error.set("");
    const read = new Promise<BookReadResult>((finish) => {
      this.pendingRead?.finish("superseded");
      this.pendingRead = { id, query: requested, finish };
    });
    this.latestRead = read;
    void this.readNext();
    return read;
  }
  async refresh(): Promise<BookReadResult> {
    const context = this.readContext;
    let read = this.loadResult();
    let result = await read;
    while (
      result === "superseded" &&
      context === this.readContext &&
      this.latestRead &&
      this.latestRead !== read
    ) {
      read = this.latestRead;
      result = await read;
    }
    return context === this.readContext ? result : "superseded";
  }
  private async readNext() {
    const read = this.pendingRead;
    if (this.activeRead || !read) return;
    const { id, query: requested, finish } = read;
    this.pendingRead = undefined;
    if (id !== this.revision) {
      finish("superseded");
      return;
    }
    this.activeRead = read;
    let result: BookReadResult = "superseded";
    try {
      const book = await api.book(requested);
      if (id === this.revision) {
        this.book.set(book);
        this.refreshRequired.set(false);
        this.query.set(requested);
        result = "applied";
      }
    } catch (e) {
      if (id === this.revision) {
        this.error.set(errorText(e));
        result = "failed";
      }
    } finally {
      if (id === this.revision) this.loading.set(false);
      finish(result);
      if (this.activeRead === read) {
        this.activeRead = undefined;
        void this.readNext();
      }
    }
  }
  async mutate(action: Action): Promise<Book> {
    if (this.refreshRequired())
      throw new Error("Actualiza el libro antes de registrar otro cambio.");
    if (this.saving())
      throw new Error("Espera a que termine la operación en curso.");
    const session = this.sessionRevision;
    this.saving.set(true);
    this.error.set("");
    ++this.revision; // invalidate reads started before this write
    this.loading.set(false);
    try {
      const requested = this.query();
      const book = await api.mutateAndRead(action, requested);
      if (session !== this.sessionRevision)
        throw new Error("La sesión del libro ha cambiado.");
      ++this.revision;
      this.loading.set(false);
      this.error.set("");
      this.book.set(book);
      const latest = this.requestedQuery();
      if (JSON.stringify(requested) === JSON.stringify(latest)) {
        this.query.set(latest);
      } else {
        this.query.set(requested);
        await this.refresh();
      }
      if (session !== this.sessionRevision)
        throw new Error("La sesión del libro ha cambiado.");
      return book;
    } catch (e) {
      if (session !== this.sessionRevision) throw e;
      if (writeCommitted(e)) {
        ++this.revision; // reads already in flight cannot clear the recovery barrier
        this.loading.set(false);
        throw this.requireRefresh();
      }
      if (
        !this.loading() &&
        JSON.stringify(this.query()) !== JSON.stringify(this.requestedQuery())
      )
        void this.load();
      throw e;
    } finally {
      if (session === this.sessionRevision) this.saving.set(false);
    }
  }
  requireRefresh() {
    this.refreshRequired.set(true);
    const saved = new SavedRefreshError();
    this.error.set(saved.message);
    return saved;
  }
  applyBackupHealth(health: BackupHealth) {
    this.book.update((book) =>
      book?.backup_health?.revision === health.revision
        ? { ...book, backup_health: health }
        : book,
    );
    if (!health.blocked && health.local_current && health.external_current)
      this.backupRetryError.set("");
  }
  async retryBackup() {
    if (this.backupRepairing()) return;
    const session = this.sessionRevision;
    this.backupRepairing.set(true);
    this.backupRetryError.set("");
    try {
      const health = await api.retryBackup();
      if (session !== this.sessionRevision) return;
      if (health) this.applyBackupHealth(health);
      if (health?.revision !== this.book()?.backup_health?.revision)
        await this.refresh();
    } catch (error) {
      if (session === this.sessionRevision)
        this.backupRetryError.set(errorText(error));
    } finally {
      if (session === this.sessionRevision) this.backupRepairing.set(false);
    }
  }
  clearFilters() {
    return this.navigate(resetMovementFilters);
  }

  private discardReads() {
    ++this.revision;
    ++this.readContext;
    this.activeRead?.finish("superseded");
    this.activeRead = undefined;
    this.pendingRead?.finish("superseded");
    this.pendingRead = undefined;
    this.latestRead = undefined;
  }
  private replaceRequestedQuery(query: Query) {
    this.discardReads();
    this.requestedQuery.set(query);
    this.loading.set(false);
    this.navigation.update((n) => n + 1);
    this.periodNavigation.update((n) => n + 1);
  }
  resetQueryForRestore() {
    ++this.sessionRevision;
    this.replaceRequestedQuery(emptyQuery());
    this.saving.set(false);
    this.backupRepairing.set(false);
    this.backupRetryError.set("");
    clearTimeout(this.highlightTimer);
    this.highlighted.set("");
  }
  cancelQueryChange() {
    this.replaceRequestedQuery(this.query());
    this.error.set("");
  }
  navigate(patch: Partial<Query>) {
    this.requestedQuery.set({ ...this.requestedQuery(), ...patch });
    this.navigation.update((n) => n + 1);
    if (patch.from !== undefined || patch.to !== undefined)
      this.periodNavigation.update((n) => n + 1);
    return this.load();
  }
  toggle(id: string) {
    this.selected.update((old) => {
      const next = new Set(old);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }
  selectDay(entries: EntryView[]) {
    this.selected.update((old) => {
      const next = new Set(old);
      const all = entries.every((e) => next.has(e.id));
      entries.forEach((e) => (all ? next.delete(e.id) : next.add(e.id)));
      return next;
    });
  }
  private readDensity() {
    try {
      if (localStorage.getItem("nexora.density") === "compact")
        return "compact";
    } catch {
      // Preferences are optional when the webview has disabled storage.
    }
    return "comfortable";
  }
  setDensity(value: string) {
    this.density.set(value);
    try {
      localStorage.setItem("nexora.density", value);
    } catch {
      // Keep the preference for the current session.
    }
  }
  highlight(id: string, reveal = false) {
    clearTimeout(this.highlightTimer);
    this.highlighted.set(id);
    this.highlightTimer = setTimeout(() => this.highlighted.set(""), 1600);
    if (reveal)
      setTimeout(
        () =>
          document.getElementById("entry-" + id)?.scrollIntoView({
            block: "nearest",
            behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
              ? "instant"
              : "smooth",
          }),
        50,
      );
  }
}
