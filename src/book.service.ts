import { Injectable, computed, signal } from "@angular/core";
import { api } from "./api";
import { monthRange } from "./money";
import type { Action, Book, EntryView, Query } from "./types";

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
export function errorText(error: unknown): string {
  return String(error).replace(/^Error: /, "");
}
@Injectable({ providedIn: "root" })
export class BookService {
  readonly book = signal<Book | null>(null);
  readonly query = signal<Query>(emptyQuery());
  readonly loading = signal(false);
  readonly saving = signal(false);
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
  private highlightTimer?: ReturnType<typeof setTimeout>;
  async load(patch?: Partial<Query>) {
    if (patch) this.query.update((q) => ({ ...q, ...patch }));
    const id = ++this.revision;
    this.loading.set(true);
    this.error.set("");
    try {
      const book = await api.book(this.query());
      if (id === this.revision) this.book.set(book);
    } catch (e) {
      if (id === this.revision) this.error.set(errorText(e));
    } finally {
      if (id === this.revision) this.loading.set(false);
    }
  }
  async mutate(action: Action): Promise<Book> {
    if (this.saving())
      throw new Error("Espera a que termine la operación en curso.");
    this.saving.set(true);
    ++this.revision; // invalidate reads started before this write
    try {
      const requested = this.query();
      const book = await api.mutateAndRead(action, requested);
      ++this.revision;
      if (requested === this.query()) this.book.set(book);
      else await this.load();
      return book;
    } finally {
      this.saving.set(false);
      this.loading.set(false);
    }
  }
  clearFilters() {
    return this.load({
      text: "",
      boxes: [],
      kind: "",
      category: "",
      min_cents: "",
      max_cents: "",
      include_voided: false,
    });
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
  highlight(id: string) {
    clearTimeout(this.highlightTimer);
    this.highlighted.set(id);
    this.highlightTimer = setTimeout(() => this.highlighted.set(""), 2400);
    setTimeout(
      () =>
        document
          .getElementById("entry-" + id)
          ?.scrollIntoView({
            block: "nearest",
            behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
              ? "instant"
              : "smooth",
          }),
      50,
    );
  }
}
