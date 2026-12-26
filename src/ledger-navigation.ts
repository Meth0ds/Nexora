import {
  afterNextRender,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  type Signal,
  type WritableSignal,
} from "@angular/core";
import { BookService } from "./book.service";
import type { EntryView, LedgerTarget } from "./types";

export interface LedgerAnchor {
  rows: string[];
  index: number;
  offset: number;
  top: number;
  left: number;
}

export interface MovementFocus {
  date?: string;
  jump?: boolean;
  handle?: boolean;
  lastControl?: boolean;
  firstControl?: boolean;
  /** Scroll to the row without taking the keyboard focus from another control. */
  keepFocus?: boolean;
}

export class LedgerNavigation {
  private readonly store = inject(BookService);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);

  constructor(
    private readonly viewport: Signal<ElementRef<HTMLElement>>,
    private readonly headersByDate: Signal<ReadonlyMap<string, HTMLElement>>,
    private readonly summary: Signal<boolean>,
    private readonly narrow: Signal<boolean>,
    private readonly choosingDate: WritableSignal<boolean>,
    private readonly expanded: (date: string) => boolean,
    private readonly focusMovement: (
      id: string,
      options?: MovementFocus,
    ) => void,
  ) {}

  async navigatePage(
    target: LedgerTarget,
    control?: Pick<MovementFocus, "firstControl" | "lastControl" | "keepFocus">,
  ) {
    const page = await this.store.readLedgerPage(target);
    if (!page || this.destroy.destroyed) return false;
    this.choosingDate.set(false);
    const entry = page.focus_id
      ? page.entries.find(({ id }) => id === page.focus_id)
      : target.type === "last" || target.type === "previous"
        ? page.entries.at(-1)
        : page.entries[0];
    afterNextRender(
      () => {
        if (this.store.ledgerPage() !== page) return;
        this.resetScroll();
        if (target.type === "date" && entry?.date !== target.date) {
          const header = this.headersByDate().get(target.date);
          const button =
            header?.querySelector<HTMLButtonElement>(".day-toggle");
          if (header && button) {
            const viewport = this.viewport().nativeElement;
            viewport.scrollTop +=
              header.getBoundingClientRect().top - this.contentTop(viewport);
            button.focus({ preventScroll: true });
            return;
          }
        }
        if (entry && this.expanded(entry.date) && !this.summary()) {
          this.focusMovement(entry.id, { date: entry.date, ...control });
        } else if (!control?.keepFocus) {
          this.viewport().nativeElement.focus();
        }
      },
      { injector: this.injector },
    );
    return true;
  }

  contentTop(
    viewport: HTMLElement,
    top = viewport.getBoundingClientRect().top,
  ) {
    return (
      top +
      (viewport.querySelector("thead")?.getBoundingClientRect().height ?? 0)
    );
  }

  row(id: string) {
    return this.viewport().nativeElement.querySelector<HTMLElement>(
      `#${CSS.escape("entry-" + id)}`,
    );
  }

  captureAnchor(): LedgerAnchor {
    const viewport = this.viewport().nativeElement;
    const rows = [...viewport.querySelectorAll<HTMLElement>(".movement-row")];
    const top = this.contentTop(viewport);
    const index = rows.findIndex(
      (row) => row.getBoundingClientRect().bottom > top,
    );
    return {
      rows: rows.map((row) => row.id.slice("entry-".length)),
      index,
      offset: index < 0 ? 0 : rows[index].getBoundingClientRect().top - top,
      top: viewport.scrollTop,
      left: viewport.scrollLeft,
    };
  }

  resetScroll() {
    const viewport = this.viewport().nativeElement;
    viewport.scrollTop = 0;
  }

  restoreAnchor(anchor: LedgerAnchor, preferredFocus?: string) {
    const viewport = this.viewport().nativeElement;
    const candidates = (index: number) =>
      index < 0
        ? []
        : [
            ...anchor.rows.slice(index),
            ...anchor.rows.slice(0, index).reverse(),
          ];
    const firstAvailable = (ids: string[]) => {
      for (const id of ids) {
        const row = this.row(id);
        if (row) return row;
      }
      return null;
    };
    const row = firstAvailable(candidates(anchor.index));
    const anchorId = anchor.rows[anchor.index];
    if (!row && anchorId && this.store.ledgerPage() && !this.summary()) {
      void this.navigatePage({ type: "movement", id: anchorId }).then(
        (applied) => {
          if (!applied || this.destroy.destroyed) return;
          afterNextRender(
            () => {
              const mounted = this.row(anchorId);
              if (!mounted) return;
              viewport.scrollLeft = anchor.left;
              viewport.scrollTop +=
                mounted.getBoundingClientRect().top -
                this.contentTop(viewport) -
                anchor.offset;
            },
            { injector: this.injector },
          );
        },
      );
      return;
    }
    viewport.scrollLeft = anchor.left;
    viewport.scrollTop = row
      ? viewport.scrollTop +
        row.getBoundingClientRect().top -
        this.contentTop(viewport) -
        anchor.offset
      : anchor.top;
    if (preferredFocus) {
      const edited = this.row(preferredFocus);
      const viewportTop = viewport.getBoundingClientRect().top;
      const top = this.contentTop(viewport, viewportTop);
      const bottom = viewportTop + viewport.clientHeight;
      const target =
        edited && this.rowVisible(edited, top, bottom)
          ? edited
          : edited
            ? (row ?? edited)
            : (firstAvailable(
                candidates(anchor.rows.indexOf(preferredFocus)),
              ) ?? row);
      if (target) {
        this.focusMovement(target.id.slice("entry-".length));
      } else {
        this.focusToolbar();
      }
    }
  }

  focusToolbar() {
    document.getElementById("ledger-toolbar")?.focus({ preventScroll: true });
  }

  rowVisible(row: HTMLElement, top: number, bottom: number) {
    const bounds = row.getBoundingClientRect();
    return bounds.top >= top - 1 && bounds.bottom <= bottom + 1;
  }

  focusRow(row: HTMLElement, options: MovementFocus, allowSmooth: boolean) {
    const viewport = this.viewport().nativeElement;
    const handle =
      options.handle && !this.narrow()
        ? row.querySelector<HTMLButtonElement>(".drag-handle:not(:disabled)")
        : null;
    const target = options.firstControl
      ? row.querySelector<HTMLInputElement>('input[type="checkbox"]')
      : options.lastControl
        ? row.querySelector<HTMLButtonElement>(".row-menu")
        : handle || row.querySelector<HTMLButtonElement>(".concept-button");
    if (options.jump)
      viewport.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (!options.keepFocus) target?.focus({ preventScroll: true });
    const bounds = row.getBoundingClientRect();
    const top = this.contentTop(viewport);
    const bottom = viewport.getBoundingClientRect().top + viewport.clientHeight;
    const delta = Math.round(
      bounds.top < top ? bounds.top - top : Math.max(0, bounds.bottom - bottom),
    );
    if (delta) {
      viewport.scrollBy({
        top: delta,
        behavior:
          allowSmooth &&
          options.jump &&
          !matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "smooth"
            : "instant",
      });
    }
  }
  adjacent(entry: EntryView, direction: 1 | -1) {
    const entries = this.store.displayEntries();
    const i = entries.findIndex((e) => e.id === entry.id);
    if (i < 0 || this.summary()) return;
    for (let n = i + direction; n >= 0 && n < entries.length; n += direction) {
      const next = entries[n];
      if (!this.expanded(next.date)) continue;
      this.focusMovement(next.id, { date: next.date });
      return;
    }
    const page = this.store.ledgerPage();
    if (page && (direction === 1 ? page.has_next : page.has_previous))
      void this.navigatePage({
        type: direction === 1 ? "next" : "previous",
        cursor: page.cursor,
      });
  }

  rowKeydown(event: KeyboardEvent, entry: EntryView) {
    if (event.key !== "Tab") return;
    const row = this.row(entry.id);
    const controls =
      row &&
      [
        ...row.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled)",
        ),
      ].filter((el) => el.getClientRects().length && el.tabIndex >= 0);
    if (
      !controls?.length ||
      event.target !== (event.shiftKey ? controls[0] : controls.at(-1))
    )
      return;
    const all = this.store.displayEntries();
    const index = all.findIndex((e) => e.id === entry.id);
    const next = all[index + (event.shiftKey ? -1 : 1)];
    if (next && !this.row(next.id) && this.expanded(next.date)) {
      event.preventDefault();
      this.focusMovement(next.id, {
        date: next.date,
        lastControl: event.shiftKey,
        firstControl: !event.shiftKey,
      });
    } else if (!next) {
      const page = this.store.ledgerPage();
      if (page && (event.shiftKey ? page.has_previous : page.has_next)) {
        event.preventDefault();
        void this.navigatePage(
          { type: event.shiftKey ? "previous" : "next", cursor: page.cursor },
          { lastControl: event.shiftKey, firstControl: !event.shiftKey },
        );
      }
    }
  }
}
