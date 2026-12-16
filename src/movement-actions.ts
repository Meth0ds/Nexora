import { inject, signal, type Signal } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { firstValueFrom } from "rxjs";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { ConfirmComponent } from "./confirm.component";
import { errorCode } from "./ipc-error";
import type { LedgerComponent } from "./ledger.component";
import { money } from "./money";
import type { Entry, EntryView } from "./types";

export class MovementActions {
  private readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly undo = signal<EntryView | null>(null);
  readonly operationError = signal("");
  retryOperation: (() => Promise<void>) | null = null;

  constructor(
    private readonly ledger: Signal<LedgerComponent | undefined>,
    private readonly writesBlocked: Signal<boolean>,
    private readonly queryUnconfirmed: Signal<boolean>,
    private readonly currentBookGuard: () => () => boolean,
  ) {}

  reset() {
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
        if (isCurrent()) this.ledger()?.focusMovement(e.id, { date: e.date, handle: useHandle });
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
      this.snack.open("Orden guardado.", "", { duration: 4000 });
    } catch (err) {
      if (!isCurrent() || err instanceof SavedRefreshError) return;
      const text = errorText(err);
      const retryWithLatest = async (changedOnly: boolean) => {
        try {
          if (!isCurrent() || !await this.store.load() || !isCurrent()) return false;
          const fresh = await this.store.movementById(e.id);
          if (!isCurrent() || !fresh || (changedOnly && fresh.version === e.version)) return false;
          await this.persistMove(fresh, before_id, after_id, true);
          return true;
        } catch (error) {
          if (isCurrent()) this.operationError.set(errorText(error));
          return false;
        }
      };
      this.operationError.set(text);
      if (!autoRetried && errorCode(err) === "CONFLICT" && await retryWithLatest(true)) return;
      if (!isCurrent()) return;
      restoreFocus();
      this.retryOperation = async () => { await retryWithLatest(false); };
    }
  }
  async voidEntry(e: EntryView) {
    if (this.writesBlocked()) return;
    const isCurrent = this.currentBookGuard();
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
      if (!yes || !isCurrent() || this.writesBlocked()) return;
    }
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
        const ref = this.snack.open("Movimiento anulado.", "Deshacer", {
          duration: 10000,
        });
        ref.onAction().subscribe(() => void this.restoreUndo());
      } else this.snack.open("Movimiento recuperado.", "", { duration: 3000 });
    } catch (err) {
      if (isCurrent()) this.snack.open(errorText(err), "Cerrar");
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
      if (isCurrent()) this.undo.set(null);
    } catch (err) {
      if (isCurrent()) this.snack.open(errorText(err), "Cerrar");
    }
  }
}
