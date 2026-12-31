import { DateFieldComponent } from "./date-field.component";
import { MoneyInputDirective } from "./money-input.directive";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import {
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { ConfirmComponent } from "./confirm.component";
import { categoryName } from "./category-model";
import { movementWarning } from "./movement-review";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule } from "@angular/material/select";
import { call } from "./api";
import { BookService, errorText } from "./book.service";
import { LicensingService } from "./licensing.service";
import {
  dateLabel,
  inputMoney,
  money,
  shiftBookDay,
  today,
  MIN_BOOK_DATE,
} from "./money";
import { ErrorMessage, Icon } from "./ui";
import { errorCode } from "./ipc-error";
import { RetryOperation } from "./retry-operation";
import type { MovementTemplate } from "./types";

import { afterNextRender, computed, ElementRef, Injector } from "@angular/core";
import { BreakpointObserver } from "@angular/cdk/layout";
import { toSignal, takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { MatCardModule } from "@angular/material/card";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatSnackBar } from "@angular/material/snack-bar";
import { TemplateSummaryComponent } from "./template-summary.component";
import { sign } from "./domain";
import { originNote } from "./movement-templates";
import { normalizeSearch } from "./search-text";
import {
  byDueDate,
  recurrenceStatus,
  reviewedAmount,
  statuses,
  type Recurrence,
  type Frequency,
  type Occurrence,
  type Status,
} from "./recurrence-model";
export interface RecurrenceNavigation {
  reopenDate: string;
}

