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
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { BookService } from "./book.service";
import type { EntryComponent } from "./entry.component";
import { dateLabel, money } from "./money";
import type { EntryView } from "./types";
import { UpdaterService } from "./updater.service";

@Component({
  imports: [MatButtonModule, MatDialogModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title id="pending-title">Revisar pendientes</h2>
    <mat-dialog-content>
      @if (items().length) {
        <p role="status">
          {{ items().length }} recaudaciones sin desglose en esta consulta.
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
        @if (items().length > visible().length) {
          <button
            mat-button
            type="button"
            (click)="limit.update(increaseLimit)"
          >
            Mostrar más
          </button>
        }
      } @else {
        <p role="status">No quedan pendientes en esta consulta.</p>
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
      entry: EntryView,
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
  readonly limit = signal(50);
  readonly increaseLimit = (limit: number) => limit + 50;
  readonly items = computed(
    () =>
      this.store
        .book()
        ?.entries.filter((entry) => entry.pending && !entry.voided) ?? [],
  );
  readonly visible = computed(() => this.items().slice(0, this.limit()));
  readonly blocked = computed(
    () =>
      this.store.backupBlocked() ||
      this.store.refreshRequired() ||
      this.store.saving() ||
      this.updater.locked(),
  );
  readonly dateLabel = dateLabel;
  readonly money = money;

  boxNames(entry: EntryView) {
    return entry.boxes.map((id) => this.names().get(id) ?? id).join(", ");
  }

  async open(entry: EntryView) {
    if (this.blocked()) return;
    const index = this.items().findIndex((item) => item.id === entry.id);
    if (index < 0) return;
    const editor = await this.data.open(entry);
    if (!editor || this.destroy.destroyed) return;
    editor.afterClosed()
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe((result) => {
        if (this.ref.getState() !== MatDialogState.OPEN) return;
        const current = this.items();
        const next = current[index] ?? current[0];
        if (
          result === "next" &&
          next &&
          next.id !== entry.id &&
          !this.blocked()
        ) {
          this.open(next);
          return;
        }
        afterNextRender(
          () => {
            const buttons =
              this.host.nativeElement.querySelectorAll<HTMLButtonElement>(
                "[data-allocation-id]",
              );
            const target = Array.from(buttons).find(
              (button) =>
                !button.disabled && button.dataset["allocationId"] === next?.id,
            );
            (
              target ??
              this.host.nativeElement.querySelector<HTMLButtonElement>(
                "#pending-close",
              )
            )?.focus();
          },
          { injector: this.injector },
        );
      });
  }
}
