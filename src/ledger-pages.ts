import { signal } from "@angular/core";
import { api } from "./api";
import { errorCode, errorText } from "./ipc-error";
import type { LedgerOpen, LedgerPage, LedgerTarget } from "./types";

export class LedgerPages {
  readonly page = signal<LedgerPage | null>(null);
  readonly loading = signal(false);
  readonly error = signal("");
  readonly count = signal<number | null>(null);
  private generation = 0;
  private readonly cachedPages = new Map<number, LedgerPage>();

  reset(opened?: LedgerOpen) {
    ++this.generation;
    this.cachedPages.clear();
    this.page.set(opened?.page ?? null);
    this.count.set(opened?.movement_count ?? null);
    this.loading.set(false);
    this.error.set("");
    if (opened) this.rememberPage(opened.page);
  }

  private rememberPage(page: LedgerPage) {
    this.cachedPages.delete(page.cursor.page);
    this.cachedPages.set(
      page.cursor.page,
      page.focus_id ? { ...page, focus_id: undefined } : page,
    );
    if (this.cachedPages.size > 6) {
      const first = this.cachedPages.keys().next();
      if (!first.done) this.cachedPages.delete(first.value);
    }
  }

  async read(
    target: LedgerTarget,
    isCurrent: () => boolean,
    onStale: () => Promise<unknown>,
    onOutsideQuery?: () => void,
  ): Promise<LedgerPage | null> {
    const current = this.page();
    if (
      !current ||
      ("cursor" in target && target.cursor.view !== current.cursor.view)
    )
      return null;
    const id = ++this.generation;
    this.error.set("");
    this.loading.set(true);
    try {
      const next =
        target.type === "next"
          ? target.cursor.page + 1
          : target.type === "previous"
            ? target.cursor.page - 1
            : null;
      const page =
        (next === null ? undefined : this.cachedPages.get(next)) ??
        (await api.ledgerPage(current.cursor.view, target));
      if (id !== this.generation || !isCurrent()) return null;
      this.rememberPage(page);
      this.page.set(page);
      return page;
    } catch (error) {
      if (id === this.generation && isCurrent()) {
        const code = errorCode(error);
        if (code === "LEDGER_STALE") {
          await onStale();
          return null;
        }
        if (code === "LEDGER_OUTSIDE_QUERY" && onOutsideQuery) {
          onOutsideQuery();
          return null;
        }
        this.error.set(errorText(error));
      }
      return null;
    } finally {
      if (id === this.generation) this.loading.set(false);
    }
  }
}
