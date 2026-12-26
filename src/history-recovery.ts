import {
  computed,
  DestroyRef,
  inject,
  signal,
  type Signal,
  type WritableSignal,
} from "@angular/core";
import { api } from "./api";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import {
  entrySnapshot,
  historyChanges,
  recoveryOptions,
} from "./history-model";
import type {
  Audit,
  Entry,
  HistoryField,
  HistoryPage,
  HistoryRecoveryPreview,
  HistoryRecoverySelection,
  HistorySide,
} from "./types";

const recoveryChangeKeys: Record<HistoryField, readonly string[]> = {
  date: ["date"],
  concept: ["concept"],
  amount: ["cents"],
  cash: ["kind", "cents", "boxes", "allocated", "allocations"],
  category: ["category"],
  notes: ["notes"],
};

export class HistoryRecovery {
  private readonly store = inject(BookService);
  private readonly destroy = inject(DestroyRef);
  private recoveryFocus = "";
  private recoveryScroll = 0;

  constructor(
    private readonly page: Signal<HistoryPage>,
    private readonly scope: Signal<string | null>,
    private readonly notice: WritableSignal<string>,
    private readonly focus: (selector: string, top?: number) => void,
    private readonly scrollTop: () => number,
    private readonly reload: (preserveScroll: boolean) => Promise<void>,
  ) {}

  readonly recovery = signal<{
    item: Audit;
    side: HistorySide;
    historical: Entry;
  } | null>(null);
  readonly fields = signal<HistoryField[]>([]);
  readonly review = signal<HistoryRecoveryPreview | null>(null);
  readonly recoveryError = signal("");
  readonly fieldError = computed(() => {
    const error = this.recoveryError();
    const [label, ...message] = error.split(":");
    const fields: Record<string, HistoryField> = {
      fecha: "date",
      concepto: "concept",
      importe: "amount",
      cajas: "cash",
      desglose: "cash",
      observaciones: "notes",
      categoría: "category",
    };
    const field =
      fields[label] === "amount" && !this.fields().includes("amount")
        ? "cash"
        : fields[label];
    return message.length && this.fields().includes(field)
      ? { field, message: message.join(":").trim() }
      : null;
  });
  readonly busy = signal(false);
  readonly committed = signal(false);
  readonly options = computed(() => {
    const current = this.page().current;
    const source = this.recovery()?.historical;
    if (!current || !source) return [];
    const changes = this.compareEntries(current, source);
    const fields = recoveryOptions(current, source);
    const separateAmount = fields.some(({ key }) => key === "amount");
    return fields.map((option) => ({
      ...option,
      changes: changes.filter(
        ({ key }) =>
          recoveryChangeKeys[option.key].includes(key) &&
          !(option.key === "cash" && key === "cents" && separateAmount),
      ),
    }));
  });
  readonly selectedFields = computed(() =>
    this.options()
      .filter(({ key }) => this.fields().includes(key))
      .map(({ key }) => key),
  );
  readonly comparison = computed(() => {
    const comparison = this.review();
    return comparison
      ? this.compareEntries(comparison.current, comparison.proposed)
      : [];
  });
  private compareEntries(current: Entry, proposed: Entry) {
    return historyChanges(
      {
        id: 0,
        entry_id: current.id,
        occurred_at: "",
        action: "edición",
        before_json: JSON.stringify(current),
        after_json: JSON.stringify(proposed),
      },
      this.store.boxName,
    );
  }

  canRecover(item: Audit, side: HistorySide) {
    return (
      !!this.page().current &&
      !this.page().current?.voided &&
      ["creación", "edición", "recuperación de valores"].includes(
        item.action,
      ) &&
      !!entrySnapshot(item, side)
    );
  }

  chooseVersion(item: Audit, side: HistorySide) {
    const historical = entrySnapshot(item, side);
    if (!historical || !this.canRecover(item, side)) return;
    this.recoveryScroll = this.scrollTop();
    this.recoveryFocus = `#audit-restore-${item.id}-${side}`;
    this.recovery.set({ item, side, historical });
    this.fields.set([]);
    this.review.set(null);
    this.recoveryError.set("");
    this.focus("#history-title", 0);
  }

  leaveRecovery() {
    if (this.busy() || this.committed()) return;
    this.recovery.set(null);
    this.review.set(null);
    this.recoveryError.set("");
    this.focus(this.recoveryFocus, this.recoveryScroll);
  }

  selectField(field: HistoryField, checked: boolean) {
    if (this.busy()) return;
    this.fields.update((fields) =>
      checked ? [...fields, field] : fields.filter((key) => key !== field),
    );
    this.review.set(null);
    this.recoveryError.set("");
  }

  changeFields() {
    if (this.busy() || this.committed()) return;
    const first = this.selectedFields()[0];
    this.review.set(null);
    this.recoveryError.set("");
    this.focus(first ? `#audit-field-${first} input` : ".audit-fields input");
  }

  private selection(): HistoryRecoverySelection | null {
    const source = this.recovery();
    const fields = this.selectedFields();
    if (!source?.item.entry_id || !fields.length) return null;
    return {
      entry_id: source.item.entry_id,
      event_id: source.item.id,
      side: source.side,
      fields,
    };
  }

  async preview() {
    const selection = this.selection();
    if (!selection || this.busy()) return;
    this.busy.set(true);
    this.recoveryError.set("");
    try {
      const review = await api.previewHistoryRecovery(selection);
      if (this.destroy.destroyed) return;
      this.review.set(review);
      this.focus("#audit-preview-title");
    } catch (error) {
      if (this.destroy.destroyed) return;
      this.recoveryError.set(errorText(error));
      this.focusRecoveryError();
    } finally {
      this.busy.set(false);
    }
  }

  async confirm() {
    const selection = this.selection();
    const preview = this.review()?.preview;
    if (!selection || !preview || this.busy() || this.committed()) return;
    this.busy.set(true);
    this.recoveryError.set("");
    try {
      await this.store.mutate({
        type: "recover_history",
        request: { selection, preview },
      });
      if (!this.destroy.destroyed) await this.recovered(selection.entry_id);
    } catch (error) {
      if (this.destroy.destroyed) return;
      if (error instanceof SavedRefreshError) {
        this.committed.set(true);
        this.focus("#audit-refresh");
      } else {
        this.review.set(null);
        this.recoveryError.set(errorText(error));
        await this.reload(true);
        if (this.destroy.destroyed) return;
        this.fields.set(this.selectedFields());
        this.focusRecoveryError();
      }
    } finally {
      this.busy.set(false);
    }
  }

  async refreshBook() {
    const id = this.scope();
    if (!id || !this.committed() || this.busy()) return;
    this.busy.set(true);
    this.recoveryError.set("");
    try {
      const refreshed = await this.store.refresh();
      if (this.destroy.destroyed) return;
      if (refreshed === "applied") await this.recovered(id);
      else
        this.recoveryError.set(
          "No se ha podido actualizar el libro. Vuelve a intentarlo.",
        );
    } finally {
      this.busy.set(false);
    }
  }

  private async recovered(id: string) {
    this.committed.set(false);
    this.recovery.set(null);
    this.review.set(null);
    this.fields.set([]);
    this.store.highlight(id);
    this.notice.set(
      "Valores recuperados. El cambio está registrado en el historial.",
    );
    await this.reload(false);
    if (this.destroy.destroyed) return;
    this.focus("#history-title", 0);
  }

  private focusRecoveryError() {
    const field = this.fieldError()?.field;
    this.focus(field ? `#audit-field-${field} input` : "#audit-recovery-error");
  }
}
