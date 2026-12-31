import { MovementSummaryComponent } from "./movement-summary.component";
import { entryKeys, saveKey } from "./platform";
import { DeviceSettings, rememberChoice } from "./device-preferences";
import {
  activeCategoryNames,
  categoryName,
  suggestedCategory,
} from "./category-model";
import { movementWarning } from "./movement-review";
import { DeferredLoad } from "./deferred-load";
import {
  amountAfterSplit,
  parseAllocations,
  validateEntryDraft,
} from "./entry-draft";
import { EntryPositions } from "./entry-positions";
import { DateFieldComponent } from "./date-field.component";
import { MoneyInputDirective } from "./money-input.directive";
import { MatSelectModule } from "@angular/material/select";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatInputModule } from "@angular/material/input";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import {
  MAT_TOOLTIP_DEFAULT_OPTIONS,
  MatTooltip,
  MatTooltipModule,
} from "@angular/material/tooltip";
import { MatButtonModule } from "@angular/material/button";
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  ChangeDetectionStrategy,
  computed,
  inject,
  signal,
  OnDestroy,
  HostListener,
  viewChild,
  viewChildren,
} from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import {
  ReactiveFormsModule,
  FormControl,
  FormGroup,
  FormGroupDirective,
} from "@angular/forms";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogRef,
  MatDialogState,
} from "@angular/material/dialog";
import { MovementFeedback } from "./movement-feedback";
import type { ErrorStateMatcher } from "@angular/material/core";
import {
  MatAutocompleteModule,
  MatAutocompleteTrigger,
} from "@angular/material/autocomplete";
import {
  MatExpansionModule,
  MatExpansionPanel,
} from "@angular/material/expansion";
import { firstValueFrom, Subscription } from "rxjs";
import { Icon, ErrorMessage } from "./ui";
import { ConfirmComponent } from "./confirm.component";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { desktop, previewOnly } from "./api";
import { errorCode } from "./ipc-error";
import { LicensingService } from "./licensing.service";
import { MovementAttachmentsComponent } from "./movement-attachments.component";
import { UpdaterService } from "./updater.service";
import { isOutgoing, kindLabels, sign } from "./domain";
import {
  inputMoney,
  isNegative,
  money,
  parseMoney,
  today,
  dateLabel,
} from "./money";
import { movementSeed } from "./movement-templates";
import type { Entry, Kind, MovementTemplate } from "./types";

