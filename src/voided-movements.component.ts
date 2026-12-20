import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  Signal,
  afterNextRender,
  inject,
  signal,
  viewChild,
  viewChildren,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import {
  MatPaginatorIntl,
  MatPaginatorModule,
} from "@angular/material/paginator";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { call } from "./api";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { DeviceSettings } from "./device-preferences";
import { kindLabels, sign } from "./domain";
import { dateLabel, debitMoney, money } from "./money";
import { MovementImpactComponent } from "./movement-impact.component";
import { pagination } from "./pagination";
import type { Entry } from "./types";
import { Icon } from "./ui";

type VoidedRow = Pick<
  Entry,
  | "id"
  | "version"
  | "date"
  | "concept"
  | "category"
  | "kind"
  | "cents"
  | "voided"
> & { closed: boolean };
type Target = Pick<Entry, "id" | "date" | "voided">;
interface VoidedPage {
  entries: VoidedRow[];
  offset: number;
  total: number;
}
export interface VoidedData {
  current: () => boolean;
  blocked: Signal<boolean>;
  onRecovered: (id: string) => void;
}

@Component({
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatPaginatorModule,
    MatProgressBarModule,
    MovementImpactComponent,
    Icon,
  ],
  providers: [{ provide: MatPaginatorIntl, useFactory: pagination }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./voided-movements.component.html",
  styleUrl: "./voided-movements.component.scss",
})
export class VoidedMovementsComponent {
  private readonly ref =
    inject<MatDialogRef<VoidedMovementsComponent, Target>>(MatDialogRef);
  private readonly data = inject<VoidedData>(MAT_DIALOG_DATA);
  private readonly store = inject(BookService);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  protected readonly blocked = this.data.blocked;
  protected readonly device = inject(DeviceSettings);
  protected readonly labels = kindLabels;
  protected readonly sign = sign;
  protected readonly dateLabel = dateLabel;
  protected readonly debitMoney = debitMoney;
  protected readonly money = money;
  protected readonly size = 20;
  protected readonly text = signal("");
  protected readonly page = signal<VoidedPage>({
    entries: [],
    offset: 0,
    total: 0,
  });
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly error = signal("");
  protected readonly failure = signal("");
  protected readonly selected = signal<VoidedRow | null>(null);
  protected readonly recovered = signal<VoidedRow | null>(null);
  private readonly search =
    viewChild.required<ElementRef<HTMLInputElement>>("search");
  private readonly results = viewChild.required("results", {
    read: ElementRef<HTMLElement>,
  });
  private readonly cancelButton = viewChild("cancelButton", {
    read: ElementRef<HTMLButtonElement>,
  });
  private readonly rowButtons = viewChildren("recoverButton", {
    read: ElementRef<HTMLButtonElement>,
  });
  private readonly notice = viewChild("notice", {
    read: ElementRef<HTMLElement>,
  });
  private timer?: ReturnType<typeof setTimeout>;
  private revision = 0;

  constructor() {
    this.destroy.onDestroy(() => clearTimeout(this.timer));
    this.ref.keydownEvents().subscribe((event) => {
      if (event.key === "Escape" && this.selected()) {
        event.preventDefault();
        if (!this.saving()) this.cancel();
      }
    });
    void this.load(0);
  }

  private active() {
    return !this.destroy.destroyed && this.data.current();
  }

  protected filter(value: string) {
    if (this.saving()) return;
    this.resetChoice();
    this.text.set(value);
    this.recovered.set(null);
    this.failure.set("");
    clearTimeout(this.timer);
    ++this.revision;
    this.loading.set(true);
    this.timer = setTimeout(() => void this.load(0), value ? 180 : 0);
    if (!value) this.search().nativeElement.focus();
  }

  protected async load(offset: number, keepPosition = false) {
    if (!this.active() || this.saving()) return;
    const revision = ++this.revision;
    this.resetChoice();
    this.loading.set(true);
    this.error.set("");
    try {
      const page = await call<VoidedPage>("voided_movements", {
        text: this.text(),
        offset,
        size: this.size,
      });
      if (!this.active() || revision !== this.revision) return;
      if (!keepPosition || page.offset !== this.page().offset)
        this.results().nativeElement.scrollTop = 0;
      this.page.set(page);
    } catch (error) {
      if (this.active() && revision === this.revision)
        this.error.set(errorText(error));
    } finally {
      if (this.active() && revision === this.revision) this.loading.set(false);
    }
  }

  protected choose(row: VoidedRow) {
    if (this.blocked() || this.loading() || this.saving() || row.closed) return;
    this.recovered.set(null);
    this.failure.set("");
    this.selected.set(row);
    this.ref.disableClose = true;
    afterNextRender(
      () => {
        const cancel = this.cancelButton()?.nativeElement;
        cancel?.focus({ preventScroll: true });
        cancel?.closest("li")?.scrollIntoView({ block: "nearest" });
      },
      { injector: this.injector },
    );
  }

  private resetChoice() {
    this.selected.set(null);
    this.ref.disableClose = false;
  }

  protected cancel() {
    const id = this.selected()?.id;
    this.resetChoice();
    afterNextRender(
      () => {
        const button = this.rowButtons().find(
          (item) => item.nativeElement.dataset["id"] === id,
        );
        (button?.nativeElement ?? this.search().nativeElement).focus();
      },
      { injector: this.injector },
    );
  }

  protected async recover(row: VoidedRow) {
    if (
      !this.active() ||
      this.blocked() ||
      this.saving() ||
      row.closed ||
      this.selected() !== row
    )
      return;
    this.saving.set(true);
    try {
      await this.store.mutate({
        type: "void_entry",
        id: row.id,
        version: row.version,
        voided: false,
      });
      if (!this.active()) return;
      this.data.onRecovered(row.id);
      this.recovered.set({ ...row, voided: false });
    } catch (error) {
      if (!this.active()) return;
      if (error instanceof SavedRefreshError) {
        // The write is durable. Return to the book's refresh prompt without offering a second write.
        this.data.onRecovered(row.id);
        this.ref.close();
        return;
      }
      this.failure.set(errorText(error));
    } finally {
      this.saving.set(false);
    }
    // A concurrent edit can change the version or close the day. Read again before another attempt.
    void this.load(this.page().offset, true);
    afterNextRender(() => this.notice()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }
}
