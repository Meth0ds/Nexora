import { DestroyRef, inject, type Signal } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { currentBookSession } from "./api";
import { BookService, errorText } from "./book.service";
import type { BookDialogs } from "./book-dialogs";
import type { BookViewNavigation } from "./book-view-navigation";
import type { Entry, RestorePreview } from "./types";

export class BookPanels {
  private readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly destroy = inject(DestroyRef);

  constructor(
    private readonly views: BookViewNavigation,
    private readonly protectedScreen: Signal<boolean>,
    private readonly workflows: BookDialogs,
    private readonly resetView: () => void,
    private readonly openVoided: () => void,
  ) {}

  private canOpen(session: string | null) {
    return (
      !this.destroy.destroyed &&
      !this.dialogs.openDialogs.length &&
      !this.protectedScreen() &&
      session === currentBookSession()
    );
  }

  async settings(
    section?:
      | "categories"
      | "alerts"
      | "workspace"
      | "general"
      | "backups"
      | "app"
      | "license",
  ) {
    if (!this.store.book()?.settings || this.dialogs.openDialogs.length) return;
    const session = currentBookSession();
    try {
      const { SettingsComponent } = await import("./settings.component");
      if (!this.canOpen(session)) return;
      const ref = this.dialogs.open(SettingsComponent, {
        ariaLabelledBy: "settings-title",
        autoFocus:
          !section && window.matchMedia("(max-width: 599px)").matches
            ? ".settings-nav nav button"
            : "#settings-section-title",
        data: {
          section,
          openVoided: () => {
            if (this.canOpen(session)) this.openVoided();
          },
          setDensity: (value: string) => this.views.setDensity(value),
          revealHistoryEntry: (entry: Entry) =>
            this.views.revealFromHistory(entry),
          importBookCopy: (checkedCopy: RestorePreview) =>
            this.workflows.openWorkflow({ mode: "catalog", checkedCopy }),
          restoredBook: () => {
            this.resetView();
            this.store.resetQueryForRestore();
            this.snack.dismiss();
          },
        },
        panelClass: "settings-overlay",
        width: "1100px",
        maxWidth: "calc(100vw - var(--settings-inset, 32px))",
        height: "min(812px, calc(100dvh - var(--settings-inset, 32px)))",
        maxHeight: "calc(100dvh - var(--settings-inset, 32px))",
        disableClose: true,
        delayFocusTrap: false,
      });
      ref.afterClosed().subscribe((result) => {
        if (
          this.destroy.destroyed ||
          session !== currentBookSession() ||
          this.protectedScreen()
        )
          return;
        if (result === "restored") {
          this.snack.open("Copia restaurada.", "Cerrar", { duration: 5000 });
        } else if (
          this.views.dayMode() &&
          this.store.query().from < this.views.openingDate()
        ) {
          void this.views.openDay(this.views.openingDate());
        }
      });
    } catch (e) {
      if (this.canOpen(session)) this.snack.open(errorText(e), "Cerrar");
    }
  }
  async about() {
    try {
      const { AboutComponent } = await import("./about.component");
      if (this.destroy.destroyed || this.dialogs.openDialogs.length) return;
      this.dialogs.open(AboutComponent, {
        width: "440px",
        maxWidth: "calc(100vw - 32px)",
      });
    } catch (error) {
      if (!this.destroy.destroyed) this.snack.open(errorText(error), "Cerrar");
    }
  }

  async history(id: string | null, trigger: { focus(): void }) {
    const session = currentBookSession();
    try {
      const { HistoryComponent } = await import("./history.component");
      if (!this.canOpen(session)) return;
      const ref = this.dialogs.open(HistoryComponent, {
        data: {
          id,
          reveal: (entry: Entry) => this.views.revealFromHistory(entry),
        },
        ariaLabelledBy: "history-title",
        autoFocus: "#history-title",
        delayFocusTrap: false,
        width: "1240px",
        maxWidth: "calc(100vw - 24px)",
        height: "min(812px, calc(100dvh - 24px))",
        maxHeight: "calc(100dvh - 24px)",
        disableClose: true,
        restoreFocus: false,
      });
      ref.afterClosed().subscribe(() => {
        if (!this.canOpen(session)) return;
        trigger.focus();
        if (document.activeElement === document.body)
          document.getElementById("ledger-toolbar")?.focus();
      });
    } catch (e) {
      if (this.canOpen(session)) this.snack.open(errorText(e), "Cerrar");
    }
  }
}
