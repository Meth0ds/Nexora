import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonModule } from "@angular/material/button";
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
  Injector,
  afterNextRender,
  afterRenderEffect,
  viewChildren,
} from "@angular/core";
import type { AfterRenderRef } from "@angular/core";
import { BreakpointObserver } from "@angular/cdk/layout";
import { toSignal } from "@angular/core/rxjs-interop";
import { map } from "rxjs";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { MatDividerModule } from "@angular/material/divider";
import { FormControl, ReactiveFormsModule } from "@angular/forms";
import { DateFieldComponent } from "./date-field.component";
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
import { Icon } from "./ui";
import { dateLabel, debitMoney, isBookDate, isNegative, money } from "./money";
import { kindLabels, sign } from "./domain";
import type { EntryView, Kind, LedgerTarget } from "./types";
import { LedgerWindow } from "./ledger-window";
import type { MovementDetailsData } from "./movement-details.component";

export interface LedgerAnchor {
  rows: string[];
  index: number;
  offset: number;
  top: number;
  left: number;
}

const EMPTY_ENTRIES: EntryView[] = [];
const EMPTY_RANGE = { start: 0, end: 0 };

interface MovementFocus {
  date?: string;
  jump?: boolean;
  handle?: boolean;
  lastControl?: boolean;
  firstControl?: boolean;
}

