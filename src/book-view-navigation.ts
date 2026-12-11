import { afterNextRender, computed, DestroyRef, effect, inject, Injector, signal, untracked } from "@angular/core";
import { BookService, emptyQuery } from "./book.service";
import type { LedgerComponent } from "./ledger.component";
import { isBookDate, shiftBookDay, today } from "./money";
import type { Query } from "./types";

type BookViewMode = "movements" | "summary" | "day";
interface ViewNavigation {
  mode: BookViewMode;
  query: Query;
  reveal?: string;
}

export class BookViewNavigation {
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly appliedMode = signal<BookViewMode>("movements");
  private readonly viewNavigation = signal<ViewNavigation | null>(null);
  private overviewQuery: Query | null = null;
  private overviewAnchor: ReturnType<LedgerComponent["captureAnchor"]> | null = null;
  private overviewScroll = { page: 0, surface: 0 };
  private dailyQuery: Query | null = null;
  readonly viewMode = computed(() => {
    const navigation = this.viewNavigation();
    return navigation?.query === this.store.query() ? navigation.mode : this.appliedMode();
  });
  readonly summary = computed(() => this.viewMode() === "summary");
  readonly dayMode = computed(() => this.viewMode() === "day");
  readonly viewPending = computed(() => {
    const navigation = this.viewNavigation();
    return navigation && navigation.query !== this.store.query() ? navigation : null;
  });
  readonly openingDate = computed(() => this.store.book()?.settings?.opening_date ?? today());
  readonly queryUnconfirmed = computed(() =>
    !!this.viewPending() || (this.dayMode() && this.store.requestedQuery() !== this.store.query())
  );

  constructor(
    private readonly store: BookService,
    private readonly ledger: () => LedgerComponent | undefined,
    private readonly surface: () => HTMLElement | undefined,
    private readonly dayFilters: () => Partial<Query> | null | undefined,
    private readonly reveal: (date: string, id: string) => void,
  ) {
    effect(() => {
      const navigation = this.viewNavigation();
      if (navigation?.query === this.store.query())
        untracked(() => this.finishViewNavigation(navigation));
    });
  }

  showMovements() {
    if (!this.dayMode()) this.appliedMode.set("movements");
  }

  chooseView(mode: BookViewMode) {
    if (this.store.saving() || this.store.refreshRequired()) return;
    const current = this.viewMode();
    const pending = this.viewPending();
    if (mode === current && !pending) return;
    if (mode === "day") {
      const date = current === "day"
        ? this.store.query().from
        : this.dailyQuery?.from ?? today();
      void this.openDay(date, current === "day");
      return;
    }
    if (current === "day") {
      this.dailyQuery = this.store.query();
      void this.navigateView(mode, this.overviewQuery ?? emptyQuery());
      return;
    }
    if (pending) {
      void this.navigateView(mode, this.store.query());
      return;
    }
    this.appliedMode.set(mode);
  }

  stepDay(delta: -1 | 1) {
    const pending = this.viewPending();
    const date = shiftBookDay(pending?.mode === "day" ? pending.query.from : this.store.query().from, delta);
    if (date && date >= this.openingDate()) void this.openDay(date);
  }

  openDay(date: string, keepAppliedFilters = false) {
    if (this.store.saving() || this.store.refreshRequired() || !isBookDate(date)) return;
    const current = this.viewMode();
    const applied = this.store.query();
    if (current !== "day" && this.viewPending()?.mode !== "day") {
      this.overviewQuery = applied;
      this.overviewAnchor = this.ledger()?.captureAnchor() ?? null;
      this.overviewScroll = {
        page: window.scrollY,
        surface: this.surface()?.scrollTop ?? 0,
      };
    }
    const pending = this.viewPending();
    const returningToOverview = pending && pending.mode !== "day";
    const base = current === "day"
      ? (keepAppliedFilters || returningToOverview ? applied : this.store.requestedQuery())
      : this.dailyQuery ?? emptyQuery();
    const day = date < this.openingDate() ? this.openingDate() : date;
    return this.navigateView("day", {
      ...base,
      ...(current === "day" && !keepAppliedFilters && !returningToOverview
        ? this.dayFilters()
        : null),
      from: day,
      to: day,
      show_empty: false,
    });
  }

  navigateView(mode: BookViewMode, query: Query, reveal?: string) {
    const result = this.store.navigate(query);
    this.viewNavigation.set({ mode, query: this.store.requestedQuery(), reveal });
    return result;
  }

  cancelViewNavigation() {
    if (!this.viewPending() || this.store.refreshRequired()) return;
    this.viewNavigation.set(null);
    this.store.cancelQueryChange();
    document.getElementById("ledger-toolbar")?.focus({ preventScroll: true });
  }

  private finishViewNavigation(navigation: ViewNavigation) {
    const previous = this.appliedMode();
    this.appliedMode.set(navigation.mode);
    this.viewNavigation.set(null);
    const anchor = previous === "day" ? this.overviewAnchor : null;
    const scroll = this.overviewScroll;
    if (previous === "day" && navigation.mode !== "day")
      this.overviewAnchor = null;
    afterNextRender(() => {
      if (this.destroy.destroyed || this.viewPending() || this.store.query() !== navigation.query) return;
      const ledger = this.ledger();
      const surface = this.surface();
      if (navigation.reveal) {
        this.reveal(navigation.query.from, navigation.reveal);
      } else if (navigation.mode === "day") {
        ledger?.resetScroll();
        if (previous !== "day") {
          if (surface) surface.scrollTop = 0;
          if (surface && surface.getBoundingClientRect().top < 0)
            surface.scrollIntoView({ block: "start" });
          if (document.activeElement === document.body)
            document.querySelector<HTMLButtonElement>('.workspace .view-switch [aria-checked="true"]')
              ?.focus({ preventScroll: true });
        }
      } else if (previous === "day") {
        if (anchor) ledger?.restoreAnchor(anchor);
        if (surface) surface.scrollTop = scroll.surface;
        window.scrollTo({ top: scroll.page, behavior: "instant" });
      }
    }, { injector: this.injector });
  }

  reset() {
    this.appliedMode.set("movements");
    this.viewNavigation.set(null);
    this.dailyQuery = null;
    this.overviewQuery = null;
    this.overviewAnchor = null;
    this.overviewScroll = { page: 0, surface: 0 };
  }

}