@Component({
  imports: [
    DateFieldComponent,
    MoneyInputDirective,
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    ErrorMessage,
    MatCardModule,
    MatButtonToggleModule,
    Icon,
    TemplateSummaryComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./recurrences.component.scss",
  templateUrl: "./recurrences.component.html",
})
export class RecurrencesComponent {
  readonly ref = inject(
    MatDialogRef<RecurrencesComponent, boolean | RecurrenceNavigation>,
  );
  private readonly dialogs = inject(MatDialog);
  readonly readOnly = inject(LicensingService).readOnly;
  private readonly store = inject(BookService);
  private readonly destroy = inject(DestroyRef);
  readonly templates = signal<MovementTemplate[]>([]);
  readonly rules = signal<Recurrence[]>([]);
  readonly editing = signal<Recurrence | null>(null);
  readonly selection = signal<Recurrence | null>(null);
  readonly busy = signal(false);
  readonly loaded = signal(false);
  readonly stale = signal(false);
  readonly refreshPending = signal(false);
  readonly error = signal("");
  readonly changed = signal(false);
  readonly closedDate = signal("");
  readonly dateLabel = dateLabel;
  readonly frequencies: Record<Frequency, string> = {
    weekly: "Semanal",
    monthly: "Mensual",
    yearly: "Anual",
  };
  readonly frequencyOptions = Object.keys(this.frequencies) as Frequency[];
  template = "";
  frequency: Frequency = "monthly";
  start = today();
  end = "";
  paused = false;
  choice: Occurrence = "record";
  activityDate = today();
  amount = "";
  splitAmounts: Record<string, string> = {};
  private readonly operation = new RetryOperation();

  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly snacks = inject(MatSnackBar);
  readonly configuring = signal(false);
  readonly filter = signal<Status | "all">("all");
  readonly search = signal("");
  readonly unavailable = computed(
    () =>
      this.busy() || this.stale() || this.refreshPending() || this.readOnly(),
  );
  readonly compact = toSignal(
    inject(BreakpointObserver).observe("(max-width: 485px)"),
  );
  readonly minDate = MIN_BOOK_DATE;
  readonly day = signal(today());
  readonly tomorrow = computed(() => shiftBookDay(this.day(), 1) ?? this.day());
  readonly filters = statuses;
  readonly statusLabels: Record<Status, string> = {
    pending: "Pendientes",
    upcoming: "Próximas",
    paused: "Pausadas",
    finished: "Terminadas",
  };
  private readonly index = computed(
    () => new Map(this.templates().map((template) => [template.id, template])),
  );
  readonly rows = computed(() =>
    this.rules()
      .map((rule) => {
        const template = this.templateFor(rule);
        const name = template?.name ?? "Plantilla retirada";
        return {
          rule,
          template,
          name,
          status: recurrenceStatus(rule, this.day()),
          term: normalizeSearch(
            [name, template?.concept, template?.category].join(" "),
          ),
        };
      })
      .sort(byDueDate),
  );
  readonly counts = computed(() => {
    const counts = { pending: 0, upcoming: 0, paused: 0, finished: 0 };
    for (const row of this.rows()) counts[row.status]++;
    return counts;
  });
  readonly visible = computed(() => {
    const term = normalizeSearch(this.search());
    const status = this.filter();
    return this.rows().filter(
      (row) =>
        (status === "all" || row.status === status) && row.term.includes(term),
    );
  });
  private initialRule = "";
  private initialReview = "";
  private recordDate = "";
  private postponedDate = "";
  private returnTarget = "[data-new]";
  private scroll = 0;

  constructor() {
    this.ref
      .backdropClick()
      .pipe(takeUntilDestroyed())
      .subscribe(() => void this.back());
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
          void this.back();
        }
      });
    void this.refresh();
  }

  private focus(selector: string, restore = false) {
    afterNextRender(
      () => {
        if (this.dialogs.openDialogs.at(-1) !== this.ref) return;
        const panel = this.host.nativeElement;
        const content = panel.querySelector("mat-dialog-content");
        if (content) content.scrollTop = restore ? this.scroll : 0;
        const target = panel.querySelector<HTMLElement>(selector);
        const el =
          target && !target.matches(":disabled")
            ? target
            : panel.querySelector<HTMLElement>("#workflow-title");
        el?.focus({ preventScroll: true });
        if (restore) el?.scrollIntoView({ block: "nearest" });
      },
      { injector: this.injector },
    );
  }

  private remember(rule: Recurrence | null, action: string) {
    this.returnTarget = rule
      ? "[data-" + action + '="' + CSS.escape(rule.id) + '"]'
      : "[data-new]";
    this.scroll =
      this.host.nativeElement.querySelector("mat-dialog-content")?.scrollTop ??
      0;
  }

  private ruleDraft() {
    return JSON.stringify([
      this.template,
      this.frequency,
      this.start,
      this.end,
      this.paused,
    ]);
  }
  private reviewDraft() {
    return JSON.stringify([
      this.choice,
      this.activityDate,
      this.amount,
      this.splitAmounts,
      this.recordDate,
      this.postponedDate,
    ]);
  }

  private async discard(message: string) {
    const ok = await firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          width: "440px",
          data: {
            title: "¿Descartar los cambios?",
            message,
            action: "Descartar",
            destructive: true,
          },
        })
        .afterClosed(),
    );
    return ok && !this.destroy.destroyed;
  }

  async back() {
    if (this.busy() || this.dialogs.openDialogs.at(-1) !== this.ref) return;
    if (this.selection()) {
      if (
        this.reviewDraft() !== this.initialReview &&
        !(await this.discard(
          "Los cambios de esta revisión se perderán. El vencimiento seguirá pendiente.",
        ))
      )
        return;
      this.cancelReview();
      this.focus(
        this.configuring() ? "[data-review-edit]" : this.returnTarget,
        !this.configuring(),
      );
    } else if (this.configuring()) {
      if (
        this.ruleDraft() !== this.initialRule &&
        !(await this.discard(
          "La configuración de la recurrencia todavía no se ha guardado.",
        ))
      )
        return;
      this.configuring.set(false);
      this.editing.set(null);
      if (!this.stale() && !this.refreshPending()) this.error.set("");
      this.focus(this.returnTarget, true);
    } else this.ref.close(this.changed());
  }

  async openClosure(date: string) {
    if (
      ((this.configuring() && this.ruleDraft() !== this.initialRule) ||
        (this.selection() && this.reviewDraft() !== this.initialReview)) &&
      !(await this.discard(
        "Al abrir el cierre perderás los cambios de esta revisión y de la regla. El vencimiento seguirá pendiente.",
      ))
    )
      return;
    if (!this.destroy.destroyed) this.ref.close({ reopenDate: date });
  }

  async newTemplate() {
    if (this.unavailable()) return;
    await this.run(async () => {
      const { MovementTemplatesComponent, movementTemplatesDialog } =
        await import("./movement-templates.component");
      if (this.destroy.destroyed || this.readOnly()) return;
      const before = this.templates();
      const dialog = this.dialogs.open(MovementTemplatesComponent, {
        ...movementTemplatesDialog,
        data: { createOnly: true },
      });
      await firstValueFrom(dialog.afterClosed());
      if (this.destroy.destroyed) return;
      this.loaded.set(false);
      await this.reload();
      const added = this.templates().filter(
        (item) => !before.some((previous) => previous.id === item.id),
      );
      if (added.length === 1 && !this.readOnly()) this.edit(null, added[0].id);
    });
  }

  clearSearch() {
    this.search.set("");
    this.focus("[data-search]");
  }

  currentRule(current: Recurrence) {
    return this.rules().find((rule) => rule.id === current.id) ?? current;
  }

  direction(rule: Recurrence) {
    const template = this.templateFor(rule);
    return template && sign(template.kind) < 0
      ? "Salida del fondo"
      : "Entrada al fondo";
  }

  submit() {
    if (this.unavailable()) return;
    const rule = this.selection();
    if (rule) void this.confirm(rule);
    else if (this.configuring()) void this.save();
  }

  clearFilters() {
    this.filter.set("all");
    this.search.set("");
    this.focus("[data-search]");
  }

  changeChoice(next: Occurrence) {
    if (this.choice === "record") this.recordDate = this.activityDate;
    if (this.choice === "postpone") this.postponedDate = this.activityDate;
    this.choice = next;
    this.activityDate =
      next === "postpone" ? this.postponedDate : this.recordDate;
    this.error.set("");
    this.closedDate.set("");
  }

  total(rule: Recurrence) {
    try {
      return money(
        reviewedAmount(this.splitBoxes(rule), this.splitAmounts, this.amount)
          .cents,
      );
    } catch {
      return null;
    }
  }

  selectedTemplate() {
    return this.index().get(this.template);
  }

  private async run(task: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);

    this.error.set("");
    this.closedDate.set("");
    try {
      await task();
    } catch (error) {
      if (!this.destroy.destroyed)
        this.error.set(
          this.refreshPending()
            ? "El cambio está guardado. Actualiza los vencimientos para continuar."
            : errorText(error),
        );
    } finally {
      this.busy.set(false);
      if (this.error() && !this.destroy.destroyed) this.focus("[data-error]");
    }
  }

  private async reload() {
    if (this.stale() && (await this.store.refresh()) !== "applied")
      throw new Error("No se pudo actualizar el libro. Vuelve a intentarlo.");
    const [templates, rules] = await Promise.all([
      call<MovementTemplate[]>("movement_templates"),
      call<Recurrence[]>("recurrences"),
    ]);
    if (this.destroy.destroyed) return;
    this.day.set(today());
    this.templates.set(templates);
    this.rules.set(rules);
    this.loaded.set(true);
    this.stale.set(false);
    this.refreshPending.set(false);
  }

  async refresh() {
    if (this.busy()) return;
    const conflict = this.stale();
    if (
      conflict &&
      ((this.configuring() && this.ruleDraft() !== this.initialRule) ||
        (this.selection() && this.reviewDraft() !== this.initialReview)) &&
      !(await this.discard(
        "La regla ha cambiado. Al actualizar se descartarán tus cambios locales y se mostrará la versión guardada.",
      ))
    )
      return;
    return this.run(async () => {
      await this.reload();
      if (conflict && !this.destroy.destroyed) {
        this.configuring.set(false);
        this.editing.set(null);
        this.cancelReview();
      }
      if (!this.destroy.destroyed)
        this.focus(this.configuring() ? "[data-editor]" : "#workflow-title");
    });
  }

  templateFor(rule: Recurrence) {
    return this.index().get(rule.template_id);
  }
  preferred(template: MovementTemplate) {
    return categoryName(
      template.category ?? "",
      this.store.book()?.category_settings,
    );
  }

  templateName(id: string) {
    return this.index().get(id)?.name ?? "Plantilla retirada";
  }
  boxName(id: string) {
    return this.store.boxName(id);
  }
  originNote(rule: Recurrence) {
    const template = this.templateFor(rule);
    return template && originNote(template, this.store.book()?.boxes ?? []);
  }
  splitBoxes(rule: Recurrence) {
    const template = this.templateFor(rule);
    return template?.split && template.boxes.length > 1 ? template.boxes : null;
  }
  pending(rule: Recurrence) {
    return recurrenceStatus(rule, this.day()) === "pending";
  }
  status(rule: Recurrence) {
    if (rule.schedule.paused) return "Pausada";
    if (!rule.due) return "Terminada";
    return (
      (this.pending(rule) ? "Pendiente · " : "Próximo vencimiento · ") +
      dateLabel(rule.due)
    );
  }

  edit(rule: Recurrence | null, templateId = "") {
    this.remember(rule, "configure");
    this.configuring.set(true);
    this.cancelReview();
    this.editing.set(rule);
    this.template = rule?.template_id ?? templateId;
    this.frequency = rule?.schedule.frequency ?? "monthly";
    this.start = rule?.schedule.start ?? today();
    this.end = rule?.schedule.end ?? "";
    this.paused = rule?.schedule.paused ?? false;
    this.initialRule = this.ruleDraft();
    this.focus("[data-editor]");
  }

  cancelReview() {
    this.selection.set(null);
    this.closedDate.set("");
    if (!this.stale() && !this.refreshPending()) this.error.set("");
  }

  select(rule: Recurrence) {
    if (this.unavailable() || !this.pending(rule)) return;
    if (!this.configuring()) this.remember(rule, "review");
    this.cancelReview();
    this.selection.set(rule);
    this.choice = this.templateFor(rule) ? "record" : "postpone";
    this.recordDate = rule.due ?? today();
    this.postponedDate = this.tomorrow();
    this.activityDate =
      this.choice === "record" ? this.recordDate : this.postponedDate;
    const template = this.templateFor(rule);
    const fixed = template?.fixed_cents;
    this.amount = fixed ? inputMoney(fixed) : "";
    this.splitAmounts = Object.fromEntries(
      template?.allocations.map(({ box_id, cents }) => [
        box_id,
        inputMoney(cents),
      ]) ?? [],
    );
    this.initialReview = this.reviewDraft();
    this.focus("[data-review-title]");
  }

  save() {
    if (this.readOnly() || this.stale() || this.refreshPending()) return;
    return this.run(async () => {
      const current = this.editing();
      const action = {
        type: "save_recurrence",
        template: this.template,
        revision: current?.revision ?? 0,
        schedule: {
          frequency: this.frequency,
          start: this.start,
          end: this.end || null,
          paused: this.paused,
        },
      };
      const operation = this.operation.id({ ...action, id: current?.id });
      try {
        await call("mutate", {
          action: { ...action, operation, id: current?.id ?? operation },
        });
      } catch (error) {
        if (errorCode(error) === "CONFLICT") this.stale.set(true);
        throw error;
      }
      this.operation.saved();
      this.changed.set(true);
      this.refreshPending.set(true);
      this.configuring.set(false);
      this.editing.set(null);
      this.filter.set("all");
      this.search.set("");
      await this.reload();
      if (this.destroy.destroyed) return;
      this.snacks.open("Regla guardada.", "", { duration: 3000 });
      this.focus(
        '[data-configure="' + CSS.escape(current?.id ?? operation) + '"]',
        true,
      );
    });
  }

  confirm(rule: Recurrence) {
    if (
      this.readOnly() ||
      this.stale() ||
      this.refreshPending() ||
      this.selection() !== rule
    )
      return;
    return this.run(async () => {
      const item =
        this.choice === "skip"
          ? { type: "skip" }
          : this.choice === "postpone"
            ? { type: "postpone", date: this.activityDate }
            : this.record(rule);
      if ("cents" in item) {
        const template = this.templateFor(rule)!;
        const warning = await movementWarning(
          {
            id: "",
            date: item.date,
            cents: item.cents,
            kind: template.kind,
            concept: template.concept || template.name,
          },
          this.store.book()?.category_settings,
        );
        if (this.destroy.destroyed) return;
        if (
          warning &&
          !(await firstValueFrom(
            this.dialogs
              .open(ConfirmComponent, {
                data: {
                  title: "¿Registrar este vencimiento?",
                  message: warning,
                  action: "Registrar de todos modos",
                },
                width: "440px",
              })
              .afterClosed(),
          ))
        )
          return;
        if (this.destroy.destroyed || this.readOnly()) return;
      }
      const action = {
        type: "handle_occurrence",
        id: rule.id,
        revision: rule.revision,
        action: item,
      };
      try {
        await call("mutate", {
          action: { ...action, operation: this.operation.id(action) },
        });
      } catch (error) {
        if ("cents" in item && errorCode(error) === "DAY_CLOSED")
          this.closedDate.set(this.activityDate);
        if (errorCode(error) === "CONFLICT") this.stale.set(true);
        throw error;
      }
      this.operation.saved();
      this.changed.set(true);
      this.refreshPending.set(true);
      // Handling an occurrence advances this rule by one revision. Keep any
      // schedule edits, without accepting unrelated changes from a later read.
      const editing = this.editing();
      if (editing?.id === rule.id && editing.revision === rule.revision)
        this.editing.set({ ...editing, revision: rule.revision + 1 });
      this.selection.set(null);
      await this.reload();
      if (this.destroy.destroyed) return;
      this.snacks.open(
        this.choice === "skip"
          ? "Vencimiento omitido."
          : this.choice === "postpone"
            ? "Vencimiento reprogramado."
            : "Movimiento registrado.",
        "",
        { duration: 3000 },
      );
      this.focus(this.configuring() ? "[data-editor]" : "#workflow-title");
    });
  }

  private record(rule: Recurrence) {
    const template = this.templateFor(rule);
    if (!template)
      throw new Error("La plantilla retirada ya no está disponible.");
    const { allocations, cents } = reviewedAmount(
      this.splitBoxes(rule),
      this.splitAmounts,
      this.amount,
    );
    return {
      type: "reviewed_record",
      date: this.activityDate,
      cents,
      allocations,
      category: this.preferred(template),
      template_version: template.version,
    };
  }
}
