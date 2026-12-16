import { MatSnackBar } from "@angular/material/snack-bar";
import { call, previewOnly } from "./api";
import type { CorrectionLink } from "./correction-model";
import { CorrectionComponent } from "./correction.component";
import { MatButtonModule } from "@angular/material/button";
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  Signal,
  signal,
  computed,
  DestroyRef,
} from "@angular/core";
import { MatDialog, MatDialogModule, MatDialogRef, MAT_DIALOG_DATA } from "@angular/material/dialog";
import { BookService } from "./book.service";
import { kindLabels, sign } from "./domain";
import { dateLabel, debitMoney, isNegative, money } from "./money";
import type { EntryView } from "./types";
import { MovementAttachmentsComponent } from "./movement-attachments.component";

export interface MovementDetailsData {
  entry: EntryView;
  writesBlocked: Signal<boolean>;
}

@Component({
  imports: [MatButtonModule, MatDialogModule, MovementAttachmentsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./movement-details.component.html",
  styleUrl: "./movement-details.component.scss",
})
export class MovementDetailsComponent {
  private readonly store = inject(BookService);
  private readonly data = inject<MovementDetailsData>(MAT_DIALOG_DATA);
  readonly entry = this.data.entry;
  readonly kindLabel = kindLabels[this.entry.kind];
  readonly sign = sign;
  readonly isNegative = isNegative;
  readonly dateLabel = dateLabel;
  readonly money = money;
  readonly debitMoney = debitMoney;
  readonly boxes = this.boxBreakdown();
  readonly writesBlocked = this.data.writesBlocked;

  private readonly ref = inject(MatDialogRef<MovementDetailsComponent>);
  private readonly dialogs = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly destroy = inject(DestroyRef);
  readonly links = signal<CorrectionLink[]>([]);
  readonly failed = signal(false);
  readonly activeLink = computed(() => this.links().some(link => link.active));
  readonly closed = computed(() => !!this.store.book()?.closed_days?.[this.entry.date]);
  readonly canCorrect = !previewOnly && !this.entry.voided && !this.entry.kind.startsWith("adjustment");

  constructor() {
    if (!previewOnly) void this.loadLinks();
  }

  async loadLinks() {
    this.failed.set(false);
    try {
      const links = await call<CorrectionLink[]>("correction_links", { id: this.entry.id });
      if (!this.destroy.destroyed && Array.isArray(links)) this.links.set(links);
    } catch {
      if (!this.destroy.destroyed) this.failed.set(true);
    }
  }

  correct() {
    if (!this.canCorrect || !this.closed() || this.writesBlocked() || this.activeLink()) return;
    this.dialogs.open(CorrectionComponent, {
      data: this.data, width: "500px", maxWidth: "calc(100vw - 24px)",
      maxHeight: "calc(100dvh - 24px)", ariaLabelledBy: "correction-title",
      autoFocus: "#corrected-amount", delayFocusTrap: false,
    }).afterClosed().subscribe(result => {
      if (!result || this.destroy.destroyed) return;
      this.ref.close();
      if (result !== "refresh") this.snack.open(result === "reopen"
        ? "Movimiento corregido. Vuelve a cerrar la jornada."
        : "Compensación registrada. Se conserva el cierre original.", "Cerrar", { duration: 6500 });
    });
  }

  private boxBreakdown() {
    const allocations = new Map(
      this.entry.allocations.map(({ box_id, cents }) => [box_id, cents]),
    );
    const names = new Map(
      this.store.book()?.boxes.map(({ id, name }) => [id, name]),
    );
    return this.entry.boxes.map((id) => ({
      id,
      name: names.get(id) ?? id,
      cents: allocations.get(id),
    }));
  }
}
