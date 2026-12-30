import { DeviceSettings } from "../device-preferences";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatDividerModule } from "@angular/material/divider";
import { MatTooltipModule } from "@angular/material/tooltip";
import { ConfirmComponent } from "../confirm.component";
import { DateFieldComponent } from "../date-field.component";
import { MoneyInputDirective } from "../money-input.directive";
import { normalizeSearch } from "../search-text";
import { MatSnackBar } from "@angular/material/snack-bar";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { ChangeDetectionStrategy } from "@angular/core";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatSelectModule } from "@angular/material/select";
import { MatInputModule } from "@angular/material/input";
import { MatCardModule } from "@angular/material/card";
import {
  Component,
  afterNextRender,
  viewChild,
  ElementRef,
  Injector,
  computed,
  inject,
  input,
  output,
  signal,
  DestroyRef,
  OnInit,
} from "@angular/core";
import { FormsModule, NgModel } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { BookService, SavedRefreshError, errorText } from "../book.service";
import { LicensingService } from "../licensing.service";
import { call, currentBookSession } from "../api";
import { attachmentFormats, attachmentSize } from "../movement-attachment";
import { dateLabel, inputMoney, money, parseMoney } from "../money";
import { Icon } from "../ui";
import {
  MAX_ATTACHMENT_BYTES,
  missing,
  kindLabels,
  type DocumentNote,
  type FileInfo,
  type Row,
} from "./model";

