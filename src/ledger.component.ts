import {
  Component,
  ChangeDetectionStrategy,
  inject,
  input,
  output,
  computed,
  signal,
  viewChild,
  ElementRef,
  afterRenderEffect,
} from "@angular/core";
import { BreakpointObserver } from "@angular/cdk/layout";
import { toSignal } from "@angular/core/rxjs-interop";
import { map } from "rxjs";
import { MatDialog } from "@angular/material/dialog";
import { MatDividerModule } from "@angular/material/divider";
import {
  CdkDrag,
  CdkDragHandle,
  CdkDropList,
  CdkDragDrop,
} from "@angular/cdk/drag-drop";
import { BookService } from "./book.service";
import { CdkScrollable } from "@angular/cdk/scrolling";
import { UpdaterService } from "./updater.service";
import { UI, Icon } from "./ui";
import { dateLabel, debitMoney, isNegative, money } from "./money";
import { kindLabels, sign } from "./domain";
import type { EntryView, Kind } from "./types";

export interface LedgerAnchor {
  rows: string[];
  index: number;
  offset: number;
  top: number;
  left: number;
}

@Component({
  selector: "nx-ledger",
  standalone: true,
  imports: [
    ...UI,
    Icon,
    MatDividerModule,
    CdkDrag,
    CdkDragHandle,
    CdkDropList,
    CdkScrollable,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./ledger.component.html",
  styleUrl: "./ledger.component.scss",
})
export class LedgerComponent {
  store = inject(BookService);
  updater = inject(UpdaterService);
  dialogs = inject(MatDialog);
  viewport = viewChild.required<ElementRef<HTMLElement>>("viewport");
  narrow = toSignal(
    inject(BreakpointObserver)
      .observe("(width < 1000px)")
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  );
  readingDate = signal("");
  canJump = signal(false);
  private frame = 0;
  money = money;
  debitMoney = debitMoney;
  isNegative = isNegative;
  dateLabel = dateLabel;
  sign = sign;
  summary = input(false);
  activeDate = input("");
  collapsed = input(new Set<string>());
  toggle = output<string>();
  selectDate = output<string>();
  edit = output<EntryView>();
  create = output<{ date: string; kind: Kind }>();
  insert = output<{ date: string; beforeId?: string; afterId?: string }>();
  history = output<string>();
  voidEntry = output<EntryView>();
  reorder = output<{
    entry: EntryView;
    before: string | null;
    after: string | null;
  }>();
  days = this.store.days;
  grouped = computed(() => {
    const map = new Map<string, EntryView[]>();
    for (const entry of this.store.book()?.entries ?? []) {
      const list = map.get(entry.date) ?? [];
      list.push(entry);
      map.set(entry.date, list);
    }
    for (const list of map.values())
      list.sort((a, b) => a.position - b.position);
    return map;
  });
  entries = (date: string) => this.grouped().get(date) ?? [];
  lastEntry = computed(() => {
    for (const day of this.days().slice().reverse()) {
      const entry = this.entries(day.date).at(-1);
      if (entry) return entry;
    }
    return undefined;
  });

  constructor() {
    afterRenderEffect((onCleanup) => {
      const viewport = this.viewport().nativeElement;
      this.days();
      this.grouped();
      this.collapsed();
      this.summary();
      this.narrow();
      const observer = new ResizeObserver(() => this.scheduleViewport());
      observer.observe(viewport);
      observer.observe(viewport.querySelector("table")!);
      this.scheduleViewport();
      onCleanup(() => {
        observer.disconnect();
        cancelAnimationFrame(this.frame);
        this.frame = 0;
      });
    });
  }

  scheduleViewport() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const viewport = this.viewport().nativeElement;
      const top = this.contentTop(viewport);
      let date = "";
      for (const day of viewport.querySelectorAll<HTMLElement>("[data-day]")) {
        if (date && day.getBoundingClientRect().top > top + 1) break;
        date = day.dataset.day ?? "";
      }
      this.readingDate.set(date);
      const last = this.lastEntry();
      const row = last && this.row(last.id);
      this.canJump.set(!!last && (!row || !this.rowVisible(row, viewport)));
    });
  }

  private contentTop(viewport: HTMLElement) {
    return (
      viewport.getBoundingClientRect().top +
      (viewport.querySelector("thead")?.getBoundingClientRect().height ?? 0)
    );
  }

  private row(id: string) {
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
    viewport.scrollLeft = anchor.left;
    viewport.scrollTop = row
      ? viewport.scrollTop +
        row.getBoundingClientRect().top -
        this.contentTop(viewport) -
        anchor.offset
      : anchor.top;
    if (preferredFocus) {
      const edited = this.row(preferredFocus);
      const target =
        edited && this.rowVisible(edited, viewport)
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

  private rowVisible(row: HTMLElement, viewport: HTMLElement) {
    const bounds = row.getBoundingClientRect();
    return (
      bounds.top >= this.contentTop(viewport) - 1 &&
      bounds.bottom <=
        viewport.getBoundingClientRect().top + viewport.clientHeight + 1
    );
  }

  focusMovement(
    id: string,
    options: { jump?: boolean; handle?: boolean } = {},
  ) {
    const viewport = this.viewport().nativeElement;
    const row = this.row(id);
    if (!row) return;
    const handle =
      options.handle && !this.narrow()
        ? row.querySelector<HTMLButtonElement>(".drag-handle:not(:disabled)")
        : null;
    const target =
      handle || row.querySelector<HTMLButtonElement>(".concept-button");
    target?.focus({ preventScroll: true });
    const bounds = row.getBoundingClientRect();
    const top = this.contentTop(viewport);
    const bottom = viewport.getBoundingClientRect().top + viewport.clientHeight;
    const delta =
      bounds.top < top ? bounds.top - top : Math.max(0, bounds.bottom - bottom);
    if (delta) {
      viewport.scrollBy({
        top: delta,
        behavior:
          options.jump &&
          !matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "smooth"
            : "instant",
      });
    }
  }
  allSelected(date: string) {
    const entries = this.entries(date);
    return (
      !!entries.length && entries.every((e) => this.store.selected().has(e.id))
    );
  }
  someSelected(date: string) {
    return (
      !this.allSelected(date) &&
      this.entries(date).some((e) => this.store.selected().has(e.id))
    );
  }
  expanded = (date: string) => !this.collapsed().has(date);
  private columnWidths: number[] = [];
  rememberColumns(event: PointerEvent) {
    const row = (event.currentTarget as HTMLElement).closest("tr");
    this.columnWidths = row
      ? [...row.cells].map((cell) => cell.getBoundingClientRect().width)
      : [];
  }
  lockPreviewColumns() {
    const widths = [...this.columnWidths];
    queueMicrotask(() => {
      const preview = document.querySelector<HTMLElement>(".cdk-drag-preview");
      preview?.querySelectorAll<HTMLElement>("td").forEach((cell, index) => {
        if (widths[index])
          cell.style.width = cell.style.minWidth = `${widths[index]}px`;
      });
    });
  }
  provenance(e: EntryView) {
    return e.kind === "collection"
      ? e.boxes
          .map(
            (id) =>
              this.store.book()?.boxes.find((b) => b.id === id)?.name ?? id,
          )
          .join(" + ")
      : kindLabels[e.kind];
  }
  move(entry: EntryView, delta: number) {
    if (
      this.store.saving() ||
      this.store.refreshRequired() ||
      this.updater.locked() ||
      entry.voided
    )
      return;
    const list = this.entries(entry.date);
    const target = list[list.findIndex((e) => e.id === entry.id) + delta];
    if (target && !this.store.filtered())
      this.reorder.emit({
        entry,
        before: delta < 0 ? target.id : null,
        after: delta > 0 ? target.id : null,
      });
  }
  drop(event: CdkDragDrop<EntryView[]>) {
    if (
      event.previousIndex === event.currentIndex ||
      this.store.filtered() ||
      this.store.saving() ||
      this.store.refreshRequired() ||
      this.updater.locked()
    )
      return;
    const entry = event.item.data as EntryView;
    const list = event.container.data.filter((e) => e.id !== entry.id);
    const before = list[event.currentIndex]?.id ?? null;
    this.reorder.emit({
      entry,
      before,
      after: before ? null : (list.at(-1)?.id ?? null),
    });
  }
}