@Component({
  selector: "nx-ledger",
  standalone: true,
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatTooltipModule,
    MatMenuModule,
    Icon,
    MatDividerModule,
    ReactiveFormsModule,
    DateFieldComponent,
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
  private readonly dayOrigins = viewChildren<ElementRef<HTMLTableRowElement>>("dayOrigin");
  private readonly headers = computed(() => this.dayOrigins().map(({ nativeElement }) => nativeElement));
  private readonly headersByDate = computed(() => new Map(
    this.headers().map((header) => [header.dataset.day!, header]),
  ));
  narrow = toSignal(
    inject(BreakpointObserver)
      .observe("(width < 1100px)")
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  );
  readingDate = signal("");
  readingLabel = computed(() => {
    const date = this.readingDate();
    return date ? dateLabel(date, this.store.ledgerPage()
      ? { month: "long", year: "numeric" }
      : { day: "numeric", month: "short" }) : "";
  });
  canJump = signal(false);
  private frame = 0;
  private pendingFocus?: AfterRenderRef;
  money = money;
  debitMoney = debitMoney;
  isNegative = isNegative;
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
  private readonly injector = inject(Injector);
  readonly previewOnly = previewOnly;
  readonly isTemplateKind = isTemplateKind;

  private readonly snack = inject(MatSnackBar);

  async showDetails(entry: EntryView) {
    try {
      const [{ MovementDetailsComponent }, current] = await Promise.all([
        import("./movement-details.component"),
        this.store.completeEntry(entry),
      ]);
      if (this.destroy.destroyed || this.dialogs.openDialogs.length) return;
      const ref = this.dialogs.open<
        InstanceType<typeof MovementDetailsComponent>,
        MovementDetailsData,
        "edit" | "duplicate"
      >(
        MovementDetailsComponent,
        {
          data: { entry: current, writesBlocked: this.writesBlocked },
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
  readonly browseDate = new FormControl("", { nonNullable: true });
  readonly choosingDate = signal(false);
  readonly days = computed(() => {
    const days = this.store.days();
    const page = this.store.ledgerPage();
    if (!page || this.singleDay() || this.summary()) return days;
    const first = page.from ?? page.entries[0]?.date;
    const last = page.to ?? page.entries.at(-1)?.date;
    return days.filter(({ date }) => (!first || date >= first) && (!last || date <= last));
  });
  async navigatePage(target: LedgerTarget, control?: Pick<MovementFocus, "firstControl" | "lastControl">) {
    const page = await this.store.readLedgerPage(target);
    if (!page || this.destroy.destroyed) return false;
    this.choosingDate.set(false);
    const entry = page.focus_id
      ? page.entries.find(({ id }) => id === page.focus_id)
      : target.type === "last" || target.type === "previous" ? page.entries.at(-1) : page.entries[0];
    afterNextRender(() => {
      if (this.store.ledgerPage() !== page) return;
      this.resetScroll();
      if (target.type === "date" && entry?.date !== target.date) {
        const header = this.headersByDate().get(target.date);
        const button = header?.querySelector<HTMLButtonElement>(".day-toggle");
        if (header && button) {
          const viewport = this.viewport().nativeElement;
          viewport.scrollTop += header.getBoundingClientRect().top - this.contentTop(viewport);
          button.focus({ preventScroll: true });
          return;
        }
      }
      if (entry && this.expanded(entry.date) && !this.summary()) {
        this.focusMovement(entry.id, { date: entry.date, ...control });
      } else {
        this.viewport().nativeElement.focus();
      }
    }, { injector: this.injector });
    return true;
  }
  openDatePicker() {
    this.browseDate.setValue(this.readingDate() || this.store.query().from);
    this.choosingDate.set(true);
    afterNextRender(() => {
      this.jumpDateField()?.nativeElement.querySelector("input")?.focus();
    }, { injector: this.injector });
  }
  private readonly jumpDateField = viewChild("jumpDateField", { read: ElementRef<HTMLElement> });
  async jumpToDate() {
    const date = this.browseDate.value;
    if (isBookDate(date)) {
      this.toggleForNavigation(date);
      await this.navigatePage({ type: "date", date });
    }
  }
  private toggleForNavigation(date: string) {
    if (!this.expanded(date)) this.toggle.emit(date);
  }
  dayLabels = computed(() => {
    const options: Intl.DateTimeFormatOptions = {
      weekday: this.narrow() ? "short" : "long",
      day: "numeric",
      month: "short",
    };
    return new Map(this.days().map(({ date }) => [date, {
      caption: dateLabel(date, options),
      selection: "Seleccionar día " + dateLabel(date),
    }]));
  });
  grouped = computed(() => {
    const map = new Map<string, EntryView[]>();
    for (const entry of this.store.visibleEntries()) {
      const list = map.get(entry.date) ?? [];
      list.push(entry);
      map.set(entry.date, list);
    }
    return map;
  });
  entries = (date: string) => this.grouped().get(date) ?? EMPTY_ENTRIES;
  private virtual = computed(() => !!this.store.ledgerPage() || this.store.visibleEntries().length > 200);
  private ranges = signal(new Map<string, { start: number; end: number }>());
  private measured = signal(0);
  private dragging = false;
  private windows = computed(() => {
    const windows = new Map<string, LedgerWindow>();
    if (!this.virtual()) return windows;
    const estimate = this.store.density() === "compact" ? 44 : 60;
    for (const [date, entries] of this.grouped())
      windows.set(date, new LedgerWindow(entries.length, estimate));
    return windows;
  });
  private range(date: string) {
    if (!this.virtual())
      return { start: 0, end: this.entries(date).length };
    // Estimated spacers reserve the full height until the first viewport calculation.
    return this.ranges().get(date) ?? EMPTY_RANGE;
  }
  private readonly renderedWindows = computed(() => {
    const entries = new Map<string, EntryView[]>();
    for (const [date, { start, end }] of this.ranges())
      entries.set(date, this.entries(date).slice(start, end));
    return entries;
  });
  renderedEntries = (date: string) => this.virtual()
    ? this.renderedWindows().get(date) ?? EMPTY_ENTRIES
    : this.entries(date);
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
    const days = this.days();
    for (let index = days.length - 1; index >= 0; index--) {
      const entry = this.entries(days[index].date).at(-1);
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
      this.headers();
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
    if (this.frame || this.pendingFocus) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const viewport = this.viewport().nativeElement;
      const bounds = viewport.getBoundingClientRect();
      const top = this.contentTop(viewport, bounds.top);
      const headers = this.headers();
      // Day headers scroll with their rows and keep their order in the table.
      // Find the reading position without measuring the preceding history.
      let low = 0;
      let high = headers.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (headers[mid].getBoundingClientRect().top <= top + 1) low = mid + 1;
        else high = mid;
      }
      const reading = Math.max(0, low - 1);
      if (this.virtual() && !this.summary() && !this.dragging) {
        const previous = this.ranges();
        const windows = this.windows();
        const next = new Map<string, { start: number; end: number }>();
        let changed = false;
        let measured = false;
        // Previously mounted rows can finish layout even after a fast scroll.
        const byDate = this.headersByDate();
        for (const date of previous.keys()) {
          const header = byDate.get(date);
          const model = windows.get(date);
          if (!header || !model || !this.expanded(date)) continue;
          const rows = header.closest("tbody")!.querySelectorAll<HTMLElement>(".movement-row");
          if (rows.length && model.measure(Array.from(rows, (row) => ({
            index: Number(row.dataset.index),
            height: row.getBoundingClientRect().height,
          })))) measured = true;
        }
        for (let index = Math.max(0, reading - 1); index < headers.length; index++) {
          const header = headers[index];
          const geometry = header.getBoundingClientRect();
          if (geometry.top > bounds.bottom) break;
          const date = header.dataset.day!;
          const model = windows.get(date);
          if (!model || !this.expanded(date)) continue;
          const origin = geometry.bottom;
          const range = model.range(top - origin, bounds.bottom - origin);
          if (range.start === range.end) continue;
          next.set(date, range);
          const oldRange = previous.get(date);
          changed ||= oldRange?.start !== range.start || oldRange.end !== range.end;
        }
        if (measured) this.measured.update((n) => n + 1);
        if (changed || next.size !== previous.size) this.ranges.set(next);
      }
      this.readingDate.set(headers[reading]?.dataset.day ?? "");
      const last = this.lastEntry();
      const row = last && this.row(last.id);
      const bottom = bounds.top + viewport.clientHeight;
      const page = this.store.ledgerPage();
      this.canJump.set((!!page && this.store.movementCount() > 0 && (page.has_next || !page.entries.length))
        || !!last && (!row || !this.rowVisible(row, top, bottom)));
    });
  }

  private contentTop(viewport: HTMLElement, top = viewport.getBoundingClientRect().top) {
    return top + (viewport.querySelector("thead")?.getBoundingClientRect().height ?? 0);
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
    const anchorId = anchor.rows[anchor.index];
    if (!row && anchorId && this.store.ledgerPage() && !this.summary()) {
      void this.navigatePage({ type: "movement", id: anchorId }).then((applied) => {
        if (!applied || this.destroy.destroyed) return;
        afterNextRender(() => {
          const mounted = this.row(anchorId);
          if (!mounted) return;
          viewport.scrollLeft = anchor.left;
          viewport.scrollTop += mounted.getBoundingClientRect().top - this.contentTop(viewport) - anchor.offset;
        }, { injector: this.injector });
      });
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

  private rowVisible(row: HTMLElement, top: number, bottom: number) {
    const bounds = row.getBoundingClientRect();
    return bounds.top >= top - 1 && bounds.bottom <= bottom + 1;
  }

  focusMovement(id: string, options: MovementFocus = {}) {
    this.pendingFocus?.destroy();
    this.pendingFocus = undefined;
    const row = this.row(id);
    if (row) {
      this.focusRow(row, options, true);
      return;
    }
    const date = options.date;
    if (!date || !this.virtual() || this.summary() || !this.expanded(date)) return;
    const entries = this.entries(date);
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) return;

    // Keep the requested rows mounted until their actual geometry is available.
    // A scroll event at the estimated position can otherwise replace this range.
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.ranges.update((ranges) => new Map(ranges).set(date, {
      start: Math.max(0, index - 8),
      end: Math.min(entries.length, index + 32),
    }));
    this.pendingFocus = afterNextRender(() => {
      this.pendingFocus = undefined;
      const target = this.entries(date) === entries && this.row(id);
      if (target) this.focusRow(target, options, false);
      this.scheduleViewport();
    }, { injector: this.injector });
  }

  private focusRow(row: HTMLElement, options: MovementFocus, allowSmooth: boolean) {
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
    if (options.jump) viewport.scrollIntoView({ block: "nearest", inline: "nearest" });
    target?.focus({ preventScroll: true });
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
          allowSmooth && options.jump &&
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
    const all = this.store.visibleEntries();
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
  allSelected(date: string) {
    const count = this.store.selectedByDay().get(date) ?? 0;
    return count > 0 && count === this.dayEntryCount(date);
  }
  someSelected(date: string) {
    const count = this.store.selectedByDay().get(date) ?? 0;
    return count > 0 && count < this.dayEntryCount(date);
  }
  private dayEntryCount(date: string) {
    return this.store.ledgerPage() ? this.days().find((day) => day.date === date)?.count ?? 0
      : this.entries(date).length;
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
