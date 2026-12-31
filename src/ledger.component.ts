import { DeviceSettings } from "./device-preferences";
import { inject as injectDevice } from "@angular/core";
import { DeferredLoad } from "./deferred-load";
import { NgComponentOutlet } from "@angular/common";
import { MatMenuModule, type MatMenu } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import {
  MatCheckboxModule,
  type MatCheckbox,
} from "@angular/material/checkbox";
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
  effect,
  untracked,
  viewChildren,
} from "@angular/core";
import type { AfterRenderRef, Type } from "@angular/core";
import { BreakpointObserver } from "@angular/cdk/layout";
import { toSignal } from "@angular/core/rxjs-interop";
import { EMPTY, map } from "rxjs";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogRef,
  MatDialogState,
} from "@angular/material/dialog";
import { MovementFeedback } from "./movement-feedback";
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
import { MovementSummaryComponent } from "./movement-summary.component";
import { Icon } from "./ui";
import { dateLabel, debitMoney, isBookDate, isNegative, money } from "./money";
import { kindLabels, sign } from "./domain";
import type { EntryView, Kind, LedgerTarget } from "./types";
import {
  LedgerNavigation,
  type LedgerAnchor,
  type MovementFocus,
} from "./ledger-navigation";
export type { LedgerAnchor } from "./ledger-navigation";
import { LedgerWindow } from "./ledger-window";
import { emerge, motionAllowed } from "./motion";
import { balanceThread, type ThreadSegment } from "./balance-thread";
import type { MovementDetailsData } from "./movement-details.component";

type PositionAction = "before" | "after" | "up" | "down";
type DetailResult =
  "edit" | "duplicate" | "recover" | "correct" | { history: string };
interface BesideDetail {
  component: Type<unknown>;
  entry: EntryView;
  injector: Injector;
}
const EMPTY_ENTRIES: EntryView[] = [];
const EMPTY_RANGE = { start: 0, end: 0 };

