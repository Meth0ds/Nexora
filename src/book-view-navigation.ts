import {
  afterNextRender,
  computed,
  DestroyRef,
  effect,
  inject,
  Injector,
  signal,
  untracked,
} from "@angular/core";
import { BookService, emptyQuery, resetMovementFilters } from "./book.service";
import type { LedgerComponent } from "./ledger.component";
import { isBookDate, shiftBookDay, today } from "./money";
import type { Entry, Query } from "./types";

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
  private overviewAnchor: ReturnType<LedgerComponent["captureAnchor"]> | null =
    null;
  private overviewScroll = { page: 0, surface: 0 };
  private dailyQuery: Query | null = null;
  readonly viewMode = computed(() => {
    const navigation = this.viewNavigation();
    return navigation?.query === this.store.query()
      ? navigation.mode
      : this.appliedMode();
  });
  readonly summary = computed(() => this.viewMode() === "summary");
  readonly dayMode = computed(() => this.viewMode() === "day");
  readonly viewPending = computed(() => {
    const navigation = this.viewNavigation();
    return navigation && navigation.query !== this.store.query()
      ? navigation
      : null;
  });
  readonly openingDate = computed(
    () => this.store.book()?.settings?.opening_date ?? today(),
  );
  readonly queryUnconfirmed = computed(
    () =>
      !!this.viewPending() ||
      (this.dayMode() && this.store.requestedQuery() !== this.store.query()),
  );

  constructor(
    private readonly store: BookService,
    private readonly ledger: () => LedgerComponent | undefined,
    private readonly surface: () => HTMLElement | undefined,
    private readonly dayFilters: () => Partial<Query> | null | undefined,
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
      const date =
        current === "day"
          ? this.store.query().from
          : (this.dailyQuery?.from ?? today());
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
    const date = shiftBookDay(
      pending?.mode === "day" ? pending.query.from : this.store.query().from,
      delta,
    );
    if (date && date >= this.openingDate()) void this.openDay(date);
  }

  openDay(date: string, keepAppliedFilters = false) {
    if (
      this.store.saving() ||
      this.store.refreshRequired() ||
      !isBookDate(date)
    )
      return;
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
    const base =
      current === "day"
        ? keepAppliedFilters || returningToOverview
          ? applied
          : this.store.requestedQuery()
        : (this.dailyQuery ?? emptyQuery());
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
    this.viewNavigation.set({
      mode,
      query: this.store.requestedQuery(),
      reveal,
    });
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
    afterNextRender(
      () => {
        if (
          this.destroy.destroyed ||
          this.viewPending() ||
          this.store.query() !== navigation.query
        )
          return;
        const ledger = this.ledger();
        const surface = this.surface();
        if (navigation.reveal) {
          this.revealMovement(navigation.query.from, navigation.reveal);
        } else if (navigation.mode === "day") {
          ledger?.resetScroll();
          if (previous !== "day") {
            if (surface) surface.scrollTop = 0;
            if (surface && surface.getBoundingClientRect().top < 0)
              surface.scrollIntoView({ block: "start" });
            if (document.activeElement === document.body)
              document
                .querySelector<HTMLButtonElement>(
                  '.workspace .view-switch [aria-checked="true"]',
                )
                ?.focus({ preventScroll: true });
          }
        } else if (previous === "day") {
          if (anchor) ledger?.restoreAnchor(anchor);
          if (surface) surface.scrollTop = scroll.surface;
          window.scrollTo({ top: scroll.page, behavior: "instant" });
        }
      },
      { injector: this.injector },
    );
  }

  readonly collapsed = signal(new Set<string>());
  expandAll() {
    this.collapsed.set(new Set());
  }
  toggleDay(date: string) {
    if (this.summary()) {
      this.chooseView("movements");
      this.collapsed.update(
        (days) => new Set([...days].filter((day) => day !== date)),
      );
      return;
    }
    this.collapsed.update((s) => {
      const n = new Set(s);
      if (!n.delete(date)) n.add(date);
      return n;
    });
  }
  collapseAll() {
    this.collapsed.set(new Set(this.store.days().map((d) => d.date)));
  }
  setDensity(value: string) {
    const ledger = this.ledger();
    const anchor = ledger?.captureAnchor();
    this.store.setDensity(value);
    if (anchor)
      requestAnimationFrame(() => {
        if (!this.destroy.destroyed && this.ledger() === ledger)
          ledger?.restoreAnchor(anchor);
      });
  }
  async jumpToLast() {
    const ledger = this.ledger();
    if (ledger && this.store.ledgerPage() && this.store.movementCount()) {
      this.showMovements();
      const lastDay = this.store
        .book()
        ?.days.find((day) => day.count > 0)?.date;
      if (lastDay) this.expandForReveal(lastDay);
      await ledger.navigatePage({ type: "last" });
      return;
    }
    const last = ledger?.lastEntry();
    if (last) this.revealMovement(last.date, last.id);
  }
  /** Bring a movement that was just saved into view. The daily summary has no rows to show. */
  revealSaved(date: string, id: string, keepFocus: boolean) {
    if (this.summary() || this.viewPending()) return;
    this.store.highlight(id);
    this.revealMovement(date, id, keepFocus);
  }
  private revealMovement(date: string, id?: string, keepFocus = false) {
    this.showMovements();
    this.expandForReveal(date);
    const query = this.store.query();
    requestAnimationFrame(() => {
      if (this.destroy.destroyed || query !== this.store.query()) return;
      const ledger = this.ledger();
      const target = id ?? ledger?.entries(date).at(-1)?.id;
      if (!target) return;
      if (
        this.store.ledgerPage() &&
        !ledger?.entries(date).some((entry) => entry.id === target)
      ) {
        void ledger?.navigatePage(
          { type: "movement", id: target },
          { keepFocus },
        );
      } else {
        ledger?.focusMovement(target, { date, jump: true, keepFocus });
      }
    });
  }
  private expandForReveal(date: string) {
    this.collapsed.update((days) => {
      if (!days.has(date)) return days;
      const copy = new Set(days);
      copy.delete(date);
      return copy;
    });
  }
  async revealFromHistory(entry: Pick<Entry, "id" | "date" | "voided">) {
    const alreadyVisible = this.store.visibleMovement(entry.id);
    if (alreadyVisible && this.viewPending()) this.cancelViewNavigation();
    if (!alreadyVisible) {
      if (this.store.ledgerPage()) {
        if (this.viewPending() || this.store.loading())
          this.cancelViewNavigation();
        let outsideQuery = false;
        const page = await this.store.readLedgerPage(
          { type: "movement", id: entry.id },
          () => {
            outsideQuery = true;
          },
        );
        if (page) {
          this.revealMovement(entry.date, entry.id);
          return;
        }
        if (!outsideQuery) return;
      }
      const patch = {
        ...resetMovementFilters,
        from: entry.date,
        to: entry.date,
        include_voided: entry.voided,
      };
      if (this.dayMode() || this.viewPending()) {
        await this.navigateView(
          this.dayMode() ? "day" : "movements",
          {
            ...this.store.query(),
            ...patch,
          },
          entry.id,
        );
        return;
      }
      const applied = await this.store.navigate(patch);
      if (!applied) return;
    }
    this.revealMovement(entry.date, entry.id);
  }

  reset() {
    this.expandAll();
    this.appliedMode.set("movements");
    this.viewNavigation.set(null);
    this.dailyQuery = null;
    this.overviewQuery = null;
    this.overviewAnchor = null;
    this.overviewScroll = { page: 0, surface: 0 };
  }
}
