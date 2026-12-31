import {
  computed,
  DestroyRef,
  effect,
  inject,
  linkedSignal,
  signal,
  type Signal,
} from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { api, currentBookSession } from "./api";
import { BookService, errorText } from "./book.service";
import type { BookViewNavigation } from "./book-view-navigation";
import { selectionTotals, type SelectedMovement } from "./selection-totals";
import type { Query } from "./types";

interface SelectionRead {
  ids: ReadonlySet<string>;
  query: Query;
  session: string | null;
}

export class ReportDialogs {
  private readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly destroy = inject(DestroyRef);
  private readonly selectionRead = computed<SelectionRead | null>(() => {
    if (this.store.ledgerPage()) return null;
    if (!this.store.selectedOutside().size || this.protectedScreen())
      return null;
    return {
      ids: this.store.selected(),
      query: this.store.query(),
      session: currentBookSession(),
    };
  });
  private readonly selectionReadResult = signal<{
    request: SelectionRead;
    entries: ReadonlyMap<string, SelectedMovement> | null;
  } | null>(null);
  /** Selected movements already seen, so that filters do not blank the totals. */
  private readonly knownSelection = linkedSignal<
    {
      ids: ReadonlySet<string>;
      visible: ReadonlyMap<string, SelectedMovement>;
      read: ReadonlyMap<string, SelectedMovement> | null | undefined;
    },
    ReadonlyMap<string, SelectedMovement>
  >({
    source: () => {
      const result = this.selectionReadResult();
      return {
        ids: this.store.selected(),
        visible: this.store.visibleById(),
        read:
          result && result.request === this.selectionRead()
            ? result.entries
            : undefined,
      };
    },
    computation: ({ ids, visible, read }, previous) => {
      // Without an answer the last figures stand; a failed read clears them.
      const others = read === undefined ? previous?.value : read;
      const known = new Map<string, SelectedMovement>();
      for (const id of ids) {
        const entry = visible.get(id) ?? others?.get(id);
        if (entry) known.set(id, entry);
      }
      return known;
    },
  });
  readonly selectedTotals = computed(() =>
    this.store.ledgerPage()
      ? this.store.selectedTotals()
      : selectionTotals(this.store.selected(), this.knownSelection()),
  );

  constructor(
    private readonly views: BookViewNavigation,
    private readonly protectedScreen: Signal<boolean>,
    private readonly chips: Signal<readonly { label: string }[]>,
  ) {
    effect((onCleanup) => {
      const request = this.selectionRead();
      this.selectionReadResult.set(null);
      if (!request) return;
      let active = true;
      onCleanup(() => {
        active = false;
      });
      void api
        .snapshot(request.query, [...request.ids], "custom", false)
        .then(({ entries }) => {
          if (
            !active ||
            this.selectionRead() !== request ||
            currentBookSession() !== request.session
          )
            return;
          this.selectionReadResult.set({
            request,
            entries: new Map(entries.map((entry) => [entry.id, entry])),
          });
        })
        .catch(() => {
          // The review dialog can still retry the selection read and report its error.
          if (active) this.selectionReadResult.set({ request, entries: null });
        });
    });
  }

  private canOpen(session: string | null) {
    return (
      !this.destroy.destroyed &&
      !this.protectedScreen() &&
      session === currentBookSession() &&
      !this.dialogs.openDialogs.length &&
      !this.store.selectionPending()
    );
  }

  async reviewSelection() {
    const session = currentBookSession();
    try {
      const { SelectionComponent } = await import("./selection.component");
      if (!this.canOpen(session) || !this.store.selectedCount()) return;
      const ref = this.dialogs.open(SelectionComponent, {
        width: "680px",
        maxWidth: "calc(100vw - 24px)",
        maxHeight: "calc(100dvh - 24px)",
        ariaLabelledBy: "selection-title",
        autoFocus: "first-heading",
        delayFocusTrap: false,
      });
      ref.afterClosed().subscribe((result) => {
        if (
          this.destroy.destroyed ||
          this.protectedScreen() ||
          session !== currentBookSession()
        )
          return;
        if (result === "report") {
          void this.reports("selection");
        } else if (
          // Safari gives the focus of a clicked button to the region around it.
          document.activeElement === document.body ||
          document.activeElement?.id === "main-book"
        ) {
          document.getElementById("ledger-toolbar")?.focus();
        }
      });
    } catch (e) {
      if (this.canOpen(session)) this.snack.open(errorText(e), "Cerrar");
    }
  }
  async reports(scope: "query" | "selection" = "query") {
    if (this.views.queryUnconfirmed() || this.store.selectionPending()) return;
    const session = currentBookSession();
    try {
      const { ReportsComponent } = await import("./reports.component");
      if (
        !this.canOpen(session) ||
        this.views.queryUnconfirmed() ||
        (scope === "selection" && !this.store.selectedCount())
      )
        return;
      this.dialogs.open(ReportsComponent, {
        data: {
          scope,
          filters: this.chips().map(({ label }) => label),
          day: this.views.dayMode(),
        },
        ariaLabelledBy: "report-title",
        width: "100vw",
        maxWidth: "100vw",
        height: "100dvh",
        maxHeight: "100dvh",
        disableClose: true,
        panelClass: "report-overlay",
        autoFocus: "first-heading",
        delayFocusTrap: false,
      });
    } catch (e) {
      if (this.canOpen(session)) this.snack.open(errorText(e), "Cerrar");
    }
  }
}
