import { MatFormFieldModule } from "@angular/material/form-field";
import { MatSelectModule } from "@angular/material/select";
import { MatInputModule } from "@angular/material/input";
import { MatCardModule } from "@angular/material/card";
import {
  afterNextRender,
  ElementRef,
  Injector,
  Signal,
  viewChild,
  Component,
  computed,
  inject,
  signal,
  DestroyRef,
  ChangeDetectionStrategy,
} from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { ConfirmComponent } from "../confirm.component";
import { FormsModule } from "@angular/forms";
import { ActivatedRoute, ROUTER_OUTLET_DATA, Router } from "@angular/router";
import { MatDividerModule } from "@angular/material/divider";
import { PackageComponent } from "./package.component";
import { MatExpansionModule } from "@angular/material/expansion";
import { MatTableModule } from "@angular/material/table";
import { MatMenuModule } from "@angular/material/menu";
import { difference, controlSummary } from "../control-model";
import type { WorkspaceContext } from "./routes";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import { PeriodPickerComponent } from "./period-picker.component";
import { BookService, errorText } from "../book.service";
import { DeviceSettings } from "../device-preferences";
import { Icon } from "../ui";
import { call, currentBookSession, saveFile } from "../api";
import {
  dateLabel,
  money,
  today,
  monthRange,
  isBookDate,
  shiftBookDay,
} from "../money";
import {
  sections,
  prior,
  periods,
  missing,
  outgoing,
  delta,
  type Summary,
  type Section,
  type FileInfo,
  type Row,
  type Page,
  type Cursor,
  type Period,
} from "./model";
import { catalog, columns, table } from "./reports";
import { generate } from "./export-client";
import type { Format } from "./export";
import { readOptions, saveOptions } from "./preferences";
import { tasks } from "./tasks";
import { DayCalendarComponent } from "./day-calendar.component";
import { closureState, dayStates, type ClosedDay } from "./day-marks";
import { OverviewComponent } from "./overview.component";
import { DocumentsComponent } from "./documents.component";
@Component({
  selector: "nx-operations",
  host: { role: "main", "aria-labelledby": "operations-title" },
  imports: [
    MatFormFieldModule,
    MatSelectModule,
    MatInputModule,
    MatCardModule,
    FormsModule,
    PackageComponent,
    MatDividerModule,
    MatExpansionModule,
    MatTableModule,
    MatMenuModule,
    MatButtonModule,
    MatCheckboxModule,
    MatProgressBarModule,
    Icon,
    MatTooltipModule,
    PeriodPickerComponent,
    DayCalendarComponent,
    DocumentsComponent,
    OverviewComponent,
  ],
  templateUrl: "./operations.component.html",
  styleUrls: ["./shared.scss", "./operations.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OperationsComponent {
  moreDays = (n: number) => n + 30;

  today = today;
  priorMonth = () => periods(2)[0];
  private readonly dialogs = inject(MatDialog);
  readonly documents = viewChild(DocumentsComponent);
  async canLeave() {
    if (this.destroy.destroyed || this.session !== currentBookSession())
      return true;
    if (
      this.documents()?.busy() ||
      this.progress() === "Elige dónde guardar el archivo"
    )
      return false;
    const dirty =
      this.documents()?.dirty() ||
      (this.section() === "automation" &&
        JSON.stringify(this.options()) !== JSON.stringify(this.config));
    if (!dirty) return true;
    if (this.dialogs.openDialogs.length) return false;
    return !!(await firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          width: "420px",
          maxWidth: "94vw",
          closeOnNavigation: false,
          data: {
            title: "¿Descartar los cambios?",
            message:
              "Si sales ahora, perderás los cambios que aún no has guardado.",
            action: "Descartar",
          },
        })
        .afterClosed(),
    ));
  }
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private context = inject(ROUTER_OUTLET_DATA) as Signal<WorkspaceContext>;
  get data() {
    return this.context();
  }
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private summaryPosition = 0;
  private summaryFocus?: HTMLElement;
  closures = computed(
    () =>
      this.snapshot()
        ?.closures.map(difference)
        .sort((a, b) => b.date.localeCompare(a.date)) ?? [],
  );
  totals = computed(() => controlSummary(this.closures()));
  headers = computed(() => this.preview()[0].map((_, i) => "column" + i));
  previewRows = computed(() =>
    this.preview()
      .slice(1, 51)
      .map((row) =>
        row.map((cell, index) =>
          this.visibleCell(cell, this.preview()[0][index]),
        ),
      ),
  );
  visibleCell(cell: string, header?: string) {
    const amount =
      /[€%]/.test(cell) || (header === "Reparto en céntimos" && cell !== "");
    return this.device.value().privacy && amount ? "••••" : cell;
  }
  store = inject(BookService);
  destroy = inject(DestroyRef);
  device = inject(DeviceSettings);
  book = this.store.book()!;
  session = currentBookSession();
  id = this.book.book_id || "";
  section = signal(this.route.snapshot.routeConfig!.path as Section);

  catalog = catalog;
  isAmount = (value?: string) => /[€%]/.test(value ?? "");
  /** On screen, dates read as in the rest of Nexora; files keep theirs. */
  readable = (value?: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value ?? "") ? dateLabel(value!) : value;
  /** Favourites first; the rest keep the order of the catalogue. */
  shelf = computed(() => {
    const favorite = (name: string) => this.options().favorites.includes(name);
    return [
      ...catalog.filter(favorite),
      ...catalog.filter((name) => !favorite(name)),
    ];
  });
  columns = columns;
  options = signal(readOptions(this.id));
  config = structuredClone(this.options());
  initial = this.store.query();
  readonly period = signal<Period>({
    from: this.initial.from || monthRange().from,
    to: this.initial.to || monthRange().to,
  });
  snapshot = signal<Summary | null>(null);
  previous = signal<Summary | null>(null);
  rows = signal<Row[]>([]);
  cursor = signal<Cursor | null>(null);
  busy = signal(false);
  message = signal("");
  error = signal("");
  progress = signal("");
  generation = 0;
  readonly daysPending = computed(
    () =>
      this.closures().filter((d) => d.state === "review" || d.residual !== 0n)
        .length,
  );
  title = computed(() => sections.find((s) => s[0] === this.section())![1]);
  tasks = computed(() =>
    tasks(
      this.book,
      this.options(),
      this.snapshot(),
      this.data.closing(),
      this.data.recurring(),
    ),
  );
  active = computed(() =>
    this.tasks().filter(
      (t) => t.urgent || !(this.options().deferred[t.id] > today()),
    ),
  );
  readonly chosenDay = signal("");
  closureLabel = (day: ClosedDay) => dayStates[closureState(day)];
  drill = signal("");
  filter = signal<(r: Row) => boolean>(() => true);
  detail = computed(() =>
    this.rows().filter((r) => !r.voided && this.filter()(r)),
  );
  limit = signal(30);
  report = signal(1);
  preview = computed(() =>
    this.snapshot()
      ? table(
          this.report(),
          this.snapshot()!,
          this.report() === 9 ? this.rows() : this.rows().slice(0, 100),
          this.options().columns,
        )
      : [],
  );
  readonly pack = viewChild(PackageComponent);
  heading = "";
  logo?: Uint8Array;
  date = dateLabel;

  delta = delta;

  money = (n: string | bigint) =>
    this.device.value().privacy ? "••••" : money(n);
  controller?: AbortController;
  constructor() {
    this.destroy.onDestroy(() => {
      this.generation++;
      this.controller?.abort();
    });
    afterNextRender(() =>
      this.host.nativeElement
        .querySelector("h1")
        ?.focus({ preventScroll: true }),
    );
    if (this.section() !== "automation") {
      const params = this.route.snapshot.queryParamMap;
      const from = params.get("from"),
        to = params.get("to");
      if (params.get("monthly") === "1") this.report.set(2);
      if (from && to && isBookDate(from) && isBookDate(to) && from <= to)
        void this.setRange({ from, to });
      else void this.load();
    }
  }
  check(token: number) {
    if (
      this.destroy.destroyed ||
      token !== this.generation ||
      this.session !== currentBookSession()
    )
      throw Error("La operación se ha cancelado.");
  }
  async run(work: (token: number) => Promise<void>) {
    if (this.busy()) return;
    const token = ++this.generation;
    this.error.set("");
    this.message.set("");
    this.busy.set(true);
    try {
      await work(token);
    } catch (e) {
      if (token === this.generation) {
        if (this.section() === "documents" && this.cursor())
          this.snapshot.set(null);
        this.error.set(errorText(e));
      }
    } finally {
      if (token === this.generation) {
        this.busy.set(false);
        this.progress.set("");
      }
    }
  }
  cancel() {
    this.controller?.abort();
    if (this.section() === "documents" && this.cursor())
      this.snapshot.set(null);
    this.generation++;
    this.busy.set(false);
    this.loading.set(false);
    this.progress.set("");
    this.message.set("Operación cancelada.");
  }
  readonly loading = signal(false);
  /** The last period chosen wins, even if the previous one is still arriving. */
  setRange(p: Period) {
    this.period.set(p);
    if (this.loading()) {
      this.generation++;
      this.busy.set(false);
    }
    return this.load();
  }
  request<T>(
    mode: string,
    p: Period,
    revision?: string,
    cursor?: Cursor | null,
  ) {
    return call<T>("operations", {
      scope: { mode, from: p.from, to: p.to, revision, cursor },
    });
  }
  async reloadDocuments() {
    const state = this.documents()?.listState();
    await this.load();
    if (
      !this.destroy.destroyed &&
      state &&
      this.snapshot() &&
      !this.busy() &&
      !this.error()
    ) {
      afterNextRender(() => this.documents()?.restore(state), {
        injector: this.injector,
      });
    }
  }

  async load() {
    if (this.busy()) return;
    this.loading.set(true);
    const current = this.generation + 1;
    try {
      await this.read();
    } finally {
      if (this.generation === current) this.loading.set(false);
    }
  }
  private async read() {
    await this.run(async (token) => {
      // Fast responses can reuse the same child between renders. Never
      // carry attachment permissions into a newly loaded snapshot.
      this.pack()?.resetSelection();
      this.documents()?.clearSelection();
      this.snapshot.set(null);
      const p = this.period();
      if (!isBookDate(p.from) || !isBookDate(p.to) || p.from > p.to)
        throw Error("Selecciona un intervalo válido.");
      this.previous.set(null);
      this.rows.set([]);
      this.drill.set("");
      const s = await this.request<Summary>("summary", p);
      this.check(token);
      if (this.section() === "days") {
        this.cursor.set(null);
        this.snapshot.set(s);
        return;
      }
      const page = await this.request<Page>(
        this.section() === "documents" ? "documents" : "page",
        p,
        s.revision,
      );
      this.check(token);
      if (this.section() === "overview" && this.options().recent) {
        const needed = Math.min(5, s.total.count);
        let active = page.rows.filter((row) => !row.voided).length;
        while (active < needed && page.cursor) {
          const next = await this.nextPage(s, page.cursor, token);
          page.rows.push(...next.rows);
          active += next.rows.filter((row) => !row.voided).length;
          page.cursor = next.cursor;
        }
      }
      this.cursor.set(page.cursor);
      this.rows.set(page.rows);
      this.snapshot.set(s);
      if (this.section() === "overview" && p.from > "1900-01-01") {
        const before = await this.request<Summary>(
          "summary",
          prior(p),
          s.revision,
        );
        this.check(token);
        this.previous.set(before);
      }
      if (this.section() === "analysis" && this.report() === 8)
        await this.activity(token);
      if (
        this.section() === "documents" ||
        (this.section() === "analysis" && this.report() === 9)
      )
        await this.complete(token);
    });
  }
  async activity(token: number) {
    const s = this.snapshot()!;
    if (s.events) return;
    const { events } = await this.request<Pick<Summary, "events">>(
      "activity",
      s,
      s.revision,
    );
    this.check(token);
    this.snapshot.set({ ...s, events: events || [] });
  }
  private async nextPage(s: Summary, cursor: Cursor, token: number) {
    this.check(token);
    const page = await this.request<Page>(
      this.section() === "documents" ? "documents" : "page",
      s,
      s.revision,
      cursor,
    );
    this.check(token);
    if (
      page.cursor &&
      (!page.rows.length ||
        page.cursor.every((part, index) => part === cursor[index]))
    )
      throw new Error(
        "No se pudo avanzar a la siguiente página. Actualiza el periodo.",
      );
    return page;
  }
  async more(token: number) {
    const cursor = this.cursor();
    if (!cursor) return;
    const page = await this.nextPage(this.snapshot()!, cursor, token);
    this.cursor.set(page.cursor);
    this.rows.update((rows) => rows.concat(page.rows));
  }
  async complete(token: number) {
    if (!this.cursor()) return;
    const s = this.snapshot()!,
      acc = this.rows().slice();
    let cursor = this.cursor();
    while (cursor) {
      this.progress.set(acc.length + " registros leídos");
      const page = await this.nextPage(s, cursor, token);
      acc.push(...page.rows);
      cursor = page.cursor;
    }
    this.rows.set(acc);
    this.cursor.set(null);
  }
  switch(section: Section, monthly = false) {
    const range = monthly ? periods(2)[0] : this.snapshot();
    const queryParams = range
      ? { from: range.from, to: range.to, monthly: monthly ? 1 : null }
      : {};
    return this.router.navigate(["/", section], { queryParams });
  }
  go(target: string) {
    if (target === "tasks" || target === "automation") {
      void this.switch(target);
      return;
    }
    if (target === "close") {
      this.data.open("closeToday");
      return;
    }
    if (target === "differences" || target === "compare") {
      const { from, to } = this.snapshot()!;
      this.data.open({ target, period: { from, to } });
      return;
    }
    if (target === "missing") {
      void this.show("Gastos sin justificante", missing);
      return;
    }
    if (target === "monthly" || target === "advisor") {
      void this.switch(target === "monthly" ? "analysis" : "package", true);
      return;
    }
    this.data.open(target);
  }
  /** Jornadas only reads the summary: the rows of a day arrive when asked. */
  dayMovements(date: string) {
    return this.show(
      dateLabel(date),
      (row) => row.date === date,
      async (token) => {
        const scope = { ...this.snapshot()!, from: date, to: date };
        const rows: Row[] = [];
        let page = await this.request<Page>("page", scope, scope.revision);
        this.check(token);
        rows.push(...page.rows);
        while (page.cursor) {
          page = await this.nextPage(scope, page.cursor, token);
          rows.push(...page.rows);
        }
        this.rows.set(rows);
      },
    );
  }
  async show(
    label: string,
    fn: (r: Row) => boolean,
    prepare?: (token: number) => Promise<void>,
  ) {
    const host = this.host.nativeElement;
    const active = host.ownerDocument.activeElement;
    this.summaryFocus =
      active instanceof HTMLElement && host.contains(active)
        ? active
        : undefined;
    this.summaryPosition = host.querySelector(".page-content")?.scrollTop ?? 0;
    this.filter.set(fn);
    this.drill.set(label);
    this.limit.set(30);
    await this.run(async (token) => {
      await prepare?.(token);
      while (this.cursor() && this.detail().length < this.limit())
        await this.more(token);
    });
    if (this.destroy.destroyed) return;
    afterNextRender(
      () => {
        const title = host.querySelector<HTMLElement>("#movement-detail-title");
        if (!title || this.dialogs.openDialogs.length) return;
        title.focus({ preventScroll: true });
        host.querySelector(".page-content")?.scrollTo(0, 0);
      },
      { injector: this.injector },
    );
  }
  backToSummary() {
    this.drill.set("");
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const target = this.summaryFocus?.isConnected
          ? this.summaryFocus
          : host.querySelector("h1");
        target?.focus({ preventScroll: true });
        host.querySelector(".page-content")?.scrollTo(0, this.summaryPosition);
        this.summaryFocus = undefined;
      },
      { injector: this.injector },
    );
  }
  moreDetail() {
    this.limit.update((n) => n + 30);
    return this.run(async (token) => {
      while (this.cursor() && this.detail().length < this.limit())
        await this.more(token);
    });
  }
  metric(kind: string) {
    if (kind === "income")
      return this.show(
        "Entradas",
        (r) => !outgoing(r) && !r.kind.startsWith("adjustment"),
      );
    if (kind === "outgoing") return this.show("Salidas", outgoing);
    return this.show("Movimientos del periodo", () => true);
  }
  category(name: string) {
    return this.show(
      name || "Sin categoría",
      (r) => outgoing(r) && r.category === name,
    );
  }
  day(date: string) {
    return this.show(dateLabel(date), (r) => r.date === date);
  }
  persist() {
    try {
      if (!this.id) throw Error("No se ha identificado el libro.");
      saveOptions(this.id, this.config);
      this.options.set(structuredClone(this.config));
      this.message.set("Preferencias guardadas en este equipo.");
      this.error.set("");
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
  toggle(field: "favorites" | "columns", name: string) {
    const list = this.config[field];
    if (field === "columns" && list.length === 1 && list[0] === name) return;
    this.config[field] = list.includes(name)
      ? list.filter((x) => x !== name)
      : [...list, name];
    this.persist();
  }
  defer(id: string) {
    this.config.deferred[id] =
      this.options().deferred[id] > today()
        ? ""
        : shiftBookDay(today(), 1) || "";
    this.persist();
  }
  history = computed(() =>
    Object.entries(this.options().done).sort((a, b) =>
      b[1].localeCompare(a[1]),
    ),
  );
  choose(i: number) {
    if (i === 10) this.go("compare");
    else {
      this.report.set(i);
      if (i === 9) void this.run((t) => this.complete(t));
      if (i === 8) void this.run((t) => this.activity(t));
    }
  }
  async readLogo(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    this.logo = undefined;
    try {
      if (file.size > 500000 || file.type !== "image/png")
        throw Error("Usa un PNG de hasta 500 kB.");
      const raw = new Uint8Array(await file.arrayBuffer());
      if (
        raw.length < 24 ||
        ![137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => raw[i] === v)
      )
        throw Error("El archivo no es un PNG válido.");
      const d = new DataView(raw.buffer);
      if (d.getUint32(16) > 1600 || d.getUint32(20) > 1600)
        throw Error("El logotipo supera 1600 píxeles.");
      this.logo = raw;
      this.message.set("Logotipo preparado para el PDF.");
      this.error.set("");
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
  preparePackage() {
    return this.run(async (token) => {
      await this.complete(token);
      this.check(token);
      this.pack()?.advance();
    });
  }
  export(
    format: Format | "zip",
    selected?: FileInfo[],
    attachments: FileInfo[] = [],
  ) {
    if (!this.snapshot()) return;
    return this.run(async (token) => {
      if (
        (format === "zip" && !selected) ||
        (format !== "zip" && this.report() === 8)
      )
        await this.activity(token);
      const s = this.snapshot()!;
      const cancel = () => this.check(token);
      const read = (id: string) =>
        call<ArrayBuffer>("attachment_bytes", { id });
      this.controller = new AbortController();
      cancel();
      if (!selected && (format === "zip" || [0, 8, 9].includes(this.report())))
        await this.complete(token);
      const options = { s, heading: this.heading, logo: this.logo };
      const title = selected
        ? "Documentos"
        : format === "zip"
          ? "Asesoria"
          : catalog[this.report()];
      this.progress.set("Preparando " + title);
      if (
        format === "zip" &&
        !selected &&
        this.rows().filter((r) => !r.voided).length !== s.total.count
      )
        throw Error(
          "La revisión está incompleta. Vuelve a aplicar las fechas.",
        );
      const bytes = await generate(
        {
          format,
          title,
          options,
          report: this.report(),
          columns: this.options().columns,
          rows:
            format === "zip" || [0, 8, 9].includes(this.report())
              ? this.rows()
              : [],
          files: selected ?? attachments,
          onlyFiles: !!selected,
        },
        read,
        this.controller.signal,
      );
      cancel();
      await this.request("verify", s, s.revision);
      cancel();
      this.progress.set("Elige dónde guardar el archivo");
      if (
        !(await saveFile(
          title.replaceAll(" ", "_") + "_" + s.from + "_" + s.to + "." + format,
          new Uint8Array(bytes),
          this.session,
        ))
      )
        return;
      cancel();
      if (
        !selected &&
        (format === "zip" || this.report() === 2) &&
        s.from === monthRange(s.from.slice(0, 7)).from &&
        s.to === monthRange(s.from.slice(0, 7)).to
      ) {
        this.config.done[
          (format === "zip" ? "advisor-" : "monthly-") + s.from.slice(0, 7)
        ] = today();
        this.persist();
      }
      this.message.set("Archivo guardado en este equipo.");
    });
  }
}