export interface EntryData {
  kind: Kind;
  date?: string;
  initial?: Entry;
  duplicate?: Entry;
  template?: MovementTemplate;
  allocationOnly?: boolean;
  beforeId?: string;
  afterId?: string;
  restoreReading?: () => void;
  reveal?: (date: string, id: string) => void;
  /** Report a new movement that belongs to the current view. Returns whether the list will show it. */
  created?: (date: string, id: string) => boolean;
}
@Component({
  standalone: true,
  host: { class: "entry-panel", "(keydown)": "onSaveKey($event)" },
  imports: [
    MovementSummaryComponent,
    DeferredLoad,
    DateFieldComponent,
    MoneyInputDirective,
    MatButtonModule,
    MatTooltipModule,
    MatButtonToggleModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    MatExpansionModule,
    MatAutocompleteModule,
    ReactiveFormsModule,
    Icon,
    ErrorMessage,
    NgTemplateOutlet,
    MovementAttachmentsComponent,
  ],
  providers: [
    {
      provide: MAT_TOOLTIP_DEFAULT_OPTIONS,
      // In narrow windows a shortcut hint can cover the next button.
      useValue: {
        showDelay: 0,
        hideDelay: 0,
        touchendHideDelay: 1500,
        disableTooltipInteractivity: true,
      },
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./entry.component.scss",
  templateUrl: "./entry.component.html",
})
export class EntryComponent implements OnDestroy {
  data = inject<EntryData>(MAT_DIALOG_DATA);
  ref = inject(MatDialogRef<EntryComponent>);
  dialogs = inject(MatDialog);
  private formDirective = viewChild.required(FormGroupDirective);
  private additionalOptions = viewChild<MatExpansionPanel>("additionalOptions");
  suggestions = viewChildren(MatAutocompleteTrigger);
  private readonly tooltips = viewChildren(MatTooltip);
  store = inject(BookService);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly startWithDate =
    !this.data.initial &&
    !this.data.duplicate &&
    !this.data.template &&
    !this.data.allocationOnly &&
    !this.data.kind.startsWith("adjustment");
  readonly seed = movementSeed(
    this.data.initial ?? this.data.duplicate ?? this.data.template,
    this.store.book()?.boxes ?? [],
    !!this.data.initial,
  );
  readonly inactiveBoxesAmount = signal(
    this.seed.reassign ? this.seed.amount : null,
  );
  readonly appliedTemplate = signal(this.data.template?.name ?? "");
  readonly openingTemplatePicker = signal(false);
  private readonly feedback = inject(MovementFeedback);
  updater = inject(UpdaterService);
  labels = kindLabels;
  money = money;
  allocationTotalError = signal("");
  readonly conceptErrorState: ErrorStateMatcher = {
    isErrorState: (control) =>
      control?.hasError("missingConcept") === true ||
      !!(control?.hasError("required") && control.dirty && control.touched),
  };
  dirty = false;
  readonly desktop = desktop;
  readonly attachmentPaths = signal<string[]>([]);
  readonly choosingAttachment = signal(false);
  readonly attachmentError = signal("");
  readonly refreshing = signal(false);
  private attachmentOperation?: { key: string; id: string };
  private readonly device = inject(DeviceSettings);
  readonly lastSaved = signal("");
  readonly retainConcept = signal(false);
  readonly retainBoxes = signal(false);
  readonly keys = entryKeys(this.device.value());
  busy = signal(false);
  committed = signal(false);
  allocationConflict = signal(false);
  error = signal("");
  boxError = signal(false);
  boxes = signal(this.seed.boxes);
  split = signal(!!this.data.allocationOnly || this.seed.split);
  amounts = signal<Record<string, string>>(this.seed.amounts);
  form = new FormGroup({
    date: new FormControl(
      this.data.initial?.date ?? this.data.date ?? today(),
      { nonNullable: true },
    ),
    kind: new FormControl<Kind>(this.seed.kind ?? this.data.kind, {
      nonNullable: true,
    }),
    concept: new FormControl(this.seed.concept, {
      nonNullable: true,
    }),
    amount: new FormControl(this.seed.amount, {
      nonNullable: true,
    }),
    category: new FormControl(
      this.data.initial
        ? this.seed.category
        : categoryName(
            this.seed.category,
            this.store.book()?.category_settings,
          ),
      {
        nonNullable: true,
      },
    ),
    notes: new FormControl(this.seed.notes, {
      nonNullable: true,
    }),
    position: new FormControl(
      this.data.beforeId
        ? "before:" + this.data.beforeId
        : this.data.afterId
          ? "after:" + this.data.afterId
          : "",
      { nonNullable: true },
    ),
  });
  today = today;
  readonly positions = new EntryPositions(
    this.store,
    () => this.form.controls.date.value,
    () => this.form.controls.position.value,
    this.data.initial?.id,
  );
  dateLabel = dateLabel;
  allocationErrors = signal<Record<string, string>>({});
  private baseline = this.snapshot();
  private sub = new Subscription();
  @HostListener("window:resize") resize() {
    const wide = innerWidth >= 1100;
    this.ref.updateSize(wide ? "480px" : "560px", wide ? "100dvh" : "");
    this.ref.updatePosition(wide ? { right: "0", top: "0" } : {});
  }
  snapshot() {
    return JSON.stringify({
      form: this.form.getRawValue(),
      boxes: this.boxes(),
      split: this.split(),
      amounts: this.amounts(),
      attachments: this.attachmentPaths(),
    });
  }
  positionReference() {
    const [where, id] = this.form.controls.position.value.split(":");
    if (!id) return;
    const source =
      this.store.visibleMovement(id) ??
      this.positions.sameDay().find((row) => row.id === id);
    return source && { concept: source.concept, after: where === "after" };
  }
  attachmentName(path: string) {
    return path.split(/[\\/]/).at(-1) ?? path;
  }
  removeDraftAttachment(path: string) {
    if (this.busy() || this.choosingAttachment()) return;
    this.attachmentError.set("");
    this.attachmentPaths.update((items) =>
      items.filter((item) => item !== path),
    );
  }
  async chooseAttachment() {
    if (
      this.busy() ||
      this.choosingAttachment() ||
      this.openingTemplatePicker() ||
      this.updaterLocked() ||
      this.attachmentPaths().length >= 5
    )
      return;
    this.attachmentError.set("");
    this.choosingAttachment.set(true);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        filters: [
          {
            name: "PDF, PNG o JPEG",
            extensions: ["pdf", "png", "jpg", "jpeg"],
          },
        ],
      });
      if (
        typeof path !== "string" ||
        this.destroy.destroyed ||
        this.updaterLocked() ||
        this.ref.getState() !== MatDialogState.OPEN
      )
        return;
      if (this.attachmentPaths().includes(path)) {
        this.attachmentError.set("Este archivo ya está adjunto al movimiento.");
        return;
      }
      this.attachmentPaths.update((items) => [...items, path]);
    } catch (error) {
      if (!this.destroy.destroyed)
        this.attachmentError.set(
          "No se pudo adjuntar el archivo. " + errorText(error),
        );
    } finally {
      this.choosingAttachment.set(false);
    }
  }
  constructor() {
    if (this.startWithDate) {
      // Allow typing as soon as the form renders, without waiting for its animation.
      afterNextRender(() => this.focusOpeningField(), {
        injector: this.injector,
      });
    }
    this.sub.add(
      this.ref.afterOpened().subscribe(() => {
        requestAnimationFrame(() => this.focusOpeningField());
      }),
    );
    this.sub.add(this.ref.backdropClick().subscribe(() => void this.close()));
    this.sub.add(
      this.ref.keydownEvents().subscribe((e) => {
        if (
          e.key === "Escape" &&
          !e.defaultPrevented &&
          this.dialogs.openDialogs.at(-1) === this.ref
        ) {
          if (this.suggestions().some((trigger) => trigger.panelOpen)) return;
          e.preventDefault();
          void this.close();
        }
      }),
    );
    this.sub.add(
      this.form.controls.date.valueChanges.subscribe(() => {
        this.form.controls.position.setValue("");
        this.positions.positionSearch.setValue("");
        void this.positions.loadPositions();
      }),
    );
  }
  ngOnDestroy() {
    this.sub.unsubscribe();
  }
  canUseTemplate() {
    return (
      !previewOnly &&
      !this.data.initial &&
      !this.data.duplicate &&
      !this.adjustment()
    );
  }
  async pickTemplate() {
    if (
      !this.canUseTemplate() ||
      this.choosingAttachment() ||
      this.busy() ||
      this.updaterLocked() ||
      this.openingTemplatePicker()
    )
      return;
    this.openingTemplatePicker.set(true);
    try {
      const { MovementTemplatesComponent, movementTemplatesDialog } =
        await import("./movement-templates.component");
      if (
        this.destroy.destroyed ||
        this.dialogs.openDialogs.at(-1) !== this.ref
      )
        return;
      const picker = this.dialogs.open(MovementTemplatesComponent, {
        ...movementTemplatesDialog,
        data: { direction: this.outgoing() ? "out" : "in" },
      });
      const template = await firstValueFrom(picker.afterClosed());
      if (
        !template ||
        this.destroy.destroyed ||
        this.updaterLocked() ||
        this.dialogs.openDialogs.at(-1) !== this.ref
      )
        return;
      const v = this.form.getRawValue();
      const enteredValues = !!(
        v.concept ||
        v.amount ||
        v.category ||
        v.notes ||
        this.boxes().length
      );
      if (
        (enteredValues || this.snapshot() !== this.baseline) &&
        !(await this.confirm(
          "¿Sustituir los datos del movimiento?",
          "Se aplicarán los datos de la plantilla. Se conservarán la fecha y la posición seleccionadas.",
          "Aplicar plantilla",
        ))
      )
        return;
      if (this.destroy.destroyed || this.updaterLocked()) return;
      const seed = movementSeed(template, this.store.book()?.boxes ?? []);
      this.form.patchValue({
        kind: template.kind,
        concept: seed.concept,
        amount: seed.amount,
        category: categoryName(
          seed.category,
          this.store.book()?.category_settings,
        ),
        notes: seed.notes,
      });
      this.boxes.set(seed.boxes);
      this.split.set(seed.split);
      this.amounts.set(seed.amounts);
      this.inactiveBoxesAmount.set(seed.reassign ? seed.amount : null);
      this.appliedTemplate.set(template.name);
      this.form.controls.amount.setErrors(null);
      this.form.controls.concept.setErrors(null);
      this.form.markAsUntouched();
      this.boxError.set(false);
      this.allocationErrors.set({});
      this.allocationTotalError.set("");
      this.error.set("");
      if (seed.category || seed.notes) this.additionalOptions()?.open();
      afterNextRender(() => this.focusEntry(true), { injector: this.injector });
    } catch (error) {
      if (!this.destroy.destroyed)
        this.feedback.failure(
          "No se pudieron abrir las plantillas.",
          errorText(error),
        );
    } finally {
      this.openingTemplatePicker.set(false);
    }
  }
  private focusOpeningField() {
    // The animation must never take focus back from a field the user already chose.
    if (
      this.destroy.destroyed ||
      this.dialogs.openDialogs.at(-1) !== this.ref ||
      document.activeElement?.closest(".entry-panel")
    )
      return;

    if (this.startWithDate) {
      const field = this.host.nativeElement.querySelector<HTMLInputElement>(
        ".form-grid nx-date-field input",
      );
      if (field && !field.disabled && !field.readOnly) {
        field.focus();
        if (document.activeElement === field) {
          field.setSelectionRange(0, 0);
          return;
        }
      }
    }

    this.focusEntry(!!(this.data.duplicate || this.data.template));
  }
  private focusEntry(reviewAmount: boolean) {
    if (this.dialogs.openDialogs.at(-1) !== this.ref) return;
    const selector =
      this.data.allocationOnly ||
      (reviewAmount && this.grouped() && this.split())
        ? ".allocation-fields input"
        : reviewAmount && this.inactiveBoxesAmount() === null
          ? ".amount-field input"
          : this.collection()
            ? ".box-choices input"
            : "input[data-concept]";
    this.host.nativeElement.querySelector<HTMLInputElement>(selector)?.focus();
  }
  matchingConcepts = () =>
    this.store
      .book()!
      .concepts.filter((c) =>
        c
          .toLocaleLowerCase("es")
          .includes(this.form.controls.concept.value.toLocaleLowerCase("es")),
      )
      .slice(0, 12);
  private readonly categories = computed(() =>
    activeCategoryNames(this.store.book()!),
  );
  categorySuggestion() {
    if (
      this.data.initial ||
      this.adjustment() ||
      this.form.controls.category.value.trim()
    )
      return "";
    return suggestedCategory(
      this.form.controls.concept.value,
      this.store.book()?.category_settings,
    );
  }
  useSuggestion(value: string) {
    this.form.controls.category.setValue(value);
    this.additionalOptions()?.open();
  }
  matchingCategories = () =>
    this.categories()
      .filter((c) =>
        c
          .toLocaleLowerCase("es")
          .includes(this.form.controls.category.value.toLocaleLowerCase("es")),
      )
      .slice(0, 12);
  outgoing = () => sign(this.form.controls.kind.value) < 0;
  collection = () => this.form.controls.kind.value === "collection";
  /** It may name the box the money leaves from. */
  named = () => isOutgoing(this.form.controls.kind.value);
  adjustment = () => this.form.controls.kind.value.startsWith("adjustment");
  grouped = () => this.collection() && this.boxes().length > 1;
  private readonly licensing = inject(LicensingService);
  updaterLocked = () =>
    this.licensing.readOnly() ||
    this.committed() ||
    this.allocationConflict() ||
    this.store.refreshRequired() ||
    this.store.backupBlocked() ||
    this.store.saving() ||
    this.updater.locked();
  kinds = (): Kind[] =>
    this.adjustment()
      ? ["adjustment_positive", "adjustment_negative"]
      : this.outgoing()
        ? ["expense", "other_outgoing"]
        : ["collection", "other_income"];
  readonly availableBoxes = computed(() =>
    this.store
      .book()!
      .boxes.filter((b) => b.active || this.data.initial?.boxes.includes(b.id)),
  );
  readonly boxName = this.store.boxName;
  suggested = () =>
    this.collection()
      ? this.boxes()
          .map((id) => this.boxName(id))
          .join(" + ")
      : "";
  useCombinedAmount() {
    if (!this.split() || this.boxes().length < 2) return;
    const control = this.form.controls.amount;
    control.setValue(
      amountAfterSplit(this.boxes(), this.amounts(), control.value),
    );
    this.allocationTotalError.set("");
    this.allocationErrors.set({});
  }
  changeSplit(split: boolean) {
    if (!split) this.useCombinedAmount();
    this.split.set(split);
    this.dirty = true;
  }
  toggleBox(id: string) {
    const previous = this.boxes();
    const next = previous.includes(id)
      ? previous.filter((box) => box !== id)
      : [...previous, id];
    if (this.split() && previous.length === 1 && next.length === 2) {
      this.setAmount(previous[0], this.form.controls.amount.value);
    }
    if (this.split() && previous.length === 2 && next.length === 1) {
      this.form.controls.amount.setValue(this.amounts()[next[0]] ?? "");
    }
    if (previous.includes(id)) this.clearAllocationError(id);
    this.boxes.set(next);
    this.dirty = true;
    this.boxError.set(false);
    this.allocationTotalError.set("");
  }
  leaveFrom(id: string) {
    this.boxes.set(id ? [id] : []);
    this.dirty = true;
  }
  private clearAllocationError(id: string) {
    if (!this.allocationErrors()[id]) return;
    const remaining = { ...this.allocationErrors() };
    delete remaining[id];
    this.allocationErrors.set(remaining);
  }
  setAmount(id: string, value: string) {
    this.clearAllocationError(id);
    this.amounts.update((a) => ({ ...a, [id]: value }));
    this.dirty = true;
    this.allocationTotalError.set("");
  }
  formatAmount() {
    try {
      this.form.controls.amount.setValue(
        inputMoney(parseMoney(this.form.controls.amount.value)),
        { emitEvent: false },
      );
    } catch {
      /* Invalid input stays untouched so it can be corrected. */
    }
  }
  formatAllocation(id: string) {
    try {
      const value = inputMoney(parseMoney(this.amounts()[id] ?? ""));
      this.amounts.update((amounts) => ({ ...amounts, [id]: value }));
      this.clearAllocationError(id);
    } catch {
      /* Validation identifies the affected box when saving. */
    }
  }
  readonly total = computed(() => {
    const { errors, cents } = parseAllocations(this.boxes(), this.amounts());
    return Object.keys(errors).length ? "—" : money(cents);
  });

  private async confirm(
    title: string,
    message: string,
    action: string,
    destructive = false,
  ) {
    return firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          data: { title, message, action, destructive },
          width: "440px",
        })
        .afterClosed(),
    );
  }
  async close() {
    if (this.busy() || this.dialogs.openDialogs.at(-1) !== this.ref) return;
    if (this.committed()) {
      this.ref.close();
      return;
    }
    if (
      this.snapshot() !== this.baseline &&
      !(await this.confirm(
        "¿Descartar los cambios?",
        "El movimiento todavía no se ha guardado.",
        "Descartar",
        true,
      ))
    )
      return;
    this.ref.close();
  }
  async refreshSaved() {
    if (
      this.refreshing() ||
      this.store.loading() ||
      (!this.committed() && !this.allocationConflict())
    )
      return;
    this.refreshing.set(true);
    try {
      const refreshed = await this.store.load();
      if (this.destroy.destroyed) return;
      if (refreshed) {
        this.ref.close();
        return;
      }
      this.error.set(
        this.committed()
          ? "El movimiento ya está guardado. No se ha podido actualizar la vista, vuelve a intentarlo."
          : "No se ha podido actualizar la lista de pendientes. Vuelve a intentarlo.",
      );
    } finally {
      this.refreshing.set(false);
    }
  }
  onSuggestionEscape(event: Event, trigger: MatAutocompleteTrigger) {
    if (
      !(event instanceof KeyboardEvent) ||
      event.isComposing ||
      event.repeat ||
      this.dialogs.openDialogs.at(-1) !== this.ref
    )
      return;
    // The active input owns Escape even when a tooltip is above the list.
    event.preventDefault();
    event.stopPropagation();
    for (const tooltip of this.tooltips()) tooltip.hide(0);
    if (trigger.panelOpen) trigger.closePanel();
    else void this.close();
  }

  onSaveKey(event: KeyboardEvent) {
    const intent = saveKey(event);
    if (
      !intent ||
      event.defaultPrevented ||
      event.isComposing ||
      this.dialogs.openDialogs.at(-1) !== this.ref
    )
      return;
    event.preventDefault();
    if (
      event.repeat ||
      this.suggestions().some((trigger) => trigger.panelOpen) ||
      this.host.nativeElement.querySelector(
        '[aria-expanded="true"][aria-haspopup], [role="combobox"][aria-expanded="true"]',
      )
    )
      return;
    if (
      intent === "again" &&
      !this.data.allocationOnly &&
      (this.data.initial || this.data.duplicate)
    )
      return;
    void this.save(intent === "again");
  }

  async save(again: boolean) {
    if (
      this.choosingAttachment() ||
      this.openingTemplatePicker() ||
      this.dialogs.openDialogs.at(-1) !== this.ref ||
      this.busy() ||
      this.updaterLocked() ||
      this.ref.getState() !== MatDialogState.OPEN
    )
      return;
    // A pointer can stay over Save while validation moves focus to a field.
    // Close its keyboard hint so the next Escape reaches the dialog.
    for (const tooltip of this.tooltips()) tooltip.hide(0);
    this.error.set("");
    this.boxError.set(false);
    this.allocationErrors.set({});
    this.allocationTotalError.set("");
    const v = this.form.getRawValue();
    try {
      const old = this.data.initial;
      const result = validateEntryDraft({
        ...v,
        initial: old,
        openingDate: this.store.book()!.settings!.opening_date,
        boxes: this.boxes(),
        split: this.split(),
        amounts: this.amounts(),
        suggested: this.suggested(),
        allocationOnly: this.data.allocationOnly,
      });
      if (result.field !== "valid") this.focusIssue(result.field);
      switch (result.field) {
        case "boxes":
          return this.boxError.set(true);
        case "allocations":
          return this.allocationErrors.set(result.errors);
        case "total":
          return this.allocationTotalError.set(result.message);
        case "date":
          this.form.controls.date.setErrors({ field: result.message });
          return this.form.controls.date.markAsTouched();
        case "amount":
          this.form.controls.amount.setErrors({ invalid: result.message });
          return this.form.controls.amount.markAsTouched();
        case "concept":
          this.form.controls.concept.setErrors({ missingConcept: true });
          return this.form.controls.concept.markAsTouched();
      }
      const { entry } = result;
      this.busy.set(true);
      if (this.data.allocationOnly && old) {
        await this.store.mutate({
          type: "complete_allocation",
          id: old.id,
          version: old.version,
          allocations: entry.allocations,
        });
        if (
          this.destroy.destroyed ||
          this.ref.getState() !== MatDialogState.OPEN
        )
          return;
        this.feedback.success("Desglose guardado.");
        this.ref.close(again ? "next" : undefined);
        return;
      }
      if (
        !old ||
        old.date !== entry.date ||
        old.kind !== entry.kind ||
        old.cents !== entry.cents ||
        old.concept !== entry.concept
      ) {
        const warning = await movementWarning(
          entry,
          this.store.book()?.category_settings,
        );
        if (
          this.destroy.destroyed ||
          this.ref.getState() !== MatDialogState.OPEN ||
          this.updaterLocked()
        )
          return;
        if (
          warning &&
          !(await this.confirm(
            "¿Guardar este movimiento?",
            warning,
            "Guardar de todos modos",
          ))
        )
          return;
        if (
          this.destroy.destroyed ||
          this.ref.getState() !== MatDialogState.OPEN ||
          this.updaterLocked()
        )
          return;
      }
      const [where, id] = v.position.split(":");
      const payload = {
        entry,
        before_id: where === "before" ? id : null,
        after_id: where === "after" ? id : null,
      };
      const attachments = this.attachmentPaths();
      const key = JSON.stringify({ ...payload, attachments });
      if (attachments.length && this.attachmentOperation?.key !== key)
        this.attachmentOperation = { key, id: crypto.randomUUID() };
      const book = await this.store.mutate(
        attachments.length
          ? {
              type: "save_entry_with_attachments",
              ...payload,
              attachments,
              operation: this.attachmentOperation!.id,
            }
          : { type: "save_entry", ...payload },
      );
      if (this.destroy.destroyed || this.ref.getState() !== MatDialogState.OPEN)
        return;
      if (!old) {
        rememberChoice(book.book_id, "date", entry.date);
        if (book.book_id)
          this.device.recentEntry.set({ book: book.book_id, date: entry.date });
      }
      const savedId = book.saved_id ?? old?.id;
      const location = await this.store.movementLocation(savedId);
      if (this.destroy.destroyed || this.ref.getState() !== MatDialogState.OPEN)
        return;
      const saved = this.store.visibleMovement(savedId);
      const postedBalance = saved?.balance_cents ?? book.saved_balance_cents;
      if (saved) this.store.highlight(saved.id);
      const shown =
        !old &&
        !!savedId &&
        (location === "visible" || location === "in-query") &&
        !!this.data.created?.(entry.date, savedId);
      const reveal = !!savedId && !saved && !shown;
      const note = this.feedback.success(
        (location === "outside"
          ? "Guardado fuera de la consulta actual."
          : "Movimiento guardado.") +
          (!this.device.value().privacy && isNegative(postedBalance)
            ? ` Saldo tras esta operación el ${dateLabel(v.date)}: ${money(postedBalance)}.`
            : ""),
        reveal ? "Ver movimiento" : undefined,
      );
      if (reveal)
        note.onAction().subscribe(() => {
          if (savedId) this.data.reveal?.(v.date, savedId);
        });
      this.dirty = false;
      this.form.markAsPristine();
      if (again) {
        this.data.restoreReading?.();
        this.lastSaved.set(
          dateLabel(entry.date) +
            " · " +
            (this.device.value().privacy ? "••••" : money(entry.cents)),
        );
        if (!this.retainBoxes() || !(this.collection() || this.named())) {
          this.boxes.set([]);
          this.split.set(false);
        }
        this.formDirective().resetForm(
          {
            date: v.date,
            kind: v.kind,
            amount: "",
            concept: this.retainConcept() ? v.concept : "",
            category: "",
            notes: "",
            position: "",
          },
          { emitEvent: false },
        );
        this.amounts.set({});
        this.attachmentPaths.set([]);
        this.attachmentError.set("");
        this.attachmentOperation = undefined;
        this.appliedTemplate.set("");
        this.inactiveBoxesAmount.set(null);
        void this.positions.loadPositions();
        afterNextRender(() => this.focusEntry(true), {
          injector: this.injector,
        });
        this.baseline = this.snapshot();
      } else this.ref.close();
    } catch (e) {
      if (this.destroy.destroyed) return;
      if (e instanceof SavedRefreshError) this.committed.set(true);
      if (this.data.allocationOnly && errorCode(e) === "CONFLICT")
        this.allocationConflict.set(true);
      this.error.set(errorText(e));
      afterNextRender(
        () => {
          if (this.dialogs.openDialogs.at(-1) !== this.ref) return;
          this.host.nativeElement
            .querySelector<HTMLElement>(
              this.committed() || this.allocationConflict()
                ? "[data-refresh-action]"
                : "[data-save-error]",
            )
            ?.focus();
        },
        { injector: this.injector },
      );
    } finally {
      this.busy.set(false);
    }
  }

  private focusIssue(
    field: Exclude<ReturnType<typeof validateEntryDraft>["field"], "valid">,
  ) {
    const targets = {
      boxes: ".box-choices input",
      date: "nx-date-field input",
      amount: ".amount-field input",
      concept: "[data-concept]",
      allocations: ".allocation-invalid input",
      total: ".allocation-fields input",
    };
    afterNextRender(
      () => {
        if (this.dialogs.openDialogs.at(-1) !== this.ref || this.busy()) return;
        this.host.nativeElement
          .querySelector<HTMLElement>(targets[field])
          ?.focus();
      },
      { injector: this.injector },
    );
  }
}
