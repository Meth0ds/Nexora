import { FinancialSummaryComponent } from "./financial-summary.component";
import {
  ChangeDetectionStrategy,
  afterNextRender,
  Component,
  computed,
  effect,
  inject,
  Injector,
  signal,
  HostListener,
  NgZone,
  viewChild,
} from "@angular/core";
import { LedgerComponent } from "./ledger.component";
import { QueryControlsComponent } from "./query-controls.component";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { firstValueFrom } from "rxjs";
import { UI, Icon, ErrorMessage } from "./ui";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { UpdaterService } from "./updater.service";
import { SetupComponent } from "./setup.component";
import { EntryComponent, EntryData } from "./entry.component";
import { ConfirmComponent } from "./confirm.component";
import { kindLabels } from "./domain";
import { dateLabel, money, today } from "./money";
import type { EntryView, Kind } from "./types";
import { api, call, desktop, previewOnly } from "./api";
import { listen } from "@tauri-apps/api/event";
import { errorCode } from "./ipc-error";
import { movementShortcut } from "./platform";

@Component({
  selector: "nx-app",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ...UI,
    Icon,
    ErrorMessage,
    SetupComponent,
    FinancialSummaryComponent,
    QueryControlsComponent,
    LedgerComponent,
  ],
  templateUrl: "./app.component.html",
  styleUrl: "./app.component.scss",
})
export class AppComponent {
  private readonly injector = inject(Injector);
  store = inject(BookService);
  updater = inject(UpdaterService);
  dialogs = inject(MatDialog);
  snack = inject(MatSnackBar);
  zone = inject(NgZone);
  newSet = new Set<string>();
  today = today;
  operationError = signal("");
  retryOperation: (() => Promise<void>) | null = null;
  selectedOutside = computed(
    () =>
      this.store.selected().size -
      (this.store.book()?.entries.filter((e) => this.store.selected().has(e.id))
        .length ?? 0),
  );
  money = money;
  dateLabel = dateLabel;
  previewOnly = previewOnly;
  summary = signal(false);
  collapsed = signal(new Set<string>());
  activeDate = signal("");
  ledger = viewChild(LedgerComponent);
  recordingDate = computed(() => {
    const date = this.activeDate();
    const now = today();
    return !date || date === now
      ? "Hoy"
      : dateLabel(date, {
          day: "numeric",
          month: "long",
          year: date.slice(0, 4) === now.slice(0, 4) ? undefined : "numeric",
        });
  });
  undo = signal<EntryView | null>(null);
  days = this.store.days;
  chips = computed(() => {
    const q = this.store.query();
    return [
      ...(q.text ? [{ key: "text", label: "Búsqueda: " + q.text }] : []),
      ...(q.kind
        ? [{ key: "kind", label: kindLabels[q.kind as Kind] ?? q.kind }]
        : []),
      ...(q.category ? [{ key: "category", label: q.category }] : []),
      ...(q.min_cents
        ? [{ key: "min_cents", label: "Desde " + money(q.min_cents) }]
        : []),
      ...(q.max_cents
        ? [{ key: "max_cents", label: "Hasta " + money(q.max_cents) }]
        : []),
      ...q.boxes.map((id) => ({
        key: "box:" + id,
        label: this.store.book()?.boxes.find((b) => b.id === id)?.name ?? id,
      })),
      ...(q.include_voided
        ? [{ key: "include_voided", label: "Incluye anulados" }]
        : []),
    ];
  });
  constructor() {
    void this.store.load();
    effect(() => {
      this.updater.configure(
        this.store.book()?.settings?.check_updates ?? false,
      );
    });
    if (desktop) {
      void listen("nexora:settings", () =>
        this.zone.run(() => void this.settings()),
      );
      void listen("nexora:about", () => this.zone.run(() => void this.about()));
    }
  }
  @HostListener("window:keydown", ["$event"]) shortcut(event: KeyboardEvent) {
    if (this.dialogs.openDialogs.length || !this.store.book()?.settings) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      document.querySelector<HTMLInputElement>(".search-form input")?.focus();
    }
    const movement = movementShortcut(event);
    if (movement) {
      event.preventDefault();
      this.openEntry(movement);
    }
  }
  toggleDay(date: string) {
    if (this.summary()) {
      this.summary.set(false);
      this.collapsed.update(
        (days) => new Set([...days].filter((day) => day !== date)),
      );
      return;
    }
    this.collapsed.update((s) => {
      const n = new Set(s);
      n.has(date) ? n.delete(date) : n.add(date);
      return n;
    });
  }
  collapseAll() {
    this.collapsed.set(new Set(this.days().map((d) => d.date)));
  }
  clearFilters() {
    void this.store.clearFilters();
  }
  choosePeriod() {
    document.querySelector<HTMLElement>(".period-field mat-select")?.focus();
  }
  setDensity(value: string) {
    const anchor = this.ledger()?.captureAnchor();
    this.store.setDensity(value);
    if (anchor)
      requestAnimationFrame(() => this.ledger()?.restoreAnchor(anchor));
  }
  jumpToLast() {
    const last = this.ledger()?.lastEntry();
    if (last) this.revealMovement(last.date, last.id);
  }
  private revealMovement(date: string, id?: string) {
    this.summary.set(false);
    this.collapsed.update(
      (days) => new Set([...days].filter((day) => day !== date)),
    );
    requestAnimationFrame(() => {
      const ledger = this.ledger();
      const target = id ?? ledger?.entries(date).at(-1)?.id;
      if (target) ledger?.focusMovement(target, { jump: true });
    });
  }
  removeChip(key: string) {
    void this.store.navigate(
      key.startsWith("box:")
        ? {
            boxes: this.store.query().boxes.filter((id) => id !== key.slice(4)),
          }
        : { [key]: key === "include_voided" ? false : "" },
    );
  }
  openEntry(
    kind: Kind,
    initial?: EntryView,
    position?: { beforeId?: string; afterId?: string; date?: string },
  ) {
    if (
      this.updater.locked() ||
      this.store.saving() ||
      this.store.refreshRequired()
    )
      return;
    const anchor = this.ledger()?.captureAnchor();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const data: EntryData = {
      kind,
      initial,
      date: initial?.date ?? position?.date ?? (this.activeDate() || today()),
      beforeId: position?.beforeId,
      afterId: position?.afterId,
      restoreReading: () => {
        if (anchor)
          requestAnimationFrame(() => this.ledger()?.restoreAnchor(anchor));
      },
      reveal: (date, id) => this.revealMovement(date, id),
    };
    const ref = this.dialogs.open(EntryComponent, {
      data,
      disableClose: true,
      ariaLabelledBy: "entry-title",
      width: innerWidth >= 1100 ? "480px" : "560px",
      maxWidth: "calc(100vw - 32px)",
      maxHeight: "100dvh",
      height: innerWidth >= 1100 ? "100dvh" : undefined,
      panelClass: "entry-overlay",
      position: innerWidth >= 1100 ? { right: "0", top: "0" } : undefined,
      autoFocus: false,
      delayFocusTrap: false,
      enterAnimationDuration: reduced ? 0 : 180,
      exitAnimationDuration: reduced ? 0 : 160,
    });
    ref.afterClosed().subscribe(() => {
      requestAnimationFrame(() => {
        const ledger = this.ledger();
        if (ledger && anchor) ledger.restoreAnchor(anchor, initial?.id);
        else if (initial) document.getElementById("ledger-toolbar")?.focus();
      });
    });
  }
  async persistMove(
    e: EntryView,
    before_id: string | null,
    after_id: string | null,
    autoRetried = false,
  ) {
    const useHandle = document.activeElement?.classList.contains("drag-handle");
    const restoreFocus = () =>
      requestAnimationFrame(() =>
        this.ledger()?.focusMovement(e.id, { handle: useHandle }),
      );
    this.operationError.set("");
    this.retryOperation = null;
    try {
      await this.store.mutate({
        type: "move_entry",
        id: e.id,
        version: e.version,
        before_id,
        after_id,
      });
      this.store.highlight(e.id);
      restoreFocus();
      this.snack.open("Orden guardado.", "", { duration: 4000 });
    } catch (err) {
      if (err instanceof SavedRefreshError) return;
      const text = errorText(err);
      if (!autoRetried && errorCode(err) === "CONFLICT") {
        await this.store.load();
        const fresh = this.store.book()?.entries.find((x) => x.id === e.id);
        if (fresh && fresh.version !== e.version) {
          await this.persistMove(fresh, before_id, after_id, true);
          return;
        }
      }
      this.operationError.set(text);
      restoreFocus();
      this.retryOperation = async () => {
        if (!(await this.store.load())) return;
        const fresh = this.store.book()?.entries.find((x) => x.id === e.id);
        if (fresh) await this.persistMove(fresh, before_id, after_id, true);
      };
    }
  }
  async voidEntry(e: EntryView) {
    if (!e.voided) {
      const yes = await firstValueFrom(
        this.dialogs
          .open(ConfirmComponent, {
            width: "440px",
            data: {
              title: "¿Anular este movimiento?",
              message: `${e.concept} · ${money(e.cents)}. Se conservará en el historial.`,
              action: "Anular movimiento",
            },
          })
          .afterClosed(),
      );
      if (!yes) return;
    }
    try {
      const updated = await this.store.mutate({
        type: "void_entry",
        id: e.id,
        version: e.version,
        voided: !e.voided,
      });
      if (!e.voided) {
        const fresh = updated.entries.find((x) => x.id === e.id);
        this.undo.set(fresh ?? { ...e, version: e.version + 1, voided: true });
        const ref = this.snack.open("Movimiento anulado.", "Deshacer", {
          duration: 10000,
        });
        ref.onAction().subscribe(() => void this.restoreUndo());
      } else this.snack.open("Movimiento recuperado.", "", { duration: 3000 });
    } catch (err) {
      this.snack.open(errorText(err), "Cerrar");
    }
  }
  async restoreUndo() {
    const e = this.undo();
    if (!e) return;
    try {
      await this.store.mutate({
        type: "void_entry",
        id: e.id,
        version: e.version,
        voided: false,
      });
      this.undo.set(null);
    } catch (err) {
      this.snack.open(errorText(err), "Cerrar");
    }
  }
  async reviewSelection() {
    try {
      const { SelectionComponent } = await import("./selection.component");
      const ref = this.dialogs.open(SelectionComponent, {
        width: "760px",
        maxHeight: "90dvh",
      });
      ref.afterClosed().subscribe((result) => {
        if (result === "report") void this.reports("selection");
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar");
    }
  }
  async reports(scope: "query" | "selection" = "query") {
    try {
      const { ReportsComponent } = await import("./reports.component");
      this.dialogs.open(ReportsComponent, {
        data: { scope },
        width: "1240px",
        maxWidth: "calc(100vw - 48px)",
        height: "calc(100dvh - 48px)",
        maxHeight: "100dvh",
        disableClose: true,
        panelClass: "report-overlay",
        delayFocusTrap: false,
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar");
    }
  }
  async settings() {
    if (!this.store.book()?.settings || this.dialogs.openDialogs.length) return;
    try {
      const { SettingsComponent } = await import("./settings.component");
      this.dialogs.open(SettingsComponent, {
        width: "840px",
        maxWidth: "calc(100vw - 32px)",
        maxHeight: "calc(100dvh - 32px)",
        disableClose: true,
        delayFocusTrap: false,
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar");
    }
  }
  async about() {
    const { AboutComponent } = await import("./about.component");
    this.dialogs.open(AboutComponent, {
      width: "440px",
      maxWidth: "calc(100vw - 32px)",
    });
  }
  async history(id: string | null) {
    try {
      const { HistoryComponent } = await import("./history.component");
      this.dialogs.open(HistoryComponent, {
        data: { id },
        width: "800px",
        maxHeight: "90dvh",
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar");
    }
  }
  async retryStartup() {
    const initial = this.store.loadResult();
    afterNextRender(
      () => {
        document.querySelector<HTMLElement>(".boot-status")?.focus();
      },
      { injector: this.injector },
    );
    const result = await initial;
    if (result === "superseded") return;
    afterNextRender(
      () => {
        document
          .querySelector<HTMLElement>(
            "#retry-boot, #main-book, #setup-start-title",
          )
          ?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  async recover() {
    try {
      if (!desktop)
        throw Error(
          "Abre la aplicación de escritorio para recuperar el libro.",
        );
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        title: "Seleccionar copia de recuperación",
        filters: [{ name: "Copia de Nexora", extensions: ["sqlite"] }],
      });
      if (typeof path !== "string") return;
      const copy = await api.inspect(path);
      const yes = await firstValueFrom(
        this.dialogs
          .open(ConfirmComponent, {
            data: {
              title: "¿Recuperar el libro?",
              message: `${copy.business} · ${copy.entries} movimientos · ${dateLabel(copy.created_at.slice(0, 10))}. Se conservarán los archivos anteriores.`,
              action: "Recuperar libro",
            },
            width: "460px",
          })
          .afterClosed(),
      );
      if (!yes) return;
      await call("recover_book", { token: copy.token });
      await this.store.load();
    } catch (e) {
      this.store.error.set(errorText(e));
    }
  }
}
