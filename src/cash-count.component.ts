import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatInputModule } from "@angular/material/input";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatButtonModule } from "@angular/material/button";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from "@angular/core";
import {
  MatDialogModule,
  MAT_DIALOG_DATA,
  MatDialogRef,
  MatDialogState,
} from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { api } from "./api";
import { BookService, SavedRefreshError } from "./book.service";
import { errorCode, errorText } from "./ipc-error";
import { dateLabel, MAX_AMOUNT_CENTS, money, parseMoney } from "./money";
import type {
  CashCountDraft,
  CashCountPage,
  CashCountSnapshot,
  CashDenomination,
} from "./types";
import { ErrorMessage } from "./ui";
import { LicensingService } from "./licensing.service";
import { LicenseWriteNoticeComponent } from "./license-write-notice.component";
import { UpdaterService } from "./updater.service";

const groups = [
  { label: "Billetes", values: [500, 1000, 2000, 5000, 10000, 20000, 50000] },
  { label: "Monedas", values: [1, 2, 5, 10, 20, 50, 100, 200] },
];
const denominations = groups.flatMap((group) => group.values);

@Component({
  imports: [
    MatButtonModule,
    MatButtonToggleModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    ErrorMessage,
    LicenseWriteNoticeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./cash-count.component.html",
  styleUrl: "./cash-count.component.scss",
})
export class CashCountComponent {
  private readonly data = inject<{ history: boolean }>(MAT_DIALOG_DATA);
  readonly ref = inject(
    MatDialogRef<
      CashCountComponent,
      { id: string; date: string; voided: boolean }
    >,
  );
  private readonly destroy = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly store = inject(BookService);
  private readonly updater = inject(UpdaterService);
  private readonly snack = inject(MatSnackBar);
  readonly history = signal(this.data.history);
  readonly mode = signal<"total" | "denominations">("total");
  readonly groups = groups;
  readonly snapshot = signal<CashCountSnapshot | null>(null);
  readonly page = signal<CashCountPage>({ items: [], next_before: null });
  readonly failedHistory = signal(false);
  readonly amount = signal("");
  readonly quantities = signal<Record<number, string>>({});
  readonly reason = signal("");
  readonly confirming = signal(false);
  readonly error = signal("");
  readonly conflictNotice = signal("");
  readonly busy = signal(false);
  readonly committed = signal(false);
  readonly money = money;
  readonly dateLabel = dateLabel;
  readonly time = (stamp: string) =>
    new Date(stamp).toLocaleTimeString("es-ES");
  readonly licensing = inject(LicensingService);
  readonly blocked = computed(
    () =>
      this.licensing.readOnly() ||
      this.store.backupBlocked() ||
      this.store.refreshRequired() ||
      this.store.saving() ||
      this.updater.locked(),
  );
  readonly input = computed(() => this.readCount());
  readonly difference = computed(() => {
    const expected = this.snapshot()?.expected_cents;
    const counted = this.input().cents;
    return expected !== undefined && counted !== null
      ? BigInt(counted) - BigInt(expected)
      : null;
  });
  readonly adjustmentTooLarge = computed(() => {
    const difference = this.difference() ?? 0n;
    return difference > MAX_AMOUNT_CENTS || difference < -MAX_AMOUNT_CENTS;
  });
  readonly canSave = computed(
    () =>
      !!this.snapshot() &&
      this.input().cents !== null &&
      !this.busy() &&
      !this.blocked() &&
      !this.committed(),
  );

  constructor() {
    if (this.history()) void this.loadHistory(null);
    else void this.loadSnapshot();
  }

  setQuantity(cents: number, value: string) {
    this.quantities.update((old) => ({ ...old, [cents]: value }));
  }

  private readCount(): {
    cents: string | null;
    denominations: CashDenomination[] | null;
    error?: string;
  } {
    if (this.mode() === "total") {
      try {
        const amount = this.amount().trim();
        return {
          cents: amount ? parseMoney(amount, true) : null,
          denominations: null,
        };
      } catch (error) {
        return { cents: null, denominations: null, error: errorText(error) };
      }
    }
    const quantities = this.quantities();
    const counts: CashDenomination[] = [];
    let total = 0n;
    for (const cents of denominations) {
      const value = (quantities[cents] ?? "").trim();
      if (!value) continue;
      const quantity = Number(value);
      if (!/^\d+$/.test(value) || quantity > 0xffff_ffff) {
        return {
          cents: null,
          denominations: null,
          error:
            "Introduce cantidades enteras válidas para los billetes y monedas.",
        };
      }
      if (quantity > 0) counts.push({ cents, quantity });
      total += BigInt(cents) * BigInt(quantity);
    }
    if (total > MAX_AMOUNT_CENTS) {
      return {
        cents: null,
        denominations: null,
        error: "El importe no puede superar 90.000.000.000 €.",
      };
    }
    return {
      cents: Object.values(quantities).some((value) => value.trim())
        ? total.toString()
        : null,
      denominations: counts,
    };
  }

  differenceOf(
    value: Pick<CashCountDraft, "counted_cents" | "expected_cents">,
  ) {
    return BigInt(value.counted_cents) - BigInt(value.expected_cents);
  }

  resultText(difference: bigint | null) {
    if (difference === null) return "—";
    if (difference === 0n) return "Cuadra";
    return difference > 0n
      ? "Sobra " + money(difference)
      : "Falta " + money(-difference);
  }

  private focus(selector: string, fallback?: string) {
    afterNextRender(
      () => {
        if (this.ref.getState() !== MatDialogState.OPEN) return;
        const panel = this.host.nativeElement;
        const target = panel.querySelector<HTMLElement>(selector);
        if (target && !target.matches(":disabled")) target.focus();
        else if (fallback) panel.querySelector<HTMLElement>(fallback)?.focus();
      },
      { injector: this.injector },
    );
  }

  async loadSnapshot() {
    if (this.busy()) return;
    const retry = !!this.error();
    this.busy.set(true);
    try {
      const snapshot = await api.cashCountSnapshot();
      if (this.destroy.destroyed) return;
      this.snapshot.set(snapshot);
      this.error.set("");
      if (this.conflictNotice()) this.focus("#cash-count-review");
      else if (retry) this.focus("[data-count-input]");
    } catch (error) {
      if (this.destroy.destroyed) return;
      this.error.set(errorText(error));
      this.focus("[data-count-retry]");
    } finally {
      this.busy.set(false);
    }
  }

  async loadHistory(before: number | null) {
    if (this.busy()) return;
    const trigger = this.host.nativeElement.querySelector("[data-count-history-more]");
    this.busy.set(true);
    try {
      const page = await api.cashCountHistory(before);
      if (!this.destroy.destroyed) {
        const firstNew = page.items[0]?.seq;
        if (before !== null) page.items = [...this.page().items, ...page.items];
        this.page.set(page);
        this.error.set("");
        this.failedHistory.set(false);
        if (page.next_before === null && trigger && document.activeElement === trigger) {
          this.focus(
            firstNew === undefined ? "#cash-count-title" : `#cash-count-history-${firstNew}`,
            "#cash-count-title",
          );
        }
      }
    } catch (error) {
      if (!this.destroy.destroyed) {
        this.failedHistory.set(true);
        this.error.set(errorText(error));
      }
    } finally {
      this.busy.set(false);
    }
  }

  showHistory() {
    this.history.set(true);
    this.page.set({ items: [], next_before: null });
    this.error.set("");
    this.failedHistory.set(false);
    this.focus("#cash-count-title");
    void this.loadHistory(null);
  }

  showCount() {
    this.history.set(false);
    this.error.set("");
    if (!this.snapshot()) {
      this.focus("#cash-count-title");
      void this.loadSnapshot();
    } else {
      this.focus(this.conflictNotice() ? "#cash-count-review" : "[data-count-input]");
    }
  }

  confirmAdjustment() {
    if (!this.canSave() || !this.difference() || this.adjustmentTooLarge())
      return;
    this.error.set("");
    this.conflictNotice.set("");
    this.confirming.set(true);
    this.focus("#count-reason");
  }

  backToCount() {
    this.confirming.set(false);
    this.error.set("");
    this.focus("[data-count-adjust]", "[data-count-input]");
  }

  async save(adjust: boolean) {
    const snapshot = this.snapshot();
    const { cents, denominations: counts } = this.input();
    const reason = adjust ? this.reason().trim() : null;
    if (
      !snapshot ||
      cents === null ||
      !this.canSave() ||
      this.ref.getState() !== MatDialogState.OPEN ||
      (adjust && (!reason || !this.difference() || this.adjustmentTooLarge()))
    )
      return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set("");
    this.conflictNotice.set("");
    let refresh = false;
    try {
      await this.store.mutate({
        type: "record_cash_count",
        draft: {
          ...snapshot,
          counted_cents: cents,
          denominations: counts,
          adjustment_reason: reason,
        },
      });
    } catch (error) {
      if (this.destroy.destroyed) return;
      if (error instanceof SavedRefreshError) {
        this.committed.set(true);
        this.confirming.set(false);
        this.error.set("Actualiza el libro para recuperar la vista.");
        this.focus("[data-count-refresh-book]");
      } else if (errorCode(error) === "CONFLICT") {
        this.confirming.set(false);
        this.snapshot.set(null);
        this.conflictNotice.set(errorText(error));
        refresh = true;
      } else {
        this.error.set(errorText(error));
        this.focus("#cash-count-error");
      }
      if (!refresh) return;
    } finally {
      this.busy.set(false);
      this.ref.disableClose = false;
    }
    if (this.destroy.destroyed) return;
    if (refresh) await this.loadSnapshot();
    else this.finish();
  }

  async refreshBook() {
    if (this.busy() || !this.committed()) return;
    this.busy.set(true);
    const refreshed = await this.store.load();
    this.busy.set(false);
    if (this.destroy.destroyed) return;
    if (refreshed) this.finish();
    else this.error.set("No se ha podido actualizar la vista. Vuelve a intentarlo.");
  }

  private finish() {
    this.snack.open("Arqueo guardado.", "", { duration: 3500 });
    this.committed.set(false);
    this.amount.set("");
    this.quantities.set({});
    this.reason.set("");
    this.confirming.set(false);
    this.snapshot.set(null);
    this.showHistory();
  }
}
