import { inject, type Signal } from "@angular/core";
import { MatDialog, MatDialogState } from "@angular/material/dialog";
import { MovementFeedback } from "./movement-feedback";
import { previewOnly } from "./api";
import type { BookViewNavigation } from "./book-view-navigation";
import { BookService, errorText } from "./book.service";
import type { EntryData } from "./entry.component";
import type { LedgerComponent } from "./ledger.component";
import { isTemplateKind } from "./movement-templates";
import type { Entry, EntryView, Kind } from "./types";

type EntryOptions = Omit<
  EntryData,
  "kind" | "restoreReading" | "reveal" | "created"
> & {
  trigger?: EventTarget | null;
};

interface MovementContext {
  ledger: Signal<LedgerComponent | undefined>;
  views: BookViewNavigation;
  recordingDate: Signal<string>;
  writesBlocked: Signal<boolean>;
  currentBookGuard(): () => boolean;
  reveal(entry: Pick<Entry, "id" | "date" | "voided">): Promise<void>;
}

export class MovementDialogs {
  private readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly feedback = inject(MovementFeedback);
  private openingIsCurrent?: () => boolean;

  constructor(private readonly context: MovementContext) {}

  async openEntry(kind: Kind, { trigger, ...options }: EntryOptions = {}) {
    const isCurrent = this.context.currentBookGuard();
    if (
      !isCurrent() ||
      options.initial?.voided ||
      options.duplicate?.voided ||
      this.context.writesBlocked() ||
      this.openingIsCurrent?.()
    )
      return;
    const parent = this.dialogs.openDialogs.at(-1);
    if (parent && !options.allocationOnly) return;
    const query = this.store.query();
    const date =
      options.initial?.date ?? options.date ?? this.context.recordingDate();
    // A previous session may still have an unresolved IPC read.
    this.openingIsCurrent = isCurrent;
    try {
      const [{ EntryComponent }, initial, duplicate] = await Promise.all([
        import("./entry.component"),
        options.initial ? this.store.completeEntry(options.initial) : undefined,
        options.duplicate
          ? this.store.completeEntry(options.duplicate)
          : undefined,
      ]);
      if (
        !isCurrent() ||
        this.context.writesBlocked() ||
        query !== this.store.query() ||
        parent !== this.dialogs.openDialogs.at(-1) ||
        (parent && parent.getState() !== MatDialogState.OPEN)
      )
        return;
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus({ preventScroll: true });
      if (initial?.voided || duplicate?.voided) return;
      return this.showEntry(
        EntryComponent,
        { ...options, initial, duplicate, kind, date },
        isCurrent,
      );
    } catch (error) {
      if (isCurrent())
        this.feedback.failure(
          "No se pudo abrir el formulario.",
          errorText(error),
        );
    } finally {
      if (this.openingIsCurrent === isCurrent)
        this.openingIsCurrent = undefined;
    }
  }
  private showEntry(
    component: typeof import("./entry.component").EntryComponent,
    data: EntryData,
    isCurrent: () => boolean,
  ) {
    const anchor = this.context.ledger()?.captureAnchor();
    let created: { date: string; id: string } | undefined;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ref = this.dialogs.open<
      InstanceType<typeof component>,
      EntryData,
      "next"
    >(component, {
      data: {
        ...data,
        created: (date, id) => {
          if (this.context.views.summary()) return false;
          created = { date, id };
          return true;
        },
        restoreReading: () => {
          if (created) {
            this.context.views.revealSaved(created.date, created.id, true);
            return;
          }
          if (anchor)
            requestAnimationFrame(() => {
              if (isCurrent()) this.context.ledger()?.restoreAnchor(anchor);
            });
        },
        reveal: (date, id) => {
          if (isCurrent())
            void this.context.reveal({ date, id, voided: false });
        },
      },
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
    if (data.allocationOnly) return ref;
    ref.afterClosed().subscribe(() => {
      requestAnimationFrame(() => {
        if (!isCurrent()) return;
        const ledger = this.context.ledger();
        const source = data.initial ?? data.duplicate;
        if (created && !this.context.views.summary()) {
          // Without a source row the dialog has already returned the focus to its trigger.
          this.context.views.revealSaved(created.date, created.id, !source);
          return;
        }
        if (ledger && anchor) ledger.restoreAnchor(anchor, source?.id);
        else if (source) document.getElementById("ledger-toolbar")?.focus();
      });
    });
    return ref;
  }
  duplicateEntry(entry: EntryView) {
    void this.openEntry(entry.kind, { duplicate: entry });
  }
  async movementTemplates(source?: EntryView) {
    if (
      previewOnly ||
      source?.voided ||
      (source && !isTemplateKind(source.kind))
    )
      return;
    const isCurrent = this.context.currentBookGuard();
    try {
      const [{ MovementTemplatesComponent, movementTemplatesDialog }, full] =
        await Promise.all([
          import("./movement-templates.component"),
          source ? this.store.completeEntry(source) : undefined,
        ]);
      if (!isCurrent() || this.dialogs.openDialogs.length) return;
      const ref = this.dialogs.open(MovementTemplatesComponent, {
        ...movementTemplatesDialog,
        data: { source: full },
      });
      ref.afterClosed().subscribe((template) => {
        if (template && isCurrent())
          void this.openEntry(template.kind, {
            template,
          });
      });
    } catch (error) {
      if (isCurrent())
        this.feedback.failure(
          "No se pudieron abrir las plantillas.",
          errorText(error),
        );
    }
  }
  private showLoadFailure(panel: string) {
    this.feedback.failure(`No se pudo abrir ${panel}.`, "Vuelve a intentarlo.");
  }

  async reviewPending() {
    if (this.context.views.queryUnconfirmed()) return;
    const isCurrent = this.context.currentBookGuard();
    const pending = await import("./pending-allocations.component").catch(
      () => {
        if (isCurrent()) this.showLoadFailure("los desgloses pendientes");
      },
    );
    if (!pending) return;
    if (
      !isCurrent() ||
      this.dialogs.openDialogs.length ||
      this.context.views.queryUnconfirmed()
    )
      return;
    const ref = this.dialogs.open(pending.PendingAllocationsComponent, {
      ariaLabelledBy: "pending-title",
      autoFocus: "first-heading",
      delayFocusTrap: false,
      width: "620px",
      maxWidth: "calc(100vw - 24px)",
      data: {
        open: (entry: Entry) =>
          this.openEntry(entry.kind, { initial: entry, allocationOnly: true }),
      },
    });
    ref.afterClosed().subscribe(() => {
      if (isCurrent() && document.activeElement === document.body)
        document.getElementById("ledger-toolbar")?.focus();
    });
  }
  async cashCount(history = false) {
    if (!history && this.context.views.queryUnconfirmed()) return;
    const isCurrent = this.context.currentBookGuard();
    const count = await import("./cash-count.component").catch(() => {
      if (isCurrent()) this.showLoadFailure("el arqueo de efectivo");
    });
    if (!count) return;
    if (
      !isCurrent() ||
      this.dialogs.openDialogs.length ||
      (!history && this.context.views.queryUnconfirmed())
    )
      return;
    const ref = this.dialogs.open(count.CashCountComponent, {
      ariaLabelledBy: "cash-count-title",
      autoFocus: "first-heading",
      delayFocusTrap: false,
      width: "740px",
      height: "720px",
      maxWidth: "calc(100vw - 24px)",
      maxHeight: "calc(100dvh - 24px)",
      data: { history },
    });
    ref
      .afterClosed()
      .subscribe(
        (result: { id: string; date: string; voided: boolean } | undefined) => {
          if (result && isCurrent()) void this.context.reveal(result);
        },
      );
  }
}
