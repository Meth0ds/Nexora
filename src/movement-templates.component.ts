import { MovementSummaryComponent } from "./movement-summary.component";
import { MatCardModule } from "@angular/material/card";
import { MatAutocompleteModule } from "@angular/material/autocomplete";
import { TemplateSummaryComponent } from "./template-summary.component";
import { normalizeSearch } from "./search-text";
import { activeCategoryNames } from "./category-model";
import { MoneyInputDirective } from "./money-input.directive";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule } from "@angular/material/select";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FormsModule } from "@angular/forms";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
  MatDialogState,
} from "@angular/material/dialog";
import { MovementFeedback } from "./movement-feedback";
import { firstValueFrom } from "rxjs";
import { api } from "./api";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { ConfirmComponent } from "./confirm.component";
import { isOutgoing, kindLabels } from "./domain";
import { amountAfterSplit, parseAllocations } from "./entry-draft";
import { errorCode } from "./ipc-error";
import { inputMoney, MAX_AMOUNT_CENTS, money, parseMoney } from "./money";
import {
  inTemplateDirection,
  templateFromEntry,
  templateKinds,
  originNote,
} from "./movement-templates";
import type {
  Entry,
  MovementTemplate,
  MovementTemplateDraft,
  TemplateKind,
} from "./types";
import { ErrorMessage, Icon } from "./ui";
import { LicensingService } from "./licensing.service";
import { UpdaterService } from "./updater.service";

export interface MovementTemplatesData {
  direction?: "in" | "out";
  source?: Entry;
  createOnly?: boolean;
}

export const movementTemplatesDialog = {
  ariaLabelledBy: "movement-templates-title",
  width: "736px",
  height: "714px",
  maxWidth: "calc(100vw - 24px)",
  maxHeight: "calc(100dvh - 24px)",
  autoFocus: "first-heading",
  disableClose: true,
  delayFocusTrap: false,
} as const;

