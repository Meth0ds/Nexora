import { MatExpansionModule } from "@angular/material/expansion";
import { NgTemplateOutlet } from "@angular/common";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  OnInit,
  output,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSelectModule } from "@angular/material/select";
import { call, currentBookSession } from "./api";
import { BookService, errorText } from "./book.service";
import type { DayReview } from "./book-workflows";
import { CashDenominationsComponent } from "./cash-denominations.component";
import { DayHistoryComponent } from "./day-history.component";
import { denominationCount } from "./denomination-count";
import { errorCode } from "./ipc-error";
import {
  dateLabel,
  inputMoney,
  MAX_AMOUNT_CENTS,
  money,
  parseMoney,
} from "./money";
import { MoneyInputDirective } from "./money-input.directive";
import {
  newPasswordIssue,
  SecurityCredentialComponent,
} from "./security-credential.component";
import { changeDay, changeTime } from "./history-model";
import { ErrorMessage } from "./ui";

type Step = "edit" | "confirm" | "reopen" | "recover" | "history";
type Protection = "keep" | "set" | "remove";

@Component({
  selector: "nx-day-closure",
  imports: [MatExpansionModule,
    NgTemplateOutlet,
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    CashDenominationsComponent,
    DayHistoryComponent,
    MoneyInputDirective,
    SecurityCredentialComponent,
    ErrorMessage,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./day-closure.component.html",
  styleUrl: "./day-closure.component.scss",
})
export class DayClosureComponent implements OnInit {
  readonly day = input.required<string>();
  delta(left:string,right:string){return BigInt(left)-BigInt(right)}
  readonly readOnly = input(false);
  readonly historyOnly = input(false);
  readonly changed = output<void>();
  readonly pending = output<string>();
  readonly canReveal = input(false);
  readonly reveal = output<string>();
  readonly busyChange = output<boolean>();

  private readonly store = inject(BookService);
  private readonly destroy = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly session = currentBookSession();
  private operation?: { payload: string; id: string };

  readonly review = signal<DayReview | null>(null);
  readonly step = signal<Step>("edit");
  readonly busy = signal(false);
  readonly conflict = signal(false);
  readonly error = signal("");
  readonly notice = signal("");
  readonly historyRevision = signal(0);
  readonly counted = signal("");
  readonly byUnits = signal(false);
  readonly quantities = signal<Record<number, string>>({});
  readonly reason = signal("");
  readonly adjust = signal(false);
  readonly protection = signal<Protection>("keep");
  readonly boxValues = signal<Record<string, string>>({});
  readonly cash = computed(() => denominationCount(this.quantities()));
  readonly boxes = computed(() => this.store.book()?.boxes ?? []);
  readonly boxSearch = signal("");
  readonly visibleBoxes = computed(() => {
    const query = this.boxSearch().trim().toLocaleLowerCase("es");
    return this.boxes().filter((box) =>
      box.name.toLocaleLowerCase("es").includes(query),
    );
  });
  readonly fullDate = computed(() =>
    dateLabel(this.day(), {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    }),
  );
  readonly money = money;
  readonly zero = 0n;

  currentKey = "";
  newKey = "";
  repeatKey = "";
  recovery = "";
  savedRecovery = false;

  readonly countedCents = computed(() => {
    if (this.byUnits()) return this.cash().cents;
    try {
      return parseMoney(this.counted(), true);
    } catch {
      return null;
    }
  });
  readonly difference = computed(() => {
    const expected = this.review()?.expected_cents;
    const counted = this.countedCents();
    return expected && counted !== null
      ? BigInt(counted) - BigInt(expected)
      : null;
  });
  readonly absoluteDifference = computed(() => {
    const difference = this.difference() ?? 0n;
    return difference < 0n ? -difference : difference;
  });
  readonly canAdjust = computed(
    () =>
      this.review()?.state === "open" &&
      this.absoluteDifference() > 0n &&
      this.absoluteDifference() <= MAX_AMOUNT_CENTS,
  );
  readonly boxCount = computed(() => {
    try {
      const rows = Object.entries(this.boxValues())
        .filter(([, value]) => value.trim() !== "")
        .map(([box_id, value]) => ({ box_id, cents: parseMoney(value, true) }));
      const total = rows.reduce((sum, row) => sum + BigInt(row.cents), 0n);
      const counted = this.countedCents();
      const remainder = counted === null ? null : BigInt(counted) - total;
      return {
        rows,
        total,
        remainder,
        error:
          remainder !== null && remainder < 0n
            ? "El desglose por caja supera el efectivo contado."
            : "",
      };
    } catch {
      return {
        rows: [],
        total: 0n,
        remainder: null,
        error: "Revisa los importes del desglose.",
      };
    }
  });

  ngOnInit() {
    this.destroy.onDestroy(() => this.clearCredentials());
    if (this.historyOnly()) this.step.set("history");
    void this.reload();
  }

  private active() {
    return !this.destroy.destroyed && this.session === currentBookSession();
  }

  private focus(selector: string) {
    afterNextRender(
      () => {
        if (this.active())
          this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
      },
      { injector: this.injector },
    );
  }

  private async run(task: () => Promise<void>) {
    if (!this.active() || this.busy()) return;
    this.busy.set(true);
    this.busyChange.emit(true);
    this.error.set("");
    try {
      await task();
    } catch (issue) {
      if (!this.active()) return;
      this.error.set(errorText(issue));
      if (errorCode(issue) === "CONFLICT") {
        this.conflict.set(true);
        this.clearCredentials();
        this.go("edit", "#day-refresh");
      } else {
        this.focus("#day-error");
      }
    } finally {
      if (this.active()) {
        this.busy.set(false);
        this.busyChange.emit(false);
      }
    }
  }

  reload() {
    return this.run(() => this.readReview());
  }

  private async readReview() {
    const day = await call<DayReview>("day_review", { date: this.day() });
    if (!this.active()) return;
    const previous = this.review();
    this.review.set(day);
    this.conflict.set(false);
    this.adjust.set(false);
    if (previous?.state !== day.state) {
      this.counted.set(
        day.saved_counted_cents ? inputMoney(day.saved_counted_cents) : "",
      );
    }
  }

  differenceLabel() {
    const difference = this.difference() ?? 0n;
    return difference < 0n
      ? "Faltan"
      : difference > 0n
        ? "Sobran"
        : "Sin diferencia";
  }

  attemptTime(value: string) {
    return `${changeDay(value)} a las ${changeTime(value)}`;
  }

  changeCount(value: string) {
    const previous = this.difference();
    this.counted.set(value);
    if (previous !== this.difference()) this.adjust.set(false);
  }

  useDenominations(enabled: boolean) {
    this.byUnits.set(enabled);
    this.adjust.set(false);
  }

  changeQuantities(value: Record<number, string>) {
    this.quantities.set(value);
    this.adjust.set(false);
  }

  updateBox(id: string, value: string) {
    this.boxValues.update((rows) => ({ ...rows, [id]: value }));
  }

  selectProtection(mode: Protection) {
    this.protection.set(mode);
    this.clearCredentials();
  }

  needsKey(day: DayReview) {
    return (
      !!day.protected &&
      (day.state === "review" || this.protection() !== "keep")
    );
  }

  canReview(day: DayReview) {
    return (
      !this.readOnly() &&
      !this.busy() &&
      !this.conflict() &&
      day.state !== "closed" &&
      this.countedCents() !== null &&
      !this.boxCount().error
    );
  }

  validReason() {
    const value = this.reason().trim();
    return value.length > 0 && [...value].length <= 500;
  }

  keyIssue() {
    return newPasswordIssue(this.newKey, this.repeatKey)?.message ?? "";
  }

  generateRecovery() {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    this.recovery = hex.match(/.{4}/g)!.join("-");
    this.savedRecovery = false;
  }

  canSaveKey() {
    return !this.keyIssue() && this.savedRecovery && !!this.recovery;
  }

  go(step: Step, selector = "#day-step-title") {
    this.step.set(step);
    this.focus(selector);
  }

  startReopen() {
    this.reason.set("");
    this.clearCredentials();
    this.go("reopen");
  }

  startRecovery() {
    this.reason.set("");
    this.clearCredentials();
    this.go("recover");
  }

  back() {
    const previous = this.step();
    this.error.set("");
    this.clearCredentials();
    const compact = matchMedia("(max-width: 760px)").matches;
    this.go(
      "edit",
      previous === "history" && compact
        ? "#show-day-history"
        : "#day-step-title",
    );
  }

  private clearCredentials() {
    this.currentKey = "";
    this.newKey = "";
    this.repeatKey = "";
    this.recovery = "";
    this.savedRecovery = false;
  }

  private identity(payload: object) {
    const serial = JSON.stringify(payload);
    if (this.operation?.payload === serial) return this.operation.id;
    const id = crypto.randomUUID();
    this.operation = { payload: serial, id };
    return id;
  }

  async confirmClose(day: DayReview) {
    if (
      !this.canReview(day) ||
      this.step() !== "confirm" ||
      (this.needsKey(day) && !this.currentKey) ||
      (this.protection() === "set" && !this.canSaveKey())
    )
      return;
    const count = {
      date: day.date,
      expected_cents: day.expected_cents,
      counted_cents: this.countedCents(),
      denominations: this.byUnits() ? this.cash().denominations : null,
      adjustment_reason:
        this.adjust() && this.canAdjust() ? this.reason() : null,
    };
    const draft = {
      expected_revision: day.revision,
      book_revision: day.book_revision,
      reason: this.reason(),
      protection: this.protection(),
      box_count: this.boxCount().rows,
      count,
    };
    const operation = this.identity({ type: "close_day", draft });
    await this.submit(
      {
        type: "close_day",
        operation,
        draft: { ...draft, count: { ...count, id: operation } },
      },
      "Cierre guardado",
    );
  }

  async reopen(day: DayReview) {
    if (
      this.readOnly() ||
      this.conflict() ||
      day.state === "open" ||
      !this.validReason() ||
      this.step() !== "reopen" ||
      (day.protected && !this.currentKey)
    )
      return;
    const payload = {
      type: "reopen_day",
      date: day.date,
      revision: day.revision,
      reason: this.reason(),
    };
    await this.submit(
      { ...payload, operation: this.identity(payload) },
      "Jornada reabierta",
    );
  }

  async recover(day: DayReview) {
    if (
      this.readOnly() ||
      this.conflict() ||
      !day.protected ||
      !this.validReason() ||
      this.step() !== "recover" ||
      !this.currentKey ||
      !this.canSaveKey()
    )
      return;
    const payload = {
      type: "reset_day_protection",
      date: day.date,
      revision: day.revision,
      reason: this.reason(),
    };
    await this.submit(
      { ...payload, operation: this.identity(payload) },
      "Clave restablecida",
    );
  }

  private submit(payload: object, message: string) {
    return this.run(async () => {
      try {
        await call("mutate", {
          action: {
            ...payload,
            credentials: {
              current: this.currentKey || null,
              next: this.newKey || null,
              new_recovery: this.recovery || null,
            },
          },
        });
      } catch (issue) {
        if (errorCode(issue) !== "WRITE_COMMITTED") throw issue;
      } finally {
        this.currentKey = "";
      }
      if (!this.active()) return;
      this.clearCredentials();
      this.changed.emit();
      this.notice.set(message);
      this.historyRevision.update((value) => value + 1);
      this.protection.set("keep");
      this.boxValues.set({});
      this.reason.set("");
      this.go("edit");
      try {
        await this.readReview();
      } catch {
        this.conflict.set(true);
        this.error.set(
          "El cambio se guardó. Actualiza la jornada para ver el estado.",
        );
        this.focus("#day-refresh");
      }
    });
  }
}
