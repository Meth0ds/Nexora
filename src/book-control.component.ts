import { Component, computed, inject, signal } from "@angular/core";
import { MAT_DIALOG_DATA, MatDialogModule } from "@angular/material/dialog";
import { MatButtonModule } from "@angular/material/button";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { call } from "./api";
import { BookService, errorText } from "./book.service";
import { dateLabel, money } from "./money";
import { controlSummary, difference, type Health } from "./control-model";
import { Icon } from "./ui";

@Component({
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatButtonToggleModule,
    MatProgressBarModule,
    Icon,
  ],
  templateUrl: "./book-control.component.html",
  styleUrl: "./book-control.component.scss",
})
export class BookControl {
  readonly store = inject(BookService);
  readonly data = inject<{
    ledger: boolean;
    period?: { from: string; to: string };
  }>(MAT_DIALOG_DATA);
  readonly ledger = signal(this.data.ledger);
  readonly all = signal(false);
  readonly health = signal<Health | null>(null);
  readonly busy = signal(false);
  readonly error = signal("");
  readonly date = dateLabel;
  readonly money = money;
  readonly limit = signal(30);
  readonly more = (n: number) => n + 30;
  readonly period = this.data.period ?? this.store.query();
  readonly days = computed(() =>
    (this.health()?.days ?? [])
      .filter(
        (d) =>
          this.all() ||
          ((!this.period.from || d.date >= this.period.from) &&
            (!this.period.to || d.date <= this.period.to)),
      )
      .map(difference),
  );
  readonly totals = computed(() => controlSummary(this.days()));
  readonly backup = computed(() => this.store.book()?.backup_health);
  readonly warning = computed(
    () =>
      this.store.book()?.backup_error ||
      this.store.book()?.backup_status_warning ||
      this.backup()?.local_error ||
      this.backup()?.external_error,
  );
  stamp(value?: string | null) {
    return value
      ? new Date(value).toLocaleString("es-ES")
      : "Sin fecha registrada";
  }
  constructor() {
    void this.load(false);
  }
  async load(check: boolean) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set("");
    try {
      this.health.set(await call<Health>("book_control", { check }));
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
