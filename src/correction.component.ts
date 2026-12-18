import { SecurityCredentialComponent } from "./security-credential.component";
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatDialogModule, MatDialogRef, MAT_DIALOG_DATA } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatSelectModule } from "@angular/material/select";
import { call, currentBookSession } from "./api";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { correctionDraft, type CorrectionDraft, type CorrectionPreview } from "./correction-model";
import { DateFieldComponent } from "./date-field.component";
import { dateLabel, inputMoney, money, shiftBookDay, today } from "./money";
import { MoneyInputDirective } from "./money-input.directive";
import type { MovementDetailsData } from "./movement-details.component";

interface Review {
  operation: string;
  draft: CorrectionDraft;
  preview: CorrectionPreview;
}

@Component({
  imports: [SecurityCredentialComponent, FormsModule, MatButtonModule, MatDialogModule, MatFormFieldModule,
    MatInputModule, MatSelectModule, DateFieldComponent, MoneyInputDirective],
  templateUrl: "./correction.component.html",
  styleUrl: "./book-workflows.scss",
  styles: [`
    .workflow-totals div { flex-wrap: wrap; }
    .workflow-totals dd { overflow-wrap: anywhere; white-space: normal; }
    .workflow-totals { border-radius: 12px; background: var(--surface-subtle); padding: 8px 14px; }
    .impact { font-weight: 600; color: var(--teal); margin: 0; }
    [role=alert] { color: var(--negative); margin: 0; }
    mat-dialog-actions button { min-height:40px; height:auto; white-space: normal; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CorrectionComponent {
  private readonly data = inject<MovementDetailsData>(MAT_DIALOG_DATA);
  private readonly destroy = inject(DestroyRef);
  private readonly session = currentBookSession();
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly ref = inject(MatDialogRef<CorrectionComponent, "reopen" | "compensate" | "refresh">);
  readonly store = inject(BookService);
  readonly entry = this.data.entry;
  readonly blocked = this.data.writesBlocked;
  readonly busy = signal(false);
  readonly error = signal("");
  readonly review = signal<Review | null>(null);
  readonly today = today;
  readonly dateLabel = dateLabel;
  readonly money = money;
  readonly firstDate = shiftBookDay(this.entry.date, 1);
  compensate = this.entry.date < today();
  date = today();
  amount = inputMoney(this.entry.cents);
  reason = "";
  dayKey = "";
  box = this.entry.allocations.length === 1 ? this.entry.allocations[0].box_id : "";

  private active() {
    return !this.destroy.destroyed && currentBookSession() === this.session;
  }

  private focus(selector: string) {
    afterNextRender(() => {
      if (this.active()) this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
    }, { injector: this.injector });
  }

  edit() {
    if (this.busy()) return;
    this.review.set(null);
    this.dayKey = "";
    this.error.set("");
    this.focus("#corrected-amount");
  }

  async submit() {
    if (this.busy() || this.blocked() || !this.active() || (this.review()?.preview.protected && !this.dayKey)) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set("");
    try {
      const current = this.review();
      if (!current) {
        const draft = correctionDraft(this.entry, {
          amount: this.amount, reason: this.reason, date: this.compensate ? this.date : null, box: this.box,
        }, today());
        const preview = await call<CorrectionPreview>("preview_correction", { draft });
        if (!this.active()) return;
        this.review.set({ operation: crypto.randomUUID(), draft, preview });
        this.focus(".impact");
        return;
      }
      // A transport retry keeps the reviewed payload and operation identifier.
      await this.store.mutate({ type: "correct_movement", ...current,
        ...(this.dayKey ? { credentials: { current: this.dayKey } } : {}),
      });
      if (this.active()) this.ref.close(current.draft.compensation_date ? "compensate" : "reopen");
    } catch (error) {
      if (!this.active()) return;
      if (error instanceof SavedRefreshError) {
        this.ref.close("refresh");
        return;
      }
      this.error.set(errorText(error));
      this.focus("[role=alert]");
    } finally {
      this.dayKey = "";
      this.busy.set(false);
      this.ref.disableClose = false;
    }
  }
}
