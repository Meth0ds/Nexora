import { MatButtonModule } from "@angular/material/button";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  untracked,
} from "@angular/core";
import {
  MatDialogModule,
  MAT_DIALOG_DATA,
  MatDialogRef,
  MatDialogState,
} from "@angular/material/dialog";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { BookService, errorText } from "./book.service";
import { api, currentBookSession } from "./api";
import { ErrorMessage } from "./ui";
import type { EntryComponent } from "./entry.component";
import { dateLabel, money } from "./money";
import type { Entry } from "./types";
import { UpdaterService } from "./updater.service";

@Component({
  imports: [MatButtonModule, MatDialogModule, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title id="pending-title">Revisar pendientes</h2>
    <mat-dialog-content>
      @if (reading() && !appending()) {
        <p role="status">Cargando las recaudaciones pendientes…</p>
      } @else if (items().length) {
        <p role="status">
          {{ total() }} recaudaciones sin desglose en esta consulta.
        </p>
        @if (blocked()) {
          <p>
            Podrás completar los desgloses cuando el libro vuelva a admitir
            cambios.
          </p>
        }
        <ul class="pending-list">
          @for (entry of visible(); track entry.id) {
            <li>
              <div>
                <strong>{{ entry.concept }}</strong>
                <p>{{ dateLabel(entry.date) }} · {{ boxNames(entry) }}</p>
              </div>
              <strong class="pending-total">{{ money(entry.cents) }}</strong>
              <button
                mat-stroked-button
                type="button"
                [attr.data-allocation-id]="entry.id"
                [attr.aria-label]="'Completar desglose de ' + entry.concept"
                [disabled]="blocked()"
                (click)="open(entry)"
              >
                Completar desglose
              </button>
            </li>
          }
        </ul>
        @if (hasMore() && !readError()) {
          <button
            mat-button
            type="button"
            [disabled]="reading()"
            (click)="showMore()"
          >
            {{ appending() && reading() ? "Cargando…" : "Mostrar más" }}
          </button>
        }
      } @else if (!readError()) {
        <p role="status">No quedan pendientes en esta consulta.</p>
      }
      @if (readError(); as message) {
        <nx-error
          heading="No se han cargado los desgloses"
          [message]="message"
        />
        <button mat-button type="button" (click)="retryPending()">
          Reintentar
        </button>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close id="pending-close" type="button">
        Cerrar
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .pending-list {
        display: grid;
        list-style: none;
        margin: 0 0 8px;
        padding: 0;
      }
      .pending-list li {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: start;
        gap: var(--space-2) var(--space-3);
        padding-block: var(--space-3);
        border-block-start: 1px solid var(--line);
        overflow-wrap: anywhere;
      }
      .pending-list p {
        margin: 4px 0 0;
        color: var(--muted);
      }
      .pending-list button {
        grid-column: 1 / -1;
        justify-self: start;
        max-inline-size: 100%;
      }
      .pending-total {
        text-align: end;
        font-variant-numeric: tabular-nums;
      }
    `,
  ],
})
export class PendingAllocationsComponent {
  private readonly data = inject<{
    open: (
      entry: Entry,
    ) => Promise<MatDialogRef<EntryComponent, "next"> | undefined>;
  }>(MAT_DIALOG_DATA);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly ref = inject(MatDialogRef<PendingAllocationsComponent>);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly store = inject(BookService);
  private readonly updater = inject(UpdaterService);
  private readonly names = computed(
    () => new Map(this.store.book()?.boxes.map((box) => [box.id, box.name])),
  );
  private readonly view = computed(() => this.store.ledgerPage()?.cursor.view);
  private readonly limit = signal(50);
  private readonly retry = signal(0);
  private readonly pending = signal<Entry[]>([]);
  private readonly loadedView = signal<string | undefined>(undefined);
  private readonly next = signal<string | null>(null);
  private readonly advance = signal<{ index: number; savedId: string } | null>(
    null,
  );
  private request = 0;
  readonly reading = signal(false);
  readonly appending = signal(false);
  readonly readError = signal("");
  readonly items = computed(() =>
    this.view()
      ? this.loadedView() === this.view()
        ? this.pending()
        : []
      : this.store
          .visibleEntries()
          .filter((entry) => entry.pending && !entry.voided),
  );
  readonly visible = computed(() =>
    this.view() ? this.items() : this.items().slice(0, this.limit()),
  );
  readonly total = computed(() =>
    this.view()
      ? (this.store.book()?.totals.pending_count ?? 0)
      : this.items().length,
  );
  readonly hasMore = computed(() =>
    this.view() ? this.next() !== null : this.items().length > this.limit(),
  );
  readonly blocked = computed(
    () =>
      this.store.backupBlocked() ||
      this.store.refreshRequired() ||
      this.store.saving() ||
      this.updater.locked(),
  );
  readonly dateLabel = dateLabel;
  readonly money = money;

  constructor() {
    effect(() => {
      const view = this.view();
      this.retry();
      if (view) untracked(() => this.readPending(view, false));
    });
    effect(() => {
      const advance = this.advance();
      if (!advance || !this.store.book() || this.blocked() || this.reading())
        return;
      if (this.view() && this.loadedView() !== this.view()) return;
      const current = this.items();
      const next = current[advance.index] ?? current[0];
      untracked(() => {
        this.advance.set(null);
        if (this.ref.getState() !== MatDialogState.OPEN) return;
        if (next && next.id !== advance.savedId) void this.open(next);
        else this.restoreFocus(next?.id);
      });
    });
  }
  private async readPending(view: string, append: boolean) {
    const request = ++this.request;
    const session = currentBookSession();
    const isCurrent = () =>
      !this.destroy.destroyed &&
      request === this.request &&
      session === currentBookSession() &&
      this.view() === view;
    this.appending.set(append);
    this.reading.set(true);
    this.readError.set("");
    try {
      let after = append ? this.next() : null;
      const entries = append ? [...this.pending()] : [];
      do {
        const page = await api.pendingAllocations(view, after);
        if (!isCurrent()) return;
        entries.push(...page.entries);
        after = page.next;
      } while (!append && after && entries.length < this.limit());
      this.pending.set(entries);
      this.next.set(after);
      this.loadedView.set(view);
      this.limit.set(Math.max(50, entries.length));
    } catch (error) {
      if (isCurrent()) this.readError.set(errorText(error));
    } finally {
      if (isCurrent()) this.reading.set(false);
    }
  }

  showMore() {
    if (this.reading()) return;
    const view = this.view();
    if (view && this.next()) void this.readPending(view, true);
    if (!view) this.limit.update((limit) => limit + 50);
  }

  retryPending() {
    if (this.appending()) this.showMore();
    else this.retry.update((value) => value + 1);
  }

  boxNames(entry: Entry) {
    return entry.boxes.map((id) => this.names().get(id) ?? id).join(", ");
  }

  async open(entry: Entry) {
    if (this.blocked()) return;
    const index = this.items().findIndex((item) => item.id === entry.id);
    if (index < 0) return;
    const editor = await this.data.open(entry);
    if (!editor || this.destroy.destroyed) return;
    editor
      .afterClosed()
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe((result) => {
        if (this.ref.getState() !== MatDialogState.OPEN) return;
        if (result === "next") {
          this.advance.set({ index, savedId: entry.id });
          return;
        }
        const current = this.items();
        const next = current[index] ?? current[0];
        this.restoreFocus(next?.id);
      });
  }

  private restoreFocus(id?: string) {
    afterNextRender(
      () => {
        if (this.ref.getState() !== MatDialogState.OPEN) return;
        const host = this.host.nativeElement;
        const target = Array.from(
          host.querySelectorAll<HTMLButtonElement>("[data-allocation-id]"),
        ).find(
          (button) => !button.disabled && button.dataset["allocationId"] === id,
        );
        (
          target ?? host.querySelector<HTMLButtonElement>("#pending-close")
        )?.focus();
      },
      { injector: this.injector },
    );
  }
}
