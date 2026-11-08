import {
  Component,
  ChangeDetectionStrategy,
  inject,
  input,
  output,
  computed,
} from "@angular/core";
import {
  CdkDrag,
  CdkDragHandle,
  CdkDropList,
  CdkDragDrop,
} from "@angular/cdk/drag-drop";
import { BookService } from "./book.service";
import { UpdaterService } from "./updater.service";
import { UI, Icon } from "./ui";
import { dateLabel, debitMoney, isNegative, money } from "./money";
import { kindLabels, sign } from "./domain";
import type { EntryView, Kind } from "./types";
@Component({
  selector: "nx-ledger",
  standalone: true,
  imports: [...UI, Icon, CdkDrag, CdkDragHandle, CdkDropList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./ledger.component.html",
  styleUrl: "./ledger.component.scss",
})
export class LedgerComponent {
  store = inject(BookService);
  updater = inject(UpdaterService);
  money = money;
  debitMoney = debitMoney;
  isNegative = isNegative;
  dateLabel = dateLabel;
  sign = sign;
  summary = input(false);
  activeDate = input("");
  collapsed = input(new Set<string>());
  toggle = output<string>();
  selectDate = output<string>();
  edit = output<EntryView>();
  create = output<{ date: string; kind: Kind }>();
  insert = output<{ date: string; beforeId?: string; afterId?: string }>();
  history = output<string>();
  voidEntry = output<EntryView>();
  reorder = output<{
    entry: EntryView;
    before: string | null;
    after: string | null;
  }>();
  days = computed(() =>
    [...(this.store.book()?.days ?? [])].sort((a, b) =>
      b.date.localeCompare(a.date),
    ),
  );
  grouped = computed(() => {
    const map = new Map<string, EntryView[]>();
    for (const entry of this.store.book()?.entries ?? []) {
      const list = map.get(entry.date) ?? [];
      list.push(entry);
      map.set(entry.date, list);
    }
    for (const list of map.values())
      list.sort((a, b) => a.position - b.position);
    return map;
  });
  entries = (date: string) => this.grouped().get(date) ?? [];
  allSelected(date: string) {
    const entries = this.entries(date);
    return (
      !!entries.length && entries.every((e) => this.store.selected().has(e.id))
    );
  }
  someSelected(date: string) {
    return (
      !this.allSelected(date) &&
      this.entries(date).some((e) => this.store.selected().has(e.id))
    );
  }
  expanded = (date: string) => !this.collapsed().has(date);
  provenance(e: EntryView) {
    return e.kind === "collection"
      ? e.boxes
          .map(
            (id) =>
              this.store.book()?.boxes.find((b) => b.id === id)?.name ?? id,
          )
          .join(" + ")
      : kindLabels[e.kind];
  }
  move(entry: EntryView, delta: number) {
    if (this.store.saving() || this.updater.locked() || entry.voided) return;
    const list = this.entries(entry.date);
    const target = list[list.findIndex((e) => e.id === entry.id) + delta];
    if (target && !this.store.filtered())
      this.reorder.emit({
        entry,
        before: delta < 0 ? target.id : null,
        after: delta > 0 ? target.id : null,
      });
  }
  drop(event: CdkDragDrop<EntryView[]>) {
    if (
      event.previousIndex === event.currentIndex ||
      this.store.filtered() ||
      this.store.saving() ||
      this.updater.locked()
    )
      return;
    const entry = event.item.data as EntryView;
    const list = event.container.data.filter((e) => e.id !== entry.id);
    const before = list[event.currentIndex]?.id ?? null;
    this.reorder.emit({
      entry,
      before,
      after: before ? null : (list.at(-1)?.id ?? null),
    });
  }
}
