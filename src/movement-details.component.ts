import { MatButtonModule } from "@angular/material/button";
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  Signal,
} from "@angular/core";
import { MatDialogModule, MAT_DIALOG_DATA } from "@angular/material/dialog";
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