@Component({
  standalone: true,
  imports: [
    MovementSummaryComponent,
    MoneyInputDirective,
    MatCardModule,
    MatAutocompleteModule,
    TemplateSummaryComponent,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    FormsModule,
    ErrorMessage,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./movement-templates.component.html",
  styleUrl: "./movement-templates.component.scss",
})
export class MovementTemplatesComponent {
  private readonly ref = inject(
    MatDialogRef<MovementTemplatesComponent, MovementTemplate>,
  );
  private readonly dialogs = inject(MatDialog);
  private readonly feedback = inject(MovementFeedback);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly updater = inject(UpdaterService);
  readonly store = inject(BookService);
  readonly data = inject<MovementTemplatesData>(MAT_DIALOG_DATA);
  readonly kinds = templateKinds.filter((kind) =>
    inTemplateDirection(kind, this.data.direction),
  );
  readonly labels = kindLabels;
  readonly templates = signal<MovementTemplate[]>([]);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly error = signal("");
  readonly loadFailed = signal(false);
  readonly reloadRequired = signal(false);
  readonly committed = signal(false);
  readonly editing = signal(false);
  readonly editingExisting = signal(false);
  readonly search = signal("");
  readonly filterKind = signal<TemplateKind | "">("");
  private readonly licensing = inject(LicensingService);
  readonly writesBlocked = computed(
    () =>
      this.licensing.readOnly() ||
      this.busy() ||
      this.loading() ||
      this.reloadRequired() ||
      this.store.saving() ||
      this.store.refreshRequired() ||
      this.store.backupBlocked() ||
      this.updater.locked(),
  );
  readonly visible = computed(() => {
    const query = normalizeSearch(this.search());
    const kind = this.filterKind();
    return this.templates().filter(
      (template) =>
        this.kinds.includes(template.kind) &&
        (!kind || template.kind === kind) &&
        [template.name, template.concept, template.category].some((value) =>
          normalizeSearch(value ?? "").includes(query),
        ),
    );
  });
  readonly draft = signal(templateFromEntry(this.data.source));
  private readonly categories = computed(() => {
    const book = this.store.book();
    return book ? activeCategoryNames(book) : [];
  });
  readonly suggestions = computed(() => {
    const term = normalizeSearch(this.draft().category);
    return this.categories().filter((name) =>
      normalizeSearch(name).includes(term),
    );
  });
  readonly fixed = signal(false);
  readonly amount = signal("");
  readonly amounts = signal<Record<string, string>>({});
  readonly outgoing = computed(() => isOutgoing(this.draft().kind));
  readonly collection = computed(() => this.draft().kind === "collection");
  readonly grouped = computed(
    () => this.collection() && this.draft().boxes.length > 1,
  );
  readonly perBox = computed(
    () => this.grouped() && this.draft().split && this.fixed(),
  );
  readonly boxOptions = computed(() =>
    (this.store.book()?.boxes ?? []).filter(
      (box) => box.active || this.draft().boxes.includes(box.id),
    ),
  );
  readonly total = computed(() => {
    try {
      return money(this.readAllocations().total);
    } catch {
      return "—";
    }
  });
  private original?: MovementTemplate;
  private baseline = "";

  constructor() {
    this.ref
      .backdropClick()
      .pipe(takeUntilDestroyed())
      .subscribe(() => void this.close());
    this.ref
      .keydownEvents()
      .pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          this.dialogs.openDialogs.at(-1) === this.ref
        ) {
          event.preventDefault();
          void this.close();
        }
      });
    if (this.data.source || this.data.createOnly) this.edit();
    else void this.load();
  }

  private async load(focusTarget?: string) {
    if (this.loading()) return;
    this.loading.set(true);
    try {
      if (
        this.committed() &&
        this.store.refreshRequired() &&
        !(await this.store.load())
      )
        throw new Error(
          "No se ha podido actualizar el libro. Vuelve a intentarlo.",
        );
      const templates = await api.movementTemplates();
      if (this.destroy.destroyed) return;
      this.templates.set(templates);
      this.editing.set(false);
      this.loadFailed.set(false);
      this.reloadRequired.set(false);
      this.committed.set(false);
      this.error.set("");
      if (focusTarget) this.focusAfterRender(focusTarget);
    } catch (error) {
      if (this.destroy.destroyed) return;
      this.error.set(errorText(error));
      this.loadFailed.set(true);
      this.focusAfterRender("[data-template-reload]");
    } finally {
      this.loading.set(false);
    }
  }

  retryLoad() {
    if (!this.busy()) void this.load("[data-template-search]");
  }

  clearFilters() {
    this.filterKind.set("");
    this.search.set("");
    this.focusAfterRender("[data-template-search]");
  }

  edit(template?: MovementTemplate) {
    if (this.writesBlocked()) return;
    this.original = template;
    this.editingExisting.set(!!template);
    const draft = template ?? templateFromEntry(this.data.source);
    this.draft.set(draft);
    this.fixed.set(draft.fixed_cents !== null);
    this.amount.set(draft.fixed_cents ? inputMoney(draft.fixed_cents) : "");
    this.amounts.set(
      Object.fromEntries(
        draft.allocations.map((a) => [a.box_id, inputMoney(a.cents)]),
      ),
    );
    this.baseline = this.snapshot();
    this.error.set("");
    this.editing.set(true);
    this.focusAfterRender("[data-template-name]");
  }

  update(patch: Partial<MovementTemplateDraft>) {
    if (
      this.perBox() &&
      (patch.split === false || (patch.kind && patch.kind !== "collection"))
    ) {
      this.amount.set(
        amountAfterSplit(this.draft().boxes, this.amounts(), this.amount()),
      );
    }
    // The boxes money comes from and the one it leaves from are different
    // answers: crossing over starts again.
    if (patch.kind && isOutgoing(patch.kind) !== this.outgoing())
      patch = { ...patch, boxes: [] };
    this.draft.update((draft) => ({ ...draft, ...patch }));
  }

  toggleBox(id: string, checked: boolean) {
    const previous = this.draft().boxes;
    const selected = new Set(previous);
    if (checked) selected.add(id);
    else selected.delete(id);
    const boxes = this.boxOptions()
      .filter((b) => selected.has(b.id))
      .map((b) => b.id);
    if (this.draft().split) {
      if (previous.length === 1 && boxes.length === 2)
        this.setAmount(previous[0], this.amount());
      if (previous.length === 2 && boxes.length === 1)
        this.amount.set(this.amounts()[boxes[0]] ?? "");
    }
    this.update({ boxes });
  }

  setAmount(id: string, value: string) {
    this.amounts.update((amounts) => ({ ...amounts, [id]: value }));
  }

  needsBoxes(template: MovementTemplate) {
    if (isOutgoing(template.kind)) return false;
    const boxes = this.store.book()?.boxes ?? [];
    return template.boxes.some(
      (id) => !boxes.some((box) => box.id === id && box.active),
    );
  }

  originNote(template: MovementTemplate) {
    return originNote(template, this.store.book()?.boxes ?? []);
  }

  use(template: MovementTemplate) {
    if (!this.writesBlocked()) this.ref.close(template);
  }

  private readAllocations() {
    const { allocations, errors, cents } = parseAllocations(
      this.draft().boxes,
      this.amounts(),
    );
    const error = Object.values(errors)[0];
    if (error) throw new Error(error);
    if (BigInt(cents) > MAX_AMOUNT_CENTS)
      throw new Error("La suma del reparto supera 90.000.000.000 €.");
    return { allocations, total: cents };
  }

  async save() {
    if (this.writesBlocked() || this.ref.getState() !== MatDialogState.OPEN)
      return;
    this.error.set("");
    try {
      const current = this.draft();
      const name = current.name.trim();
      const concept = current.concept.trim();
      if (!name) throw new Error("Escribe un nombre para la plantilla.");
      if (!this.collection() && !concept)
        throw new Error("Escribe un concepto para esta clase de movimiento.");
      const boxes = this.collection() || this.outgoing() ? current.boxes : [];
      if (
        this.collection() &&
        (!boxes.length ||
          this.boxOptions().some(
            (box) => boxes.includes(box.id) && !box.active,
          ))
      )
        throw new Error(
          "Selecciona únicamente cajas activas para la plantilla.",
        );
      const distribution = this.perBox() ? this.readAllocations() : undefined;
      const draft: MovementTemplateDraft = {
        name,
        kind: current.kind,
        concept,
        category: current.category,
        notes: current.notes,
        boxes,
        split: this.collection() && (!this.grouped() || current.split),
        fixed_cents: this.fixed()
          ? (distribution?.total ?? parseMoney(this.amount()))
          : null,
        allocations: distribution?.allocations ?? [],
      };
      this.busy.set(true);
      await this.store.mutate({
        type: "save_movement_template",
        id: this.original?.id ?? null,
        version: this.original?.version ?? null,
        draft,
      });
      if (this.destroy.destroyed) return;
      this.feedback.success("Plantilla guardada.");
      if (this.data.source || this.data.createOnly) this.ref.close();
      else {
        this.editing.set(false);
        this.committed.set(true);
        await this.load(this.editControl(this.original));
      }
    } catch (error) {
      this.handleWriteError(error);
    } finally {
      this.busy.set(false);
    }
  }

  async remove(template: MovementTemplate) {
    if (this.writesBlocked()) return;
    const confirmed = await this.confirm(
      "¿Eliminar esta plantilla?",
      `Se eliminará «${template.name}». Los movimientos que se hayan registrado con ella se conservan.`,
      "Eliminar",
    );
    if (!confirmed || this.destroy.destroyed || this.writesBlocked()) return;
    const visible = this.visible();
    const index = visible.findIndex((item) => item.id === template.id);
    const adjacent = visible[index + 1] ?? visible[index - 1];
    this.busy.set(true);
    this.error.set("");
    try {
      await this.store.mutate({
        type: "delete_movement_template",
        id: template.id,
        version: template.version,
      });
      if (this.destroy.destroyed) return;
      this.feedback.success("Plantilla eliminada.");
      this.committed.set(true);
      await this.load(
        adjacent ? this.editControl(adjacent) : "[data-template-search]",
      );
    } catch (error) {
      this.handleWriteError(error);
    } finally {
      this.busy.set(false);
    }
  }

  private handleWriteError(error: unknown) {
    if (this.destroy.destroyed) return;
    this.committed.set(error instanceof SavedRefreshError);
    this.reloadRequired.set(
      this.committed() || errorCode(error) === "CONFLICT",
    );
    if (this.committed()) this.editing.set(false);
    this.error.set(errorText(error));
    this.focusAfterRender(
      this.reloadRequired()
        ? "[data-template-reload]"
        : "[data-template-error]",
    );
  }

  async close() {
    if (this.busy() || this.dialogs.openDialogs.at(-1) !== this.ref) return;
    if (
      this.editing() &&
      this.snapshot() !== this.baseline &&
      !(await this.confirm(
        "¿Descartar los cambios?",
        "La plantilla todavía no se ha guardado.",
        "Descartar",
      ))
    )
      return;
    if (this.destroy.destroyed) return;
    if (!this.editing() || this.data.source || this.data.createOnly)
      this.ref.close();
    else {
      this.editing.set(false);
      if (this.reloadRequired() || this.loadFailed()) {
        this.focusAfterRender("[data-template-reload]");
      } else {
        this.error.set("");
        this.focusAfterRender(this.editControl(this.original));
      }
    }
  }

  private editControl(template?: MovementTemplate) {
    return template
      ? `[data-template-edit="${CSS.escape(template.id)}"]`
      : "[data-template-new]";
  }

  private focusAfterRender(selector: string) {
    afterNextRender(
      () => {
        if (
          this.dialogs.openDialogs.at(-1) !== this.ref ||
          this.ref.getState() !== MatDialogState.OPEN
        )
          return;
        const panel = this.host.nativeElement;
        const target = panel.querySelector<HTMLElement>(selector);
        if (target && !target.matches(":disabled")) target.focus();
        else
          panel.querySelector<HTMLElement>("[data-template-search]")?.focus();
      },
      { injector: this.injector },
    );
  }

  private snapshot() {
    return JSON.stringify([
      this.draft(),
      this.fixed(),
      this.amount(),
      this.amounts(),
    ]);
  }

  private confirm(title: string, message: string, action: string) {
    return firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          width: "440px",
          data: { title, message, action },
        })
        .afterClosed(),
    );
  }
}
