import { readPreferences, lastChoice } from "./device-preferences";
import type { SavedQueryResult } from "./book-workflows";
import { Injectable, computed, signal } from "@angular/core";
import { api, call } from "./api";
import { BookReadQueue, type BookReadResult } from "./book-read-queue";
export type { BookReadResult } from "./book-read-queue";
import { monthRange, today } from "./money";
import { BookSelection } from "./book-selection";
import { LedgerPages } from "./ledger-pages";
import type {
  Action,
  BackupHealth,
  Book,
  Entry,
  EntryView,
  LedgerOpen,
  LedgerPage,
  LedgerTarget,
  Query,
} from "./types";
import { errorCode, errorText, writeCommitted } from "./ipc-error";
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
  category_group: false,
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
const EMPTY_ENTRIES: readonly EntryView[] = [];

@Injectable({ providedIn: "root" })
export class BookService {
  readonly book = signal<Book | null>(null);
  readonly visibleEntries = computed(
    () => this.ledgerPage()?.entries ?? this.book()?.entries ?? EMPTY_ENTRIES,
  );
  private readonly pages = new LedgerPages();
  readonly ledgerPage = this.pages.page.asReadonly();
  readonly ledgerPageLoading = this.pages.loading.asReadonly();
  readonly ledgerPageError = this.pages.error.asReadonly();
  readonly movementCount = computed(
    () => this.pages.count() ?? this.visibleEntries().length,
  );
  private readonly boxes = computed(() => this.book()?.boxes);
  private readonly boxNames = computed(
    () => new Map(this.boxes()?.map(({ id, name }) => [id, name] as const)),
  );
  readonly boxName = (id: string) => this.boxNames().get(id) ?? id;

