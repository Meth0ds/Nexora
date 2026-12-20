import { inject, signal, type Signal } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { MovementFeedback } from "./movement-feedback";
import { firstValueFrom } from "rxjs";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { MovementStatusComponent } from "./movement-status.component";
import { errorCode } from "./ipc-error";
import type { LedgerComponent } from "./ledger.component";
import type { Entry, EntryView } from "./types";

export class MovementActions {
  private readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly feedback = inject(MovementFeedback);
  private readonly undo = signal<EntryView | null>(null);
  private dismissUndo?: () => void;

  recovered(id: string) {
    if (this.undo()?.id === id) {
      this.undo.set(null);
      this.dismissUndo?.();
    }
    this.store.highlight(id);
  }

  readonly operationError = signal("");
  retryOperation: (() => Promise<void>) | null = null;

  constructor(
    private readonly ledger: Signal<LedgerComponent | undefined>,
    private readonly writesBlocked: Signal<boolean>,
    private readonly queryUnconfirmed: Signal<boolean>,
    private readonly currentBookGuard: () => () => boolean,
  ) {}

  reset() {
    this.dismissUndo?.();
    this.undo.set(null);
    this.operationError.set("");
    this.retryOperation = null;
  }

  async persistMove(
    e: Pick<Entry, "id" | "date" | "version">,
    before_id: string | null,
    after_id: string | null,
    autoRetried = false,
  ) {
    if (this.queryUnconfirmed()) return;
    const isCurrent = this.currentBookGuard();
    const useHandle = document.activeElement?.classList.contains("drag-handle");
    const restoreFocus = () =>
      requestAnimationFrame(() => {
        if (isCurrent())
          this.ledger()?.focusMovement(e.id, {
            date: e.date,
            handle: useHandle,
          });
      });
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
      if (!isCurrent()) return;
      this.store.highlight(e.id);
      restoreFocus();
      this.feedback.success("Orden guardado.");
    } catch (err) {
      if (!isCurrent() || err instanceof SavedRefreshError) return;
      const text = errorText(err);
      const retryWithLatest = async (changedOnly: boolean) => {
        try {
          if (!isCurrent() || !(await this.store.load()) || !isCurrent())
            return false;
          const fresh = await this.store.movementById(e.id);
          if (
            !isCurrent() ||
            !fresh ||
            (changedOnly && fresh.version === e.version)
          )
            return false;
          await this.persistMove(fresh, before_id, after_id, true);
          return true;
        } catch (error) {
          if (isCurrent()) this.operationError.set(errorText(error));
          return false;
        }
      };
      this.operationError.set(text);
      if (
        !autoRetried &&
        errorCode(err) === "CONFLICT" &&
        (await retryWithLatest(true))
      )
        return;
      if (!isCurrent()) return;
      restoreFocus();
      this.retryOperation = async () => {
        await retryWithLatest(false);
      };
    }
  }
  async voidEntry(e: EntryView) {
    if (this.writesBlocked()) return;
    const isCurrent = this.currentBookGuard();
    const yes = await firstValueFrom(
      this.dialogs
        .open(MovementStatusComponent, {
          width: "460px",
          maxWidth: "calc(100vw - 24px)",
          maxHeight: "calc(100dvh - 24px)",
          restoreFocus: false,
          ariaLabelledBy: "status-title",
          ariaDescribedBy: "status-effect",
          data: e,
        })
        .afterClosed(),
    );
    if (!isCurrent() || this.dialogs.openDialogs.length) return;
    this.ledger()?.focusActions(e.id);
    if (!yes || this.writesBlocked()) return;
    try {
      await this.store.mutate({
        type: "void_entry",
        id: e.id,
        version: e.version,
        voided: !e.voided,
      });
      if (!isCurrent()) return;
      if (!e.voided) {
        const fresh = this.store.visibleMovement(e.id);
        this.undo.set(fresh ?? { ...e, version: e.version + 1, voided: true });
        const ref = this.feedback.success("Movimiento anulado.", "Deshacer");
        const dismiss = () => ref.dismiss();
        this.dismissUndo = dismiss;
        ref.afterDismissed().subscribe(() => {
          if (this.dismissUndo === dismiss) {
            this.dismissUndo = undefined;
            this.undo.set(null);
          }
        });
        ref.onAction().subscribe(() => void this.restoreUndo());
      } else {
        this.recovered(e.id);
        this.feedback.success("Movimiento recuperado.");
      }
      requestAnimationFrame(() => {
        if (!isCurrent() || document.activeElement !== document.body) return;
        this.ledger()?.focusActions(e.id);
      });
    } catch (err) {
      if (isCurrent() && !(err instanceof SavedRefreshError))
        this.feedback.failure(
          e.voided
            ? "No se pudo recuperar el movimiento."
            : "No se pudo anular el movimiento.",
          errorText(err),
        );
    }
  }
  private async restoreUndo() {
    const e = this.undo();
    if (!e || this.writesBlocked()) return;
    const isCurrent = this.currentBookGuard();
    try {
      await this.store.mutate({
        type: "void_entry",
        id: e.id,
        version: e.version,
        voided: false,
      });
      if (isCurrent()) {
        this.undo.set(null);
        this.store.highlight(e.id);
        this.feedback.success("Anulación deshecha. Movimiento recuperado.");
      }
    } catch (err) {
      if (isCurrent() && !(err instanceof SavedRefreshError))
        this.feedback.failure(
          "No se pudo deshacer la anulación.",
          errorText(err),
        );
    }
  }
}
