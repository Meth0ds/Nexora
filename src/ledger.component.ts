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
  DestroyRef,
  afterRenderEffect,
} from "@angular/core";
import { BreakpointObserver } from "@angular/cdk/layout";
import { toSignal } from "@angular/core/rxjs-interop";
import { map } from "rxjs";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { MatDividerModule } from "@angular/material/divider";
import {
  CdkDrag,
  CdkDragHandle,
  CdkDropList,
  CdkDragDrop,
} from "@angular/cdk/drag-drop";
import { previewOnly } from "./api";
import { isTemplateKind } from "./movement-templates";
import { BookService, errorText } from "./book.service";
import { CdkScrollable } from "@angular/cdk/scrolling";
import { LicensingService } from "./licensing.service";
import { UpdaterService } from "./updater.service";
import { UI, Icon } from "./ui";
import { dateLabel, debitMoney, isNegative, money } from "./money";
import { kindLabels, sign } from "./domain";
import type { EntryView, Kind } from "./types";
import { LedgerWindow } from "./ledger-window";
import type { MovementDetailsData } from "./movement-details.component";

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
  private readonly licensing = inject(LicensingService);
  readonly writesBlocked = computed(() =>
    this.licensing.readOnly() ||
    this.navigationBlocked() ||
    this.store.saving() ||
    this.store.refreshRequired() ||
    this.store.backupBlocked() ||
    this.updater.locked()
  );
  viewport = viewChild.required<ElementRef<HTMLElement>>("viewport");
  narrow = toSignal(
    inject(BreakpointObserver)
      .observe("(width < 1100px)")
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
  singleDay = input(false);
  navigationBlocked = input(false);
  activeDate = input("");
  collapsed = input(new Set<string>());
  toggle = output<string>();
  selectDate = output<string>();
  viewDay = output<string>();
  edit = output<EntryView>();
  duplicate = output<EntryView>();
  saveTemplate = output<EntryView>();
  private readonly destroy = inject(DestroyRef);
  readonly previewOnly = previewOnly;
  readonly isTemplateKind = isTemplateKind;

  private readonly snack = inject(MatSnackBar);

  async showDetails(entry: EntryView) {
    try {
      const { MovementDetailsComponent } =
        await import("./movement-details.component");
      if (this.destroy.destroyed || this.dialogs.openDialogs.length) return;
      const ref = this.dialogs.open<
        InstanceType<typeof MovementDetailsComponent>,
        MovementDetailsData,
        "edit" | "duplicate"
      >(
        MovementDetailsComponent,
        {
          data: { entry, writesBlocked: this.writesBlocked },
          width: "568px",
          maxWidth: "calc(100vw - 24px)",
          maxHeight: "calc(100dvh - 24px)",
          ariaLabelledBy: "movement-detail-title",
          autoFocus: "first-heading",
          delayFocusTrap: false,
          restoreFocus: false,
        },
      );
      ref.afterClosed().subscribe((result) => {
        if (this.destroy.destroyed || this.dialogs.openDialogs.length) return;
        const trigger =
          this.row(entry.id)?.querySelector<HTMLButtonElement>(".row-menu");
        if (trigger) trigger.focus({ preventScroll: true });
        if (!trigger || document.activeElement === document.body) this.focusToolbar();
        if (!result || this.writesBlocked()) return;
        const current = this.grouped()
          .get(entry.date)
          ?.find((item) => item.id === entry.id);
        if (!current || current.voided) return;
        if (result === "edit") this.edit.emit(current);
        else this.duplicate.emit(current);
      });
    } catch (error) {
      if (!this.destroy.destroyed)
        this.snack.open(errorText(error), "Cerrar", { duration: 6000 });
    }
  }
  create = output<{ date: string; kind: Kind }>();
  insert = output<{ date: string; beforeId?: string; afterId?: string }>();
  history = output<{ id: string; trigger: { focus(): void } }>();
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
    return map;
  });
  entries = (date: string) => this.grouped().get(date) ?? [];
  private ranges = signal(new Map<string, { start: number; end: number }>());
  private measured = signal(0);
  private dragging = false;
  private windows = computed(() => {
    const estimate = this.store.density() === "compact" ? 44 : 60;
    return new Map(
      [...this.grouped()].map(([date, entries]) => [
        date,
        new LedgerWindow(entries.length, estimate),
      ]),
    );
  });
  private range(date: string) {
    if ((this.store.book()?.entries.length ?? 0) <= 200)
      return { start: 0, end: this.entries(date).length };
    return (
      this.ranges().get(date) ?? {
        start: 0,
        end: Math.min(40, this.entries(date).length),
      }
    );
  }
  renderedEntries = (date: string) => {
    const { start, end } = this.range(date);
    return this.entries(date).slice(start, end);
  };
  rowStart = (date: string) => this.range(date).start;
  spacerBefore = (date: string) => {
    this.measured();
    return this.windows().get(date)?.offset(this.range(date).start) ?? 0;
  };
  spacerAfter = (date: string) => {
    this.measured();
    const w = this.windows().get(date);
    return w ? w.offset(w.count) - w.offset(this.range(date).end) : 0;
  };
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
      this.windows();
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
      if (
        !this.summary() &&
        !this.dragging &&
        (this.store.book()?.entries.length ?? 0) > 200
      ) {
        const next = new Map<string, { start: number; end: number }>();
        for (const header of viewport.querySelectorAll<HTMLElement>(
          "[data-day]",
        )) {
          const date = header.dataset.day!;
          const model = this.windows().get(date);
          if (!model || !this.expanded(date)) continue;
          const body = header.closest("tbody")!;
          if (
            model.measure(
              [...body.querySelectorAll<HTMLElement>(".movement-row")].map(
                (row) => ({
                  index: Number(row.dataset.index),
                  height: row.getBoundingClientRect().height,
                }),
              ),
            )
          )
            this.measured.update((n) => n + 1);
          const origin = header.getBoundingClientRect().bottom;
          next.set(
            date,
            model.range(
              top - origin,
              viewport.getBoundingClientRect().bottom - origin,
            ),
          );
        }
        if (JSON.stringify([...next]) !== JSON.stringify([...this.ranges()]))
          this.ranges.set(next);
      }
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
    options: {
      jump?: boolean;
      handle?: boolean;
      lastControl?: boolean;
      firstControl?: boolean;
    } = {},
  ) {
    const viewport = this.viewport().nativeElement;
    const row = this.row(id);
    if (!row) {
      for (const [date, list] of this.grouped()) {
        const index = list.findIndex((e) => e.id === id);
        if (index < 0) continue;
        const header = viewport.querySelector<HTMLElement>(
          `[data-day="${date}"]`,
        );
        const model = this.windows().get(date);
        if (!header || !model || !this.expanded(date) || this.summary()) return;
        this.ranges.update((ranges) =>
          new Map(ranges).set(date, {
            start: Math.max(0, index - 8),
            end: Math.min(list.length, index + 32),
          }),
        );
        viewport.scrollTop +=
          header.getBoundingClientRect().bottom -
          this.contentTop(viewport) +
          model.offset(index);
        requestAnimationFrame(() => this.focusMovement(id, options));
        return;
      }
      return;
    }
    const handle =
      options.handle && !this.narrow()
        ? row.querySelector<HTMLButtonElement>(".drag-handle:not(:disabled)")
        : null;
    const target = options.firstControl
      ? row.querySelector<HTMLInputElement>('input[type="checkbox"]')
      : options.lastControl
        ? row.querySelector<HTMLButtonElement>(".row-menu")
        : handle || row.querySelector<HTMLButtonElement>(".concept-button");
    if (options.jump) viewport.scrollIntoView({ block: "nearest", inline: "nearest" });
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
    const all = this.store.book()?.entries ?? [];
    const index = all.findIndex((e) => e.id === entry.id);
    const next = all[index + (event.shiftKey ? -1 : 1)];
    if (next && !this.row(next.id) && this.expanded(next.date)) {
      event.preventDefault();
      this.focusMovement(next.id, {
        lastControl: event.shiftKey,
        firstControl: !event.shiftKey,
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
  expanded = (date: string) => this.singleDay() || !this.collapsed().has(date);
  private columnWidths: number[] = [];
  rememberColumns(event: PointerEvent) {
    const row = (event.currentTarget as HTMLElement).closest("tr");
    this.columnWidths = row
      ? [...row.cells].map((cell) => cell.getBoundingClientRect().width)
      : [];
  }
  lockPreviewColumns() {
    this.dragging = true;
    const widths = [...this.columnWidths];
    queueMicrotask(() => {
      const preview = document.querySelector<HTMLElement>(".cdk-drag-preview");
      preview?.querySelectorAll<HTMLElement>("td").forEach((cell, index) => {
        if (widths[index])
          cell.style.width = cell.style.minWidth = `${widths[index]}px`;
      });
    });
  }
  endDrag() {
    this.dragging = false;
    this.scheduleViewport();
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
      this.writesBlocked() ||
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
      this.writesBlocked()
    )
      return;
    const entry = event.item.data as EntryView;
    const list = this.renderedEntries(entry.date).filter(
      (e) => e.id !== entry.id,
    );
    const before = list[event.currentIndex]?.id ?? null;
    this.reorder.emit({
      entry,
      before,
      after: before ? null : (list.at(-1)?.id ?? null),
    });
  }
}
