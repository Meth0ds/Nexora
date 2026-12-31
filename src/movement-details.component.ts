import { MovementFeedback } from "./movement-feedback";
import { call, previewOnly } from "./api";
import type { CorrectionLink } from "./correction-model";
import { CorrectionComponent } from "./correction.component";
import { MatButtonModule } from "@angular/material/button";
import { MatTooltipModule } from "@angular/material/tooltip";
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  viewChild,
  inject,
  Signal,
  signal,
  computed,
  DestroyRef,
  effect,
  untracked,
} from "@angular/core";
import {
  MatDialog,
  MatDialogState,
  MatDialogModule,
  MatDialogRef,
  MAT_DIALOG_DATA,
} from "@angular/material/dialog";
import { DeviceSettings } from "./device-preferences";
import { MovementSummaryComponent } from "./movement-summary.component";
import { ErrorMessage, Icon } from "./ui";
import { BookService } from "./book.service";
import { isOutgoing, kindLabels, sign } from "./domain";
import { dateLabel, debitMoney, isNegative, money } from "./money";
import type { EntryView } from "./types";
import { MovementAttachmentsComponent } from "./movement-attachments.component";

export interface MovementDetailsData {
  entry: EntryView;
  reviewCorrection?: boolean;
  /** Shown next to the list, which stays in use, instead of on top of it. */
  beside?: boolean;
  /** The list keeps the focus while the panel follows it. */
  quiet?: boolean;
  writesBlocked: Signal<boolean>;
}

@Component({
  imports: [
    MovementSummaryComponent,
    CorrectionComponent,
    ErrorMessage,
    Icon,
    MatButtonModule,
    MatTooltipModule,
    MatDialogModule,
    MovementAttachmentsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./movement-details.component.html",
  styleUrl: "./movement-details.component.scss",
})
export class MovementDetailsComponent {
  private readonly store = inject(BookService);
  private readonly data = inject<MovementDetailsData>(MAT_DIALOG_DATA);
  readonly entry = this.data.entry;
  readonly beside = !!this.data.beside;
  readonly kindLabel = kindLabels[this.entry.kind];
  readonly sign = sign;
  readonly isNegative = isNegative;
  readonly dateLabel = dateLabel;
  private readonly device = inject(DeviceSettings);
  readonly money = (value: string | null) =>
    this.device.value().privacy ? "••••" : money(value);
  readonly debitMoney = (value: string | null) =>
    this.device.value().privacy ? "••••" : debitMoney(value);
  readonly boxes = this.entry.kind === "collection" ? this.boxBreakdown() : [];
  readonly origin = isOutgoing(this.entry.kind)
    ? this.entry.boxes.map(this.store.boxName).join()
    : "";
  readonly writesBlocked = this.data.writesBlocked;

  private readonly ref = inject(MatDialogRef<MovementDetailsComponent>);
  private readonly dialogs = inject(MatDialog);
  private readonly feedback = inject(MovementFeedback);
  private readonly destroy = inject(DestroyRef);
  readonly links = signal<CorrectionLink[]>([]);
  readonly failed = signal(false);
  readonly loading = signal(false);
  readonly activeLink = computed(() =>
    this.links().some((link) => link.active),
  );
  readonly closed = computed(
    () => !!this.store.book()?.closed_days?.[this.entry.date],
  );
  readonly canCorrect =
    !previewOnly &&
    !this.entry.voided &&
    !this.entry.kind.startsWith("adjustment");

  readonly correcting = signal(false);
  private readonly injector = inject(Injector);
  private readonly correction = viewChild(CorrectionComponent);
  private readonly correctButton = viewChild("correctButton", {
    read: ElementRef<HTMLButtonElement>,
  });
  private readonly title = viewChild.required("detailTitle", {
    read: ElementRef<HTMLElement>,
  });

  constructor() {
    // Don't steal the amount field's focus at the end of the opening animation.
    afterNextRender(() => {
      if (!this.correcting() && !this.data.quiet)
        this.title().nativeElement.focus({ preventScroll: true });
    });
    this.ref.keydownEvents().subscribe((event) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        this.correcting()
      ) {
        event.preventDefault();
        this.returnToDetail();
      }
    });
    if (previewOnly) return;
    void this.loadLinks(this.data.reviewCorrection);
    if (!this.beside) return;
    // The book keeps changing while the panel stays open.
    let known = this.store.book();
    effect(() => {
      const book = this.store.book();
      if (book === known) return;
      known = book;
      untracked(() => void this.loadLinks());
    });
  }

  async loadLinks(review = false) {
    if (this.loading()) return;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const links = await call<CorrectionLink[]>("correction_links", {
        id: this.entry.id,
      });
      if (!this.destroy.destroyed && Array.isArray(links))
        this.links.set(links);
      else this.failed.set(true);
    } catch {
      if (!this.destroy.destroyed) this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
    if (
      review &&
      !this.destroy.destroyed &&
      this.ref.getState() === MatDialogState.OPEN &&
      this.dialogs.openDialogs.at(-1) === this.ref
    )
      this.correct();
  }

  correct() {
    if (
      this.loading() ||
      this.failed() ||
      !this.canCorrect ||
      !this.closed() ||
      this.writesBlocked() ||
      this.activeLink()
    )
      return;
    // Correcting has its own form to protect: it opens on top of the book.
    if (this.beside) return this.ref.close("correct");
    this.ref.disableClose = true;
    this.correcting.set(true);
  }

  returnToDetail() {
    if (this.correction()?.busy()) return;
    this.ref.disableClose = false;
    this.correcting.set(false);
    afterNextRender(() => this.correctButton()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  finishCorrection(result: "refresh" | "compensate" | "reopen") {
    this.ref.close();
    if (result !== "refresh")
      this.feedback.success(
        result === "reopen"
          ? "Movimiento corregido. Vuelve a cerrar la jornada."
          : "Compensación registrada. Se conserva el cierre original.",
        "Cerrar",
        6500,
      );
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