  readonly dayOrder = signal(readPreferences().dayOrder);
  readonly newest = computed(() => this.dayOrder() === "newest");
  readonly displayEntries = computed(() => {
    const rows = this.visibleEntries();
    if (this.ledgerPage() || !this.newest()) return rows;
    return [...rows].sort((a, b) => b.date.localeCompare(a.date));
  });
  private readonly bookDays = computed(() => this.book()?.days);
  readonly days = computed(() =>
    [...(this.bookDays() ?? [])].sort((a, b) =>
      this.newest()
        ? b.date.localeCompare(a.date)
        : a.date.localeCompare(b.date),
    ),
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
  private readonly visibleById = computed(() => {
    const entries = new Map<string, EntryView>();
    for (const entry of this.visibleEntries()) entries.set(entry.id, entry);
    return entries;
  });
  private readonly selection = new BookSelection(
    this.ledgerPage,
    this.visibleById,
    (message) => this.pages.error.set(message),
  );
  readonly selected = this.selection.selected;
  readonly nativeSelection = this.selection.nativeSelection;
  readonly selectedCount = this.selection.selectedCount;
  readonly selectedOutsideCount = this.selection.selectedOutsideCount;
  readonly selectedOutside = this.selection.selectedOutside;
  readonly selectedByDay = this.selection.selectedByDay;
  readonly selectedDayTotals = this.selection.selectedDayTotals;
  readonly selectionPending = this.selection.pending;
  readonly isSelected = this.selection.isSelected;
  readonly highlighted = signal("");
  readonly densityTemporary = signal(false);
  readonly density = signal(this.readDensity());
  readonly filtered = computed(() => {
    const q = this.query();
    return hasMovementFilters(q) || q.include_voided;
  });
  private sessionRevision = 0;
  private requestedOrder = this.dayOrder();
  async orderDays(order: "newest" | "oldest") {
    this.requestedOrder = order;
    if (!this.ledgerPage()) {
      this.dayOrder.set(order);
      return true;
    }
    const result = await this.refresh();
    if (result === "failed") this.requestedOrder = this.dayOrder();
    return result === "applied";
  }
  private readonly reads = new BookReadQueue({
    newest: () => this.requestedOrder === "newest",
    apply: (book, query) => {
      this.applyRead(book);
      this.refreshRequired.set(false);
      this.query.set(query);
    },
    loading: (loading) => this.loading.set(loading),
    error: (message) => this.error.set(message),
  });
  private highlightTimer?: ReturnType<typeof setTimeout>;
  clearSession() {
    ++this.sessionRevision;
    this.reads.discard();
    clearTimeout(this.highlightTimer);
    this.book.set(null);
    this.pages.reset();
    const query = emptyQuery();
    this.query.set(query);
    this.requestedQuery.set(query);
    this.loading.set(false);
    this.saving.set(false);
    this.refreshRequired.set(false);
    this.backupRepairing.set(false);
    this.backupRetryError.set("");
    this.error.set("");
    this.selection.reset();
    this.highlighted.set("");
  }
  async load(patch?: Partial<Query>): Promise<boolean> {
    return (await this.loadResult(patch)) === "applied";
  }
  loadResult(patch?: Partial<Query>): Promise<BookReadResult> {
    if (!patch && !this.book() && !this.loading() && !this.error()) {
      const mode = readPreferences().startup;
      if (mode === "today") patch = { from: today(), to: today() };
      if (mode === "favorite" || mode === "last")
        return this.openPreferredQuery(mode);
    }
    const requested = patch
      ? { ...this.requestedQuery(), ...patch }
      : this.requestedQuery();
    this.requestedQuery.set(requested);
    return this.reads.request(requested);
  }
  private async openPreferredQuery(
    mode: "favorite" | "last",
  ): Promise<BookReadResult> {
    const result = await this.loadResult(emptyQuery());
    if (result !== "applied" || !this.book()?.settings) return result;
    const revision = this.reads.revision;
    const id = lastChoice(this.book()?.book_id, "query");
    if (mode === "last" && !id) return result;
    try {
      const saved = await call<SavedQueryResult[]>("saved_queries");
      if (revision !== this.reads.revision) return "superseded";
      const choice = saved.find((x) =>
        mode === "favorite" ? x.item.pinned : x.item.id === id,
      );
      if (choice && !choice.missing_boxes.length)
        return this.loadResult(choice.resolved);
    } catch {
      /* The current month remains usable when the saved query cannot be read. */
    }
    return result;
  }

  refresh(): Promise<BookReadResult> {
    return this.reads.refresh(this.requestedQuery);
  }

  private applyRead(book: Book | LedgerOpen): Book {
    this.dayOrder.set(this.requestedOrder);
    if ("summary" in book) {
      this.pages.reset(book);
      book = book.summary;
    } else {
      this.pages.reset();
    }
    this.book.set(book);
    this.selection.inspectPage();
    return book;
  }

  async readLedgerPage(
    target: LedgerTarget,
    onOutsideQuery?: () => void,
  ): Promise<LedgerPage | null> {
    if (this.loading() || this.saving() || this.refreshRequired()) return null;
    const revision = this.reads.revision;
    const page = await this.pages.read(
      target,
      () => revision === this.reads.revision,
      () => this.refresh(),
      onOutsideQuery,
    );
    if (page && this.ledgerPage() === page) this.selection.inspectPage();
    return page;
  }

  visibleMovement(id: string | undefined): EntryView | undefined {
    return id ? this.visibleById().get(id) : undefined;
  }

  async movementById(id: string): Promise<Entry | undefined> {
    const session = this.sessionRevision;
    const movement = this.ledgerPage()
      ? await api.ledgerEntry(id)
      : this.visibleMovement(id);
    return session === this.sessionRevision ? movement : undefined;
  }

  async movementLocation(
    id: string | undefined,
  ): Promise<"visible" | "in-query" | "outside" | "unknown"> {
    if (!id) return "unknown";
    if (this.visibleMovement(id)) return "visible";
    const view = this.ledgerPage()?.cursor.view;
    if (!view) return this.book() && !this.loading() ? "outside" : "unknown";
    const session = this.sessionRevision;
    const sameView = () =>
      session === this.sessionRevision &&
      this.ledgerPage()?.cursor.view === view;
    try {
      await api.ledgerPage(view, { type: "movement", id });
      return sameView() ? "in-query" : "unknown";
    } catch (error) {
      return sameView() && errorCode(error) === "LEDGER_OUTSIDE_QUERY"
        ? "outside"
        : "unknown";
    }
  }

  async completeEntry<T extends Entry>(entry: T): Promise<T> {
    if (!this.ledgerPage()) return entry;
    const full = await this.movementById(entry.id);
    if (!full) throw new Error("La sesión del libro ha cambiado.");
    return { ...entry, ...full };
  }
  async mutate(action: Action): Promise<Book> {
    if (this.refreshRequired())
      throw new Error("Actualiza el libro antes de registrar otro cambio.");
    if (this.saving())
      throw new Error("Espera a que termine la operación en curso.");
    const session = this.sessionRevision;
    this.saving.set(true);
    this.error.set("");
    this.reads.invalidate(); // invalidate reads started before this write
    this.loading.set(false);
    try {
      const requested = this.query();
      const readBook = this.ledgerPage()
        ? await api.mutateAndOpenLedger(
            action,
            requested,
            this.requestedOrder === "newest",
          )
        : await api.mutateAndRead(action, requested);
      if (session !== this.sessionRevision)
        throw new Error("La sesión del libro ha cambiado.");
      this.reads.invalidate();
      this.loading.set(false);
      this.error.set("");
      const book = this.applyRead(readBook);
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
        this.reads.invalidate(); // reads already in flight cannot clear the recovery barrier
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

  private replaceRequestedQuery(query: Query) {
    this.reads.discard();
    this.requestedQuery.set(query);
    this.loading.set(false);
    this.navigation.update((n) => n + 1);
    this.periodNavigation.update((n) => n + 1);
  }
  resetQueryForRestore() {
    ++this.sessionRevision;
    this.selection.reset();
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
  toggle(id: string, onError?: (message: string) => void) {
    return this.selection.toggle(id, onError);
  }
  selectRun(ids: string[], selected: boolean) {
    return this.selection.selectRun(ids, selected);
  }
  selectDay(entries: readonly EntryView[], day?: string) {
    return this.selection.selectDay(entries, day);
  }
  clearSelection() {
    this.selection.clearSelection();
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
      this.densityTemporary.set(false);
    } catch {
      this.densityTemporary.set(true);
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
