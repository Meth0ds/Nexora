import { Injectable, computed, signal } from "@angular/core";
import { api } from "./api";
import { monthRange } from "./money";
import type { Action, Book, EntryView, Query } from "./types";
import { errorText, writeCommitted } from "./ipc-error";
export { errorText } from "./ipc-error";

export function emptyQuery(): Query {
  return {
    ...monthRange(),
    text: "",
    boxes: [],
    kind: "",
    category: "",
    min_cents: "",
    max_cents: "",
    include_voided: false,
    show_empty: false,
  };
}
export class SavedRefreshError extends Error {
  constructor() {
    super(
      "El cambio se ha guardado, pero no se ha podido actualizar el libro. Actualiza la vista para continuar.",
    );
  }
}
@Injectable({ providedIn: "root" })
export class BookService {
  readonly book = signal<Book | null>(null);
  readonly days = computed(() =>
    [...(this.book()?.days ?? [])].sort((a, b) => a.date.localeCompare(b.date)),
  );
  readonly query = signal<Query>(emptyQuery());
  readonly requestedQuery = signal<Query>(emptyQuery());
  readonly navigation = signal(0);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly refreshRequired = signal(false);
  readonly error = signal("");
  readonly selected = signal(new Set<string>());
  readonly highlighted = signal("");
  readonly density = signal(
    localStorage.getItem("nexora.density") === "compact"
      ? "compact"
      : "comfortable",
  );
  readonly filtered = computed(() => {
    const q = this.query();
    return !!(
      q.text ||
      q.boxes.length ||
      q.kind ||
      q.category ||
      q.min_cents ||
      q.max_cents ||
      q.include_voided
    );
  });
  private revision = 0;
  private reading = false;
  private pendingRead?: {
    id: number;
    query: Query;
    finish: (ok: boolean) => void;
  };
  private highlightTimer?: ReturnType<typeof setTimeout>;
  load(patch?: Partial<Query>): Promise<boolean> {
    const requested = patch
      ? { ...this.requestedQuery(), ...patch }
      : this.requestedQuery();
    this.requestedQuery.set(requested);
    const id = ++this.revision;
    this.loading.set(true);
    this.error.set("");
    return new Promise<boolean>((finish) => {
      this.pendingRead?.finish(false);
      this.pendingRead = { id, query: requested, finish };
      void this.readNext();
    });
  }
  private async readNext() {
    if (this.reading || !this.pendingRead) return;
    const { id, query: requested, finish } = this.pendingRead;
    this.pendingRead = undefined;
    if (id !== this.revision) {
      finish(false);
      return;
    }
    this.reading = true;
    let applied = false;
    try {
      const book = await api.book(requested);
      if (id === this.revision) {
        this.book.set(book);
        this.refreshRequired.set(false);
        this.query.set(requested);
        applied = true;
      }
    } catch (e) {
      if (id === this.revision) this.error.set(errorText(e));
    } finally {
      if (id === this.revision) this.loading.set(false);
      this.reading = false;
      finish(applied);
      void this.readNext();
    }
  }
  async mutate(action: Action): Promise<Book> {
    if (this.refreshRequired())
      throw new Error("Actualiza el libro antes de registrar otro cambio.");
    if (this.saving())
      throw new Error("Espera a que termine la operación en curso.");
    this.saving.set(true);
    this.error.set("");
    ++this.revision; // invalidate reads started before this write
    this.loading.set(false);
    try {
      const requested = this.query();
      const book = await api.mutateAndRead(action, requested);
      ++this.revision;
      this.loading.set(false);
      this.book.set(book);
      this.query.set(requested);
      if (JSON.stringify(requested) !== JSON.stringify(this.requestedQuery()))
        await this.load();
      return book;
    } catch (e) {
      if (writeCommitted(e)) {
        ++this.revision; // reads already in flight cannot clear the recovery barrier
        this.loading.set(false);
        throw this.requireRefresh();
      }
      throw e;
    } finally {
      this.saving.set(false);
    }
  }
  requireRefresh() {
    this.refreshRequired.set(true);
    const saved = new SavedRefreshError();
    this.error.set(saved.message);
    return saved;
  }
  clearFilters() {
    return this.navigate({
      text: "",
      boxes: [],
      kind: "",
      category: "",
      min_cents: "",
      max_cents: "",
      include_voided: false,
    });
  }
  navigate(patch: Partial<Query>) {
    this.requestedQuery.set({ ...this.requestedQuery(), ...patch });
    this.navigation.update((n) => n + 1);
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
  setDensity(value: string) {
    this.density.set(value);
    localStorage.setItem("nexora.density", value);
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
