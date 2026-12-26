import { dayDialogSize } from "./book-workflows";
import { DestroyRef, inject, type Signal } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { call, currentBookSession, desktop, previewOnly } from "./api";
import { BookService, emptyQuery, errorText } from "./book.service";
import type { BookViewNavigation } from "./book-view-navigation";
import type {
  WorkflowDialogData,
  WorkflowDialogResult,
} from "./book-workflows.component";
import type { RecurrenceNavigation } from "./recurrences.component";
import type { Entry, Query } from "./types";

export class BookDialogs {
  private readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly destroy = inject(DestroyRef);

  constructor(
    private readonly views: BookViewNavigation,
    private readonly protectedScreen: Signal<boolean>,
    private readonly reviewPending: () => Promise<void>,
  ) {}

  async openWorkflow(data: WorkflowDialogData) {
    if (previewOnly || this.dialogs.openDialogs.length || this.store.saving())
      return;
    const session = currentBookSession();
    try {
      const { BookWorkflowsComponent } =
        await import("./book-workflows.component");
      if (
        this.destroy.destroyed ||
        session !== currentBookSession() ||
        this.dialogs.openDialogs.length
      )
        return;
      const ref = this.dialogs.open<
        InstanceType<typeof BookWorkflowsComponent>,
        WorkflowDialogData,
        WorkflowDialogResult
      >(BookWorkflowsComponent, {
        data: data.mode === "day" ? { ...data, canReveal: true } : data,
        ariaLabelledBy: "workflow-title",
        ...(data.mode === "day"
          ? dayDialogSize
          : {
              width: "620px",
              maxWidth: "calc(100vw - 24px)",
              maxHeight: "calc(100dvh - 24px)",
            }),
        autoFocus: "first-heading",
        delayFocusTrap: false,
      });
      ref.afterClosed().subscribe((result) => {
        if (this.destroy.destroyed || session !== currentBookSession()) return;
        if (
          data.mode === "catalog" &&
          document.activeElement === document.body
        ) {
          requestAnimationFrame(() => {
            if (
              !this.destroy.destroyed &&
              session === currentBookSession() &&
              !this.dialogs.openDialogs.length
            ) {
              document
                .querySelector<HTMLElement>(".books-button, .protected-books")
                ?.focus({ preventScroll: true });
            }
          });
        }
        if (!result) return;
        if ("movement" in result)
          void this.revealDayMovement(result.movement, result.refresh, session);
        else if ("refresh" in result) void this.refreshAfterWorkflow();
        else if ("pendingDate" in result)
          void this.openDayAllocations(result.pendingDate);
        else if (this.views.dayMode())
          void this.views.navigateView("movements", {
            ...emptyQuery(),
            ...result.query,
          });
        else void this.store.navigate({ ...emptyQuery(), ...result.query });
      });
    } catch (error) {
      if (!this.destroy.destroyed && session === currentBookSession())
        this.snack.open(errorText(error), "Cerrar");
    }
  }
  private async revealDayMovement(
    id: string,
    refresh: boolean,
    session: string | null,
  ) {
    try {
      if (refresh) await this.refreshAfterWorkflow();
      const entry = await call<Entry>("ledger_entry", { id });
      if (!this.destroy.destroyed && session === currentBookSession())
        await this.views.revealFromHistory(entry);
    } catch (issue) {
      if (!this.destroy.destroyed && session === currentBookSession())
        this.snack.open(errorText(issue), "Cerrar");
    }
  }

  async openBookTool(
    tool: "import" | "recurrence" | "comparison",
    trigger?: { focus(): void },
    period?: Pick<Query, "from" | "to">,
  ) {
    if (
      !desktop ||
      this.protectedScreen() ||
      this.views.queryUnconfirmed() ||
      this.dialogs.openDialogs.length
    )
      return;
    const session = currentBookSession();
    try {
      const component = await (tool === "import"
        ? import("./import-wizard.component").then(
            ({ ImportWizardComponent }) => ImportWizardComponent,
          )
        : tool === "recurrence"
          ? import("./recurrences.component").then(
              ({ RecurrencesComponent }) => RecurrencesComponent,
            )
          : import("./comparison.component").then(
              ({ ComparisonComponent }) => ComparisonComponent,
            ));
      if (
        this.destroy.destroyed ||
        session !== currentBookSession() ||
        this.protectedScreen() ||
        this.dialogs.openDialogs.length
      )
        return;
      const ref = this.dialogs.open<
        InstanceType<typeof component>,
        Pick<Query, "from" | "to"> | undefined,
        boolean | Query | RecurrenceNavigation
      >(component, {
        data: period,
        ariaLabelledBy: "workflow-title",
        width:
          tool === "comparison"
            ? "960px"
            : tool === "recurrence"
              ? "780px"
              : "680px",
        height:
          tool === "comparison"
            ? "790px"
            : tool === "recurrence"
              ? "720px"
              : undefined,
        disableClose: tool === "recurrence",
        maxWidth: "calc(100vw - 24px)",
        maxHeight: "calc(100dvh - 24px)",
        autoFocus: "first-heading",
        delayFocusTrap: false,
        restoreFocus: !trigger,
      });
      const instance = ref.componentInstance;
      ref.afterClosed().subscribe((result) => {
        if (this.destroy.destroyed || session !== currentBookSession()) return;
        if (trigger && typeof result !== "object")
          requestAnimationFrame(() => {
            if (
              !this.destroy.destroyed &&
              session === currentBookSession() &&
              !this.protectedScreen() &&
              !this.dialogs.openDialogs.length
            ) {
              trigger.focus();
            }
          });
        if (typeof result === "object" && result && "reopenDate" in result) {
          if ("changed" in instance && instance.changed())
            void this.refreshAfterWorkflow();
          void this.openWorkflow({ mode: "day", date: result.reopenDate });
        } else if ("changed" in instance && instance.changed()) {
          void this.refreshAfterWorkflow();
        } else if (typeof result === "object" && result) {
          if (this.views.dayMode())
            void this.views.navigateView("movements", result);
          else void this.store.navigate(result);
        }
      });
    } catch (error) {
      if (!this.destroy.destroyed && session === currentBookSession())
        this.snack.open(errorText(error), "Cerrar");
    }
  }
  private async refreshAfterWorkflow() {
    this.store.refreshRequired.set(true);
    const result = await this.store.refresh();
    if (result === "failed") this.store.requireRefresh();
  }
  private async openDayAllocations(date: string) {
    const result = await this.views.navigateView("day", {
      ...emptyQuery(),
      from: date,
      to: date,
    });
    if (result) await this.reviewPending();
  }
}