@Component({
  selector: "nx-thumb",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "aria-hidden": "true",
    "[class.pdf]": "file().mime==='application/pdf'",
  },
  imports: [Icon],
  template: `@if (url()) {
      <img alt="" [src]="url()" width="52" height="60" />
    } @else {
      <nx-icon name="file" /><span>{{ formats[file().mime].label }}</span>
    }`,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        flex: none;
        gap: 3px;
        height: 60px;
        width: 52px;
        color: var(--teal);
        background: var(--selected);
        border-radius: var(--radius-control);
      }
      :host(.pdf) {
        background: var(--danger-surface);
        color: var(--danger-text);
      }
      span {
        font: var(--mat-sys-label-small);
        letter-spacing: 0.5px;
      }
      img {
        object-fit: contain;
        border-radius: var(--radius-control);
      }
      nx-icon {
        height: 24px;
        width: 24px;
      }
    `,
  ],
})
class Thumb implements OnInit {
  readonly formats = attachmentFormats;
  file = input.required<FileInfo>();
  url = signal("");
  destroy = inject(DestroyRef);
  async ngOnInit() {
    const f = this.file();
    if (!f.mime.startsWith("image/") || f.size > 1500000) return;
    try {
      const b = await call<ArrayBuffer>("attachment_bytes", { id: f.id });
      if (this.destroy.destroyed) return;
      const url = URL.createObjectURL(new Blob([b], { type: f.mime }));
      this.url.set(url);
      this.destroy.onDestroy(() => URL.revokeObjectURL(url));
    } catch {
      /* Full preview provides an explicit retry. */
    }
  }
}
@Component({
  selector: "nx-documents",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatSelectModule,
    MatInputModule,
    MatCardModule,
    DateFieldComponent,
    MoneyInputDirective,
    MatProgressBarModule,
    FormsModule,
    Thumb,
    Icon,
    MatButtonToggleModule,
    MatDividerModule,
    MatTooltipModule,
  ],
  styleUrls: ["./shared.scss", "./documents.component.scss"],
  templateUrl: "./documents.component.html",
})
export class DocumentsComponent {
  rows = input.required<Row[]>();
  revision = input.required<string>();
  refresh = output();
  download = output<FileInfo[]>();
  open = output<Row>();
  store = inject(BookService);
  license = inject(LicensingService);
  dialogs = inject(MatDialog);
  destroy = inject(DestroyRef);
  session = currentBookSession();
  busy = signal(false);
  error = signal("");
  query = signal("");
  mode = signal("");
  grid = signal(true);
  category = signal("");
  limit = signal(18);
  readonly formats = attachmentFormats;
  readonly kinds = kindLabels;
  readonly maxBytes = MAX_ATTACHMENT_BYTES;
  readonly committed = signal(false);
  readonly readOnly = computed(
    () =>
      this.license.readOnly() ||
      this.store.refreshRequired() ||
      this.committed(),
  );
  readonly disabled = computed(() => this.busy() || this.readOnly());
  readonly moreFilters = signal(false);
  readonly filtered = computed(
    () => !!(this.mode() || this.query().trim() || this.category()),
  );
  readonly selected = signal(new Set<string>());
  readonly editing = signal<FileInfo | null>(null);
  readonly source = computed(
    () => this.files().find(({ f }) => f.id === this.editing()?.id)?.r,
  );
  readonly picked = computed(() =>
    this.files()
      .filter(({ f }) => this.selected().has(f.id))
      .map(({ f }) => f),
  );
  readonly bytes = computed(() =>
    this.picked().reduce((sum, f) => sum + f.size, 0),
  );
  readonly selectedInView = computed(() =>
    this.mode() === "missing"
      ? 0
      : this.visible().filter(({ f }) => this.selected().has(f.id)).length,
  );
  readonly hiddenCount = computed(
    () => this.picked().length - this.selectedInView(),
  );
  readonly pendingCount = computed(
    () => this.files().filter(({ f }) => !f.note?.verified).length,
  );
  readonly duplicates = computed(
    () => this.files().filter(({ f }) => this.repeated().has(f.digest)).length,
  );
  readonly missingCount = computed(() => this.rows().filter(missing).length);
  readonly indicators = computed(() => [
    {
      mode: "",
      label: "Documentos",
      count: this.files().length,
      icon: "folder",
    },
    {
      mode: "pending",
      label: "Sin verificar",
      count: this.pendingCount(),
      icon: "history",
    },
    {
      mode: "missing",
      label: "Gastos sin justificante",
      count: this.missingCount(),
      icon: "file",
    },
    {
      mode: "duplicate",
      label: "Contenido repetido",
      count: this.duplicates(),
      icon: "view",
    },
  ]);
  private readonly snack = inject(MatSnackBar);
  filter(mode: string) {
    this.mode.set(mode);
    this.limit.set(18);
  }
  clearSearch() {
    this.query.set("");
    this.limit.set(18);
    this.host.nativeElement
      .querySelector<HTMLInputElement>("input[type=search]")
      ?.focus();
  }
  resetFilters() {
    this.filter("");
    this.category.set("");
    this.clearSearch();
  }
  clearSelection() {
    this.selected.set(new Set());
  }
  selectVisible(checked: boolean) {
    const next = new Set(this.selected());
    for (const { f } of this.visible()) {
      if (checked) next.add(f.id);
      else next.delete(f.id);
    }
    this.selected.set(next);
  }
  amountError() {
    if (!this.note.amount.trim()) return "";
    try {
      parseMoney(this.note.amount, true);
      return "";
    } catch (e) {
      return errorText(e);
    }
  }
  mismatch() {
    if (!this.note.amount.trim() || this.amountError() || !this.source())
      return false;
    return parseMoney(this.note.amount, true) !== this.source()!.cents;
  }
  private original = "";
  private readonly issueDate = viewChild<NgModel>("issueDate");
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private listPosition = 0;
  note!: DocumentNote;
  dirty() {
    return (
      !this.committed() &&
      !!this.editing() &&
      (this.issueDate()?.invalid === true ||
        this.original !== JSON.stringify(this.note))
    );
  }
  readonly device = inject(DeviceSettings);
  money = (amount: string) =>
    this.device.value().privacy ? "••••" : money(amount);
  listState() {
    return {
      grid: this.grid(),
      mode: this.mode(),
      query: this.query(),
      category: this.category(),
      filters: this.moreFilters(),
      limit: this.limit(),
      selected: this.picked().map((f) => f.id),
      position: this.editing()
        ? this.listPosition
        : (this.host.nativeElement.closest(".page-content")?.scrollTop ?? 0),
      focus: this.editing()?.id,
    };
  }
  restore(state: ReturnType<DocumentsComponent["listState"]>) {
    this.editing.set(null);
    this.error.set("");
    this.committed.set(false);
    this.grid.set(state.grid);
    this.mode.set(state.mode);
    this.query.set(state.query);
    this.moreFilters.set(state.filters);
    if (this.categories().includes(state.category))
      this.category.set(state.category);
    this.limit.set(state.limit);
    const ids = new Set(this.files().map(({ f }) => f.id));
    this.selected.set(new Set(state.selected.filter((id) => ids.has(id))));
    this.listPosition = state.position;
    this.focusList(state.focus);
  }

  private showList() {
    const id = this.editing()?.id;
    this.editing.set(null);
    this.error.set("");
    this.focusList(id);
  }

  private focusList(id?: string) {
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const button = Array.from(
          host.querySelectorAll<HTMLButtonElement>("button[data-file]"),
        ).find((item) => item.dataset.file === id);
        (button ?? host.querySelector<HTMLElement>(".results h2"))?.focus({
          preventScroll: true,
        });
        host.closest(".page-content")?.scrollTo(0, this.listPosition);
      },
      { injector: this.injector },
    );
  }
  cancelEdit() {
    if (!this.dirty()) return this.showList();
    this.dialogs
      .open(ConfirmComponent, {
        width: "420px",
        maxWidth: "94vw",
        data: {
          title: "¿Descartar los cambios?",
          message: "Si vuelves a la lista, perderás los cambios de esta ficha.",
          action: "Descartar",
        },
      })
      .afterClosed()
      .subscribe((discard) => {
        if (discard && !this.destroy.destroyed) this.showList();
      });
  }
  date = dateLabel;
  size = attachmentSize;
  categories = computed(() =>
    [
      ...new Set(
        this.rows()
          .map((r) => r.category)
          .filter(Boolean),
      ),
    ].sort((a, b) => a.localeCompare(b, "es")),
  );
  files = computed(() =>
    this.rows().flatMap((r) => r.files.map((f) => ({ f, r }))),
  );
  repeated = computed(() => {
    const seen = new Set<string>(),
      dups = new Set<string>();
    for (const { f } of this.files()) {
      if (seen.has(f.digest)) dups.add(f.digest);
      seen.add(f.digest);
    }
    return dups;
  });
  private readonly term = computed(() => normalizeSearch(this.query()));
  matches(r: Row, f?: FileInfo) {
    return (
      (!this.category() || r.category === this.category()) &&
      normalizeSearch(
        [
          r.id,
          r.concept,
          r.notes,
          r.category,
          f?.name,
          f?.note?.reference,
          f?.note?.supplier,
          f?.note?.class,
        ].join(" "),
      ).includes(this.term())
    );
  }
  absent = computed(() =>
    this.rows().filter((r) => missing(r) && this.matches(r)),
  );
  visible = computed(() =>
    this.files().filter(
      ({ f, r }) =>
        this.matches(r, f) &&
        (!this.mode() ||
          (this.mode() === "duplicate" && this.repeated().has(f.digest)) ||
          (this.mode() === "pending" && !f.note?.verified) ||
          f.mime === this.mode() ||
          f.note?.class === this.mode()),
    ),
  );
  select(f: FileInfo) {
    const set = new Set(this.selected());
    if (set.has(f.id)) set.delete(f.id);
    else set.add(f.id);
    this.selected.set(set);
  }
  export() {
    if (this.picked().length && this.bytes() <= MAX_ATTACHMENT_BYTES)
      this.download.emit(this.picked());
  }
  edit(f: FileInfo) {
    this.note = {
      supplier: "",
      reference: "",
      class: "Factura",
      issued: "",
      verified: false,
      ...f.note,
      amount: f.note?.amount ? inputMoney(f.note.amount) : "",
    };
    this.original = JSON.stringify(this.note);
    const host = this.host.nativeElement;
    this.listPosition = host.closest(".page-content")?.scrollTop ?? 0;
    this.error.set("");
    this.editing.set(f);
    afterNextRender(
      () => {
        host.querySelector("h2")?.focus({ preventScroll: true });
        host.closest(".page-content")?.scrollTo(0, 0);
      },
      { injector: this.injector },
    );
  }
  async run(task: () => Promise<void>) {
    if (this.disabled()) return;
    this.busy.set(true);
    this.error.set("");
    try {
      await task();
    } catch (e) {
      if (e instanceof SavedRefreshError) {
        this.committed.set(true);
        this.focusRetry();
      }
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
  private focusRetry() {
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>("[data-retry]")
          ?.focus(),
      { injector: this.injector },
    );
  }

  async retryRead() {
    if (this.busy() || this.dirty()) return;
    this.busy.set(true);
    try {
      if ((await this.store.refresh()) !== "applied") throw new Error();
      if (this.destroy.destroyed || this.session !== currentBookSession())
        return;
      this.error.set("");
      this.refresh.emit();
    } catch {
      this.error.set(
        "El cambio está guardado. No se pudo actualizar el libro. Vuelve a intentarlo.",
      );
      this.focusRetry();
    } finally {
      this.busy.set(false);
    }
  }

  save(f: FileInfo) {
    if (this.issueDate()?.invalid || this.amountError()) return;
    return this.run(async () => {
      const amount = this.note.amount.trim()
        ? parseMoney(this.note.amount, true)
        : "";
      await this.store.mutate({
        type: "record_document",
        id: f.id,
        operation: crypto.randomUUID(),
        revision: this.revision(),
        note: { ...this.note, amount },
      });
      if (this.destroy.destroyed) return;
      this.snack.open("Ficha guardada.", "", { duration: 3000 });
      this.refresh.emit();
    });
  }
  async preview(f: FileInfo) {
    try {
      const { MovementAttachmentPreviewComponent } =
        await import("../movement-attachment-preview.component");
      if (!this.destroy.destroyed && this.session === currentBookSession())
        this.dialogs.open(MovementAttachmentPreviewComponent, {
          data: f,
          width: "860px",
          maxWidth: "96vw",
          height: "min(760px,94dvh)",
        });
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
  add(r: Row) {
    return this.run(async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        filters: [
          { name: "Documento", extensions: ["png", "jpg", "jpeg", "pdf"] },
        ],
      });
      if (
        typeof path !== "string" ||
        this.destroy.destroyed ||
        this.session !== currentBookSession()
      )
        return;
      await this.store.mutate({
        type: "add_attachment",
        entry: r.id,
        path,
        operation: crypto.randomUUID(),
      });
      this.refresh.emit();
    });
  }
}