@Component({
  selector: "nx-ledger",
  standalone: true,
  imports: [
    DeferredLoad,
    MatButtonModule,
    MatCheckboxModule,
    MatTooltipModule,
    MatMenuModule,
    Icon,
    MovementSummaryComponent,
    MatDividerModule,
    ReactiveFormsModule,
    DateFieldComponent,
    CdkDrag,
    CdkDragHandle,
    CdkDropList,
    CdkScrollable,
    NgComponentOutlet,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./ledger.component.html",
  styleUrl: "./ledger.component.scss",
  host: {
    "[class.with-detail]": "!!beside()",
    "[class.tight]": "tight()",
  },
})
export class LedgerComponent {
  readonly device = injectDevice(DeviceSettings);
  store = inject(BookService);
  updater = inject(UpdaterService);
  dialogs = inject(MatDialog);
  private readonly licensing = inject(LicensingService);
  readonly writesBlocked = computed(
    () =>
      this.licensing.readOnly() ||
      this.navigationBlocked() ||
      this.store.saving() ||
      this.store.refreshRequired() ||
      this.store.backupBlocked() ||
      this.updater.locked(),
  );
  viewport = viewChild.required<ElementRef<HTMLElement>>("viewport");
  private readonly dayOrigins =
    viewChildren<ElementRef<HTMLTableRowElement>>("dayOrigin");
  private readonly headers = computed(() =>
    this.dayOrigins().map(({ nativeElement }) => nativeElement),
  );
  private readonly headersByDate = computed(
    () =>
      new Map(this.headers().map((header) => [header.dataset.day!, header])),
  );
  private readonly smallWindow = toSignal(
    inject(BreakpointObserver)
      .observe("(width < 1100px)")
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  );
  /** The detail leaves the table the width of a tablet. */
  readonly tight = computed(() => !!this.beside() && this.width() < 1330);
  narrow = computed(() => this.smallWindow() || this.tight());
  readonly inlinePositions = toSignal(
    inject(BreakpointObserver)
      .observe("(max-width: 600px), (max-height: 580px)")
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  );
  readonly positionOptions = [
    { label: "Insertar antes", icon: "insertAbove", action: "before" },
    { label: "Insertar después", icon: "insertAbove", action: "after" },
    { label: "Subir", icon: "up", action: "up" },
    { label: "Bajar", icon: "down", action: "down" },
  ] as const;
  readingDate = signal("");
  readingLabel = computed(() => {
    const date = this.readingDate();
    return date
      ? dateLabel(
          date,
          this.store.ledgerPage()
            ? { month: "long", year: "numeric" }
            : { day: "numeric", month: "short" },
        )
      : "";
  });
  canJump = signal(false);
  private frame = 0;
  private pendingFocus?: AfterRenderRef;
  money = (value: Parameters<typeof money>[0]) =>
    this.device.value().privacy ? "••••" : money(value);
  debitMoney = (value: Parameters<typeof debitMoney>[0]) =>
    this.device.value().privacy ? "••••" : debitMoney(value);
  isNegative = isNegative;
  sign = sign;
  summary = input(false);
  singleDay = input(false);
  navigationBlocked = input(false);
  activeDate = input("");
  localDay = input("");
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

  private readonly feedback = inject(MovementFeedback);

  isClosed(entry: EntryView) {
    return !!this.store.book()?.closed_days?.[entry.date];
  }

  positionDisabled(entry: EntryView, action: PositionAction) {
    if (action === "up" || action === "down")
      return !this.canMove(entry, action === "up" ? -1 : 1);
    return this.writesBlocked() || this.isClosed(entry);
  }

  applyPosition(entry: EntryView, action: PositionAction) {
    if (this.positionDisabled(entry, action)) return;
    if (action === "up" || action === "down") {
      this.move(entry, action === "up" ? -1 : 1);
    } else {
      this.insert.emit({
        date: entry.date,
        [action === "before" ? "beforeId" : "afterId"]: entry.id,
      });
    }
  }

  positionHint(entry: EntryView) {
    if (this.store.filtered())
      return "Quita los filtros para cambiar el orden.";
    if (this.entries(entry.date).length === 1)
      return "No hay otro movimiento visible en esta jornada.";
    return "";
  }

  private canMove(entry: EntryView, delta: number) {
    if (
      this.writesBlocked() ||
      this.store.filtered() ||
      entry.voided ||
      this.isClosed(entry)
    )
      return false;
    const rows = this.entries(entry.date);
    const index = rows.findIndex((row) => row.id === entry.id);
    return index >= 0 && !!rows[index + delta];
  }

  conceptKey(event: KeyboardEvent, entry: EntryView) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      this.dialogs.openDialogs.length ||
      this.store.ledgerPageLoading()
    )
      return;
    if (event.key === "Escape" && !event.altKey && this.beside()) {
      event.preventDefault();
      this.closeBeside();
      return;
    }
    if (event.key === "Enter" && event.altKey) {
      event.preventDefault();
      if (!event.repeat) void this.showDetails(entry);
      return;
    }
    if (event.altKey || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    this.navigation.adjacent(entry, event.key === "ArrowDown" ? 1 : -1);
  }

  focusActions(id: string) {
    const trigger = this.navigation
      .row(id)
      ?.querySelector<HTMLButtonElement>(".row-menu");
    trigger?.focus({ preventScroll: true });
    if (!trigger || document.activeElement === document.body)
      this.navigation.focusToolbar();
    return trigger;
  }

  async showDetails(entry: EntryView, reviewCorrection = false) {
    const query = this.store.query();
    try {
      const [{ MovementDetailsComponent }, current] = await Promise.all([
        import("./movement-details.component"),
        this.store.completeEntry(entry),
      ]);
      if (
        this.destroy.destroyed ||
        query !== this.store.query() ||
        this.dialogs.openDialogs.length
      )
        return;
      if (this.roomy() && !reviewCorrection) {
        this.openBeside(MovementDetailsComponent, current, false);
        return;
      }
      this.closeBeside();
      const row =
        motionAllowed() &&
        this.navigation.row(entry.id)?.getBoundingClientRect();
      const ref = this.dialogs.open<
        InstanceType<typeof MovementDetailsComponent>,
        MovementDetailsData,
        DetailResult
      >(MovementDetailsComponent, {
        data: {
          entry: current,
          writesBlocked: this.writesBlocked,
          reviewCorrection,
        },
        width: "584px",
        maxWidth: "calc(100vw - 24px)",
        maxHeight: "calc(100dvh - 24px)",
        ariaLabelledBy: "movement-detail-title",
        autoFocus: false,
        delayFocusTrap: false,
        restoreFocus: false,
        // The row opens into its card, so Material's own entrance steps aside.
        ...(row && { enterAnimationDuration: 0 }),
      });
      if (row)
        afterNextRender(() => emerge(ref.id, row), { injector: this.injector });
      ref.afterClosed().subscribe((result) => {
        if (this.destroy.destroyed || this.dialogs.openDialogs.length) return;
        this.applyDetail(entry, result, this.focusActions(entry.id));
      });
    } catch (error) {
      if (!this.destroy.destroyed)
        this.feedback.failure("No se pudo abrir el detalle.", errorText(error));
    }
  }

  private applyDetail(
    entry: EntryView,
    result: DetailResult | undefined,
    trigger?: HTMLElement | null,
  ) {
    if (result && typeof result === "object") {
      this.history.emit({
        id: result.history,
        trigger: trigger ?? { focus: () => this.navigation.focusToolbar() },
      });
      return;
    }
    if (!result || this.writesBlocked()) return;
    const current = this.grouped()
      .get(entry.date)
      ?.find((item) => item.id === entry.id);
    if (result === "correct") {
      if (current) void this.showDetails(current, true);
      return;
    }
    if (result === "recover") {
      if (current?.voided && !this.isClosed(current))
        this.voidEntry.emit(current);
      return;
    }
    if (!current || current.voided) return;
    if (result === "edit") this.edit.emit(current);
    else this.duplicate.emit(current);
  }

  // The detail next to the list: the book stays in use while it is read.
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly width = signal(0);
  private readonly low = toSignal(
    inject(BreakpointObserver)
      .observe("(max-height: 580px)")
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  );
  /** Enough room for the table and the detail, whatever the side menu takes. */
  private readonly roomy = computed(() => this.width() >= 990 && !this.low());
  readonly beside = signal<BesideDetail | null>(null);
  private following?: ReturnType<typeof setTimeout>;
  private besideTurn = 0;

  private openBeside(
    component: Type<unknown>,
    entry: EntryView,
    quiet: boolean,
  ) {
    const ref = {
      disableClose: false,
      close: (result?: DetailResult) =>
        result
          ? this.applyDetail(
              entry,
              result,
              this.navigation
                .row(entry.id)
                ?.querySelector<HTMLElement>(".row-menu"),
            )
          : this.closeBeside(true),
      keydownEvents: () => EMPTY,
      getState: () => MatDialogState.OPEN,
    };
    const data: MovementDetailsData = {
      entry,
      writesBlocked: this.writesBlocked,
      beside: true,
      quiet,
    };
    this.besideTurn++;
    this.beside.set({
      component,
      entry,
      injector: Injector.create({
        parent: this.injector,
        providers: [
          { provide: MatDialogRef, useValue: ref },
          { provide: MAT_DIALOG_DATA, useValue: data },
        ],
      }),
    });
    // The table narrows to make room: the row read must not leave the view.
    afterNextRender(
      () =>
        this.navigation
          .row(entry.id)
          ?.scrollIntoView({ block: "nearest", behavior: "instant" }),
      { injector: this.injector },
    );
  }

  closeBeside(focus = false) {
    const open = this.beside();
    clearTimeout(this.following);
    this.besideTurn++;
    this.beside.set(null);
    if (open && focus) this.focusActions(open.entry.id);
  }

  /** With the detail open, choosing another movement changes what it shows. */
  private async follow(entry: EntryView) {
    const open = this.beside();
    if (!open) return;
    const turn = ++this.besideTurn;
    try {
      const current = await this.store.completeEntry(entry);
      if (turn !== this.besideTurn || this.destroy.destroyed) return;
      this.openBeside(open.component, current, true);
    } catch (error) {
      if (turn === this.besideTurn && !this.destroy.destroyed)
        this.feedback.failure("No se pudo abrir el detalle.", errorText(error));
    }
  }
  followFocus(event: FocusEvent, entry: EntryView) {
    clearTimeout(this.following);
    if (
      this.beside()?.entry.id === entry.id ||
      !this.beside() ||
      !(event.target as HTMLElement).matches(":focus-visible")
    )
      return;
    // Holding an arrow runs through many rows: only the last one matters.
    this.following = setTimeout(() => void this.follow(entry), 90);
  }
  followRow(event: MouseEvent, entry: EntryView) {
    if (
      this.beside() &&
      this.beside()?.entry.id !== entry.id &&
      !(event.target as Element).closest("button, .pick-cell, .order-col")
    )
      void this.follow(entry);
  }
  openConcept(entry: EntryView) {
    const open = this.beside();
    if (open && open.entry.id !== entry.id) {
      void this.follow(entry);
      return;
    }
    if (this.isClosed(entry) || entry.voided) {
      if (!open) void this.showDetails(entry);
    } else if (!this.writesBlocked()) this.edit.emit(entry);
  }

  // Right click: the same menu, where the pointer is.
  readonly selectionAction = output<"review" | "report" | "clear">();
  aimMenu(event: MouseEvent, menu: MatMenu) {
    if (event.button === 2 || event.ctrlKey) menu.xPosition = "after";
  }
  menuDone(id: string, menu: MatMenu) {
    menu.xPosition = "before";
    requestAnimationFrame(() => {
      if (
        !this.destroy.destroyed &&
        document.activeElement === document.body &&
        !this.dialogs.openDialogs.length
      )
        this.focusActions(id);
    });
  }
  readonly rowFocus = (id: string) => ({ focus: () => this.focusActions(id) });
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
    const start = page.entries[0]?.date ?? "";
    const end = page.entries.at(-1)?.date ?? "";
    const first = page.from ?? (start > end ? end : start);
    const last = page.to ?? (start > end ? start : end);
    return days.filter(
      ({ date }) => (!first || date >= first) && (!last || date <= last),
    );
  });
  readonly navigation = new LedgerNavigation(
    this.viewport,
    this.headersByDate,
    this.summary,
    this.narrow,
    this.choosingDate,
    (date) => this.expanded(date),
    (id, options) => this.focusMovement(id, options),
  );
  navigatePage(
    target: LedgerTarget,
    control?: Pick<MovementFocus, "keepFocus">,
  ) {
    return this.navigation.navigatePage(target, control);
  }
  captureAnchor() {
    return this.navigation.captureAnchor();
  }
  resetScroll() {
    this.navigation.resetScroll();
  }
  restoreAnchor(anchor: LedgerAnchor, preferredFocus?: string) {
    this.navigation.restoreAnchor(anchor, preferredFocus);
  }
  openDatePicker() {
    this.browseDate.setValue(this.readingDate() || this.store.query().from);
    this.choosingDate.set(true);
  }
  private readonly jumpDateField = viewChild("jumpDateField", {
    read: ElementRef<HTMLElement>,
  });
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
    return new Map(
      this.days().map(({ date }) => [
        date,
        {
          caption: dateLabel(date, options),
          selection: "Seleccionar día " + dateLabel(date),
        },
      ]),
    );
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
  private virtual = computed(
    () => !!this.store.ledgerPage() || this.store.visibleEntries().length > 200,
  );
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
    if (!this.virtual()) return { start: 0, end: this.entries(date).length };
    // Estimated spacers reserve the full height until the first viewport calculation.
    return this.ranges().get(date) ?? EMPTY_RANGE;
  }
  private readonly renderedWindows = computed(() => {
    const entries = new Map<string, EntryView[]>();
    for (const [date, { start, end }] of this.ranges())
      entries.set(date, this.entries(date).slice(start, end));
    return entries;
  });
  renderedEntries = (date: string) =>
    this.virtual()
      ? (this.renderedWindows().get(date) ?? EMPTY_ENTRIES)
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
  // With filters the visible rows are not consecutive, and in private mode the
  // shape of the line would give the figures away.
  readonly threads = computed(() => {
    const all = new Map<string, ThreadSegment>();
    if (
      this.summary() ||
      this.store.filtered() ||
      this.device.value().privacy ||
      !this.device.value().balance
    )
      return all;
    for (const entries of this.grouped().values())
      for (const [id, segment] of balanceThread(entries)) all.set(id, segment);
    return all;
  });
  private newestLast = computed(() =>
    this.store.newest() ? [...this.days()].reverse() : this.days(),
  );
  lastEntry = computed(() => {
    const days = this.newestLast();
    for (let index = days.length - 1; index >= 0; index--) {
      const entry = this.entries(days[index].date).at(-1);
      if (entry) return entry;
    }
    return undefined;
  });

  private shownFrom?: string;
  constructor() {
    afterRenderEffect((onCleanup) => {
      const host = this.host.nativeElement;
      const observer = new ResizeObserver(() => {
        // While a section covers the book it measures nothing.
        if (host.clientWidth) this.width.set(host.clientWidth);
      });
      observer.observe(host);
      onCleanup(() => observer.disconnect());
    });
    this.destroy.onDestroy(() => clearTimeout(this.following));
    // The detail never tells an old story: it changes with its movement and
    // leaves with it.
    effect(() => {
      const open = this.beside();
      if (!open) return;
      const { entry } = open;
      const fresh = this.store.visibleById().get(entry.id);
      const roomy = this.roomy() && !this.summary();
      const waiting = this.store.loading() || this.store.ledgerPageLoading();
      untracked(() => {
        if (!roomy || (!fresh && !waiting)) this.closeBeside();
        else if (
          fresh &&
          (fresh.version !== entry.version ||
            fresh.voided !== entry.voided ||
            fresh.position !== entry.position ||
            fresh.query_cents !== entry.query_cents ||
            fresh.balance_cents !== entry.balance_cents)
        )
          void this.follow(fresh);
      });
    });
    // Another period arrives from the side it lies on in time.
    afterRenderEffect(() => {
      const { from } = this.store.query();
      const before = this.shownFrom;
      this.shownFrom = from;
      if (!before || !from || before === from || !motionAllowed()) return;
      this.viewport().nativeElement.animate(
        [
          {
            opacity: 0.2,
            transform: `translateX(${from > before ? 36 : -36}px)`,
          },
          { opacity: 1, transform: "none" },
        ],
        { duration: 300, easing: "cubic-bezier(0.05, 0.7, 0.1, 1)" },
      );
    });
    afterRenderEffect(() => {
      this.jumpDateField()?.nativeElement.querySelector("input")?.focus();
    });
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
      const top = this.navigation.contentTop(viewport, bounds.top);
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
          const rows = header
            .closest("tbody")!
            .querySelectorAll<HTMLElement>(".movement-row");
          if (
            rows.length &&
            model.measure(
              Array.from(rows, (row) => ({
                index: Number(row.dataset.index),
                height: row.getBoundingClientRect().height,
              })),
            )
          )
            measured = true;
        }
        for (
          let index = Math.max(0, reading - 1);
          index < headers.length;
          index++
        ) {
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
          changed ||=
            oldRange?.start !== range.start || oldRange.end !== range.end;
        }
        if (measured) this.measured.update((n) => n + 1);
        if (changed || next.size !== previous.size) this.ranges.set(next);
      }
      this.readingDate.set(headers[reading]?.dataset.day ?? "");
      const last = this.lastEntry();
      const row = last && this.navigation.row(last.id);
      const bottom = bounds.top + viewport.clientHeight;
      const page = this.store.ledgerPage();
      this.canJump.set(
        (!!page &&
          this.store.movementCount() > 0 &&
          (!(page.contains_latest ?? !page.has_next) ||
            !page.entries.length)) ||
          (!!last && (!row || !this.navigation.rowVisible(row, top, bottom))),
      );
    });
  }

  focusMovement(id: string, options: MovementFocus = {}) {
    this.pendingFocus?.destroy();
    this.pendingFocus = undefined;
    const row = this.navigation.row(id);
    if (row) {
      this.navigation.focusRow(row, options, true);
      return;
    }
    const date = options.date;
    if (!date || !this.virtual() || this.summary() || !this.expanded(date))
      return;
    const entries = this.entries(date);
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) return;

    // Keep the requested rows mounted until their actual geometry is available.
    // A scroll event at the estimated position can otherwise replace this range.
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.ranges.update((ranges) =>
      new Map(ranges).set(date, {
        start: Math.max(0, index - 8),
        end: Math.min(entries.length, index + 32),
      }),
    );
    this.pendingFocus = afterNextRender(
      () => {
        this.pendingFocus = undefined;
        const target =
          this.entries(date) === entries && this.navigation.row(id);
        if (target) this.navigation.focusRow(target, options, false);
        this.scheduleViewport();
      },
      { injector: this.injector },
    );
  }

  private lastPicked = "";
  private extending = false;
  rememberShift(event: MouseEvent | KeyboardEvent) {
    this.extending = event.shiftKey;
  }
  /** The whole cell selects, and Shift extends from the last row picked. */
  pick(event: MouseEvent, checkbox: MatCheckbox) {
    if (event.target === event.currentTarget)
      checkbox._inputElement.nativeElement.click();
  }
  private between(from: string, to: string) {
    const ids = this.days()
      .filter(({ date }) => this.expanded(date))
      .flatMap(({ date }) => this.entries(date).map((entry) => entry.id));
    const start = ids.indexOf(from);
    const end = ids.indexOf(to);
    if (start < 0 || end < 0) return [];
    return ids.slice(Math.min(start, end), Math.max(start, end) + 1);
  }

  // Material toggles the native input before emitting change. Let that render
  // finish before restoring the confirmed value, even on an immediate rejection.
  async toggleEntry(id: string, checkbox: MatCheckbox) {
    const range = this.extending ? this.between(this.lastPicked, id) : [];
    const picked = !this.store.isSelected(id);
    const before = this.lastPicked;
    this.extending = false;
    this.lastPicked = id;
    const error = await (range.length > 1
      ? this.store.selectRun(range, picked)
      : this.store.toggle(id));
    if (!error) return;
    if (this.lastPicked === id) this.lastPicked = before;
    if (this.destroy.destroyed) return;
    afterNextRender(
      () => {
        checkbox.checked = this.store.isSelected(id);
      },
      { injector: this.injector },
    );
  }
  async toggleDay(date: string, checkbox: MatCheckbox) {
    const error = await this.store.selectDay(this.entries(date), date);
    if (!error || this.destroy.destroyed) return;
    afterNextRender(
      () => {
        checkbox.checked = this.allSelected(date);
        checkbox.indeterminate = this.someSelected(date);
      },
      { injector: this.injector },
    );
  }
  allSelected(date: string) {
    const count = this.store.selectedByDay().get(date) ?? 0;
    return count > 0 && count === this.dayEntryCount(date);
  }
  someSelected(date: string) {
    const count = this.store.selectedByDay().get(date) ?? 0;
    return count > 0 && count < this.dayEntryCount(date);
  }
  private readonly counts = computed(
    () => new Map(this.days().map(({ date, count }) => [date, count])),
  );
  private dayEntryCount(date: string) {
    return this.store.ledgerPage()
      ? (this.counts().get(date) ?? 0)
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
  private readonly collectionLabels = computed(() => {
    const labels = new Map<string, string>();
    const groups = this.virtual() ? this.renderedWindows() : this.grouped();
    for (const entries of groups.values()) {
      for (const entry of entries) {
        if (entry.kind === "collection")
          labels.set(entry.id, entry.boxes.map(this.store.boxName).join(" + "));
      }
    }
    return labels;
  });
  provenance(e: EntryView) {
    if (e.kind !== "collection")
      return [kindLabels[e.kind], ...e.boxes.map(this.store.boxName)].join(
        " · ",
      );
    return (
      this.collectionLabels().get(e.id) ??
      e.boxes.map(this.store.boxName).join(" + ")
    );
  }
  move(entry: EntryView, delta: number) {
    if (!this.canMove(entry, delta)) return;
    const list = this.entries(entry.date);
    const target = list[list.findIndex((e) => e.id === entry.id) + delta];
    if (target)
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
    if (this.isClosed(entry) || entry.voided) return;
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
