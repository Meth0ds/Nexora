import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  HostListener,
} from "@angular/core";
import { FormControl, FormGroup } from "@angular/forms";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import {
  CdkDrag,
  CdkDragHandle,
  CdkDropList,
  CdkDragDrop,
} from "@angular/cdk/drag-drop";
import { firstValueFrom } from "rxjs";
import { UI, Icon, ErrorMessage } from "./ui";
import { BookService, errorText } from "./book.service";
import { UpdaterService } from "./updater.service";
import { SetupComponent } from "./setup.component";
import { EntryComponent, EntryData } from "./entry.component";
import { ConfirmComponent } from "./confirm.component";
import { kindLabels, sign } from "./domain";
import { dateLabel, money, monthRange, parseMoney, today } from "./money";
import type { EntryView, Kind } from "./types";
import { api, call, desktop, previewOnly } from "./api";

@Component({
  selector: "nx-app",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ...UI,
    Icon,
    ErrorMessage,
    SetupComponent,
    CdkDrag,
    CdkDragHandle,
    CdkDropList,
  ],
  templateUrl: "./app.component.html",
})
export class AppComponent {
  store = inject(BookService);
  updater = inject(UpdaterService);
  dialogs = inject(MatDialog);
  snack = inject(MatSnackBar);
  newSet = new Set<string>();
  kindKeys = Object.keys(kindLabels) as Kind[];
  money = money;
  dateLabel = dateLabel;
  sign = sign;
  labels = kindLabels;
  previewOnly = previewOnly;
  summary = signal(false);
  filters = signal(false);
  collapsed = signal(new Set<string>());
  activeDate = signal("");
  period = signal("month");
  month = signal(today().slice(0, 7));
  selectedDate = signal("");
  undo = signal<EntryView | null>(null);
  filterForm = new FormGroup({
    text: new FormControl("", { nonNullable: true }),
    kind: new FormControl("", { nonNullable: true }),
    category: new FormControl("", { nonNullable: true }),
    min: new FormControl("", { nonNullable: true }),
    max: new FormControl("", { nonNullable: true }),
  });
  days = computed(() =>
    [...(this.store.book()?.days ?? [])].sort((a, b) =>
      b.date.localeCompare(a.date),
    ),
  );
  entriesByDay = computed(() => {
    const map = new Map<string, EntryView[]>();
    for (const e of this.store.book()?.entries ?? []) {
      if (!map.has(e.date)) map.set(e.date, []);
      map.get(e.date)!.push(e);
    }
    for (const list of map.values())
      list.sort((a, b) => a.position - b.position);
    return map;
  });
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
  }
  @HostListener("window:keydown", ["$event"]) shortcut(event: KeyboardEvent) {
    if (this.dialogs.openDialogs.length || !this.store.book()?.settings) return;
    if (event.ctrlKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      document.querySelector<HTMLInputElement>(".search-form input")?.focus();
    }
    if (
      event.altKey &&
      !event.ctrlKey &&
      ["e", "s"].includes(event.key.toLowerCase())
    ) {
      event.preventDefault();
      this.openEntry(
        event.key.toLowerCase() === "e" ? "collection" : "expense",
      );
    }
  }
  entries = (date: string) => this.entriesByDay().get(date) ?? [];
  allSelected(date: string) {
    const es = this.entries(date);
    return !!es.length && es.every((e) => this.store.selected().has(e.id));
  }
  someSelected(date: string) {
    const es = this.entries(date);
    return (
      es.some((e) => this.store.selected().has(e.id)) && !this.allSelected(date)
    );
  }
  expanded(date: string) {
    return !this.collapsed().has(date);
  }
  toggleDay(date: string) {
    this.activeDate.set(date);
    this.collapsed.update((s) => {
      const n = new Set(s);
      n.has(date) ? n.delete(date) : n.add(date);
      return n;
    });
  }
  collapseAll() {
    this.collapsed.set(new Set(this.days().map((d) => d.date)));
  }
  provenance(e: EntryView) {
    if (e.kind !== "collection") return kindLabels[e.kind];
    return e.boxes
      .map(
        (id) => this.store.book()?.boxes.find((b) => b.id === id)?.name ?? id,
      )
      .join(" + ");
  }
  async periodChanged(value: string) {
    this.period.set(value);
    const now = today();
    const date = new Date(now + "T12:00:00");
    let from = "",
      to = "";
    if (value === "month") ({ from, to } = monthRange());
    if (value === "previous") {
      date.setMonth(date.getMonth() - 1);
      ({ from, to } = monthRange(
        `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`,
      ));
    }
    if (value === "today") from = to = now;
    if (value === "yesterday") {
      date.setDate(date.getDate() - 1);
      from =
        to = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    }
    if (value === "week") {
      const day = date.getDay() || 7;
      date.setDate(date.getDate() - day + 1);
      from = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      to = now;
    }
    if (value === "range" || value === "specific") return;
    await this.store.load({ from, to });
  }
  async specificMonth(value: string) {
    this.month.set(value);
    if (value) await this.store.load(monthRange(value));
  }
  async applyFilters() {
    try {
      const v = this.filterForm.getRawValue();
      await this.store.load({
        text: v.text,
        kind: v.kind,
        category: v.category,
        min_cents: v.min ? parseMoney(v.min, true) : "",
        max_cents: v.max ? parseMoney(v.max, true) : "",
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar", { duration: 6000 });
    }
  }
  clearFilters() {
    this.filterForm.reset({
      text: "",
      kind: "",
      category: "",
      min: "",
      max: "",
    });
    void this.store.clearFilters();
  }
  removeChip(key: string) {
    if (key.startsWith("box:"))
      void this.store.load({
        boxes: this.store.query().boxes.filter((id) => id !== key.slice(4)),
      });
    else {
      void this.store.load({ [key]: key === "include_voided" ? false : "" });
      if (key === "text" || key === "kind" || key === "category")
        this.filterForm.controls[key].setValue("");
      if (key === "min_cents") this.filterForm.controls.min.setValue("");
      if (key === "max_cents") this.filterForm.controls.max.setValue("");
    }
  }
  boxFilter(id: string) {
    const q = this.store.query();
    void this.store.load({
      boxes: q.boxes.includes(id)
        ? q.boxes.filter((b) => b !== id)
        : [...q.boxes, id],
    });
  }
  openEntry(
    kind: Kind,
    initial?: EntryView,
    position?: { beforeId?: string; afterId?: string },
  ) {
    if (this.updater.locked() || this.store.saving()) return;
    const data: EntryData = {
      kind,
      initial,
      date: this.activeDate() || today(),
      ...position,
    };
    this.dialogs.open(EntryComponent, {
      data,
      disableClose: true,
      ariaLabelledBy: "entry-title",
      width: innerWidth >= 1100 ? "480px" : "560px",
      maxWidth: "calc(100vw - 32px)",
      maxHeight: "100dvh",
      height: innerWidth >= 1100 ? "100dvh" : undefined,
      panelClass: "entry-overlay",
      position: innerWidth >= 1100 ? { right: "0", top: "0" } : undefined,
      autoFocus: "first-tabbable",
    });
  }
  async move(e: EntryView, delta: number) {
    const list = this.entries(e.date);
    const i = list.findIndex((x) => x.id === e.id);
    const target = list[i + delta];
    if (!target || this.store.filtered()) return;
    await this.persistMove(
      e,
      delta < 0 ? target.id : null,
      delta > 0 ? target.id : null,
    );
  }
  async drop(event: CdkDragDrop<EntryView[]>) {
    if (event.previousIndex === event.currentIndex || this.store.filtered())
      return;
    const e = event.item.data as EntryView;
    const list = event.container.data.filter((x) => x.id !== e.id);
    const before = list[event.currentIndex]?.id ?? null;
    const after = before ? null : (list.at(-1)?.id ?? null);
    await this.persistMove(e, before, after);
  }
  async persistMove(
    e: EntryView,
    before_id: string | null,
    after_id: string | null,
  ) {
    try {
      await this.store.mutate({
        type: "move_entry",
        id: e.id,
        version: e.version,
        before_id,
        after_id,
      });
      this.store.highlight(e.id);
      this.snack.open("Orden actualizado.", "", { duration: 2500 });
    } catch (err) {
      this.snack.open(errorText(err), "Cerrar", { duration: 8000 });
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
      this.snack.open(errorText(err), "Cerrar", { duration: 8000 });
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
      this.snack.open(errorText(err), "Cerrar", { duration: 8000 });
    }
  }
  async reports() {
    try {
      const { ReportsComponent } = await import("./reports.component");
      this.dialogs.open(ReportsComponent, {
        width: "1240px",
        maxWidth: "calc(100vw - 48px)",
        height: "calc(100dvh - 48px)",
        maxHeight: "100dvh",
        disableClose: true,
        panelClass: "report-overlay",
      });
    } catch (e) {
      this.snack.open(errorText(e), "Cerrar", { duration: 8000 });
    }
  }
  async settings() {
    const { SettingsComponent } = await import("./settings.component");
    this.dialogs.open(SettingsComponent, {
      width: "840px",
      maxWidth: "calc(100vw - 32px)",
      maxHeight: "calc(100dvh - 32px)",
      disableClose: true,
    });
  }
  async history(id: string | null) {
    const { HistoryComponent } = await import("./history.component");
    this.dialogs.open(HistoryComponent, {
      data: { id },
      width: "800px",
      maxHeight: "90dvh",
    });
  }
  async recover() {
    try {
      if (!desktop)
        throw Error("Abre la aplicación de Windows para recuperar el libro.");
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
      await call("recover_book", { path });
      await this.store.load();
    } catch (e) {
      this.store.error.set(errorText(e));
    }
  }
}
