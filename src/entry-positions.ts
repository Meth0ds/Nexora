import { DestroyRef, inject, signal } from "@angular/core";
import { FormControl } from "@angular/forms";
import { api, currentBookSession } from "./api";
import { BookService, emptyQuery, hasMovementFilters } from "./book.service";
import { errorText } from "./ipc-error";
import { isBookDate } from "./money";
import type { EntryView } from "./types";

export class EntryPositions {
  private readonly destroy = inject(DestroyRef);
  readonly positionSearch = new FormControl("", { nonNullable: true });

  constructor(
    private readonly store: BookService,
    private readonly date: () => string,
    private readonly position: () => string,
    private readonly editingId?: string,
  ) {}

  positionsExpanded = false;
  readonly sameDay = signal<EntryView[]>([]);
  readonly positionsLoading = signal(false);
  readonly positionError = signal("");
  private positionRequest = 0;

  async loadPositions() {
    const request = ++this.positionRequest;
    const session = currentBookSession();
    const isCurrent = () =>
      !this.destroy.destroyed &&
      request === this.positionRequest &&
      session === currentBookSession();
    const date = this.date();
    this.sameDay.set([]);
    this.positionError.set("");
    this.positionsLoading.set(false);
    if (!this.positionsExpanded || !isBookDate(date)) return;
    const current = this.store.book();
    if (!current) return;
    const q = current.query;
    const completeDay =
      !this.store.ledgerPage() &&
      !hasMovementFilters(q) &&
      (!q.from || q.from <= date) &&
      (!q.to || date <= q.to);
    try {
      this.positionsLoading.set(!completeDay);
      const source = completeDay
        ? current
        : await api.book({ ...emptyQuery(), from: date, to: date });
      if (isCurrent()) {
        this.sameDay.set(
          source.entries.filter(
            (e) => e.date === date && !e.voided && e.id !== this.editingId,
          ),
        );
      }
    } catch (error) {
      if (isCurrent()) this.positionError.set(errorText(error));
    } finally {
      if (isCurrent()) this.positionsLoading.set(false);
    }
  }
  positionOptions() {
    const entries = this.sameDay();
    if (entries.length <= 200) return entries;
    const query = this.positionSearch.value.trim().toLocaleLowerCase("es");
    const selected = this.position().split(":")[1];
    const matches = entries
      .filter(
        (e) =>
          !query ||
          `${e.position} ${e.concept}`.toLocaleLowerCase("es").includes(query),
      )
      .slice(0, 100);
    const anchor = entries.find((e) => e.id === selected);
    if (anchor && !matches.some((e) => e.id === anchor.id))
      matches.push(anchor);
    return matches;
  }
}
