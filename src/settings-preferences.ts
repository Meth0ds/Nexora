import { computed, DestroyRef, inject, signal } from "@angular/core";
import { AppearanceService, type ThemePreference } from "./appearance.service";
import { BookService } from "./book.service";
import { api } from "./api";
import {
  decodePreferences,
  DeviceSettings,
  type DevicePreferences,
} from "./device-preferences";
import { inputMoney, parseMoney } from "./money";
import type { SettingsOperations } from "./settings-operations";
import type { SettingsDraft } from "./settings-draft";
import type { BookAlerts } from "./types";

interface ResetState {
  device: DevicePreferences;
  theme: ThemePreference;
  density: string;
  operation: string;
  revision: number;
  recovery: string;
  localRecovered?: boolean;
  saved?: { alerts: BookAlerts; check_updates: boolean };
}
export class SettingsPreferences {
  private readonly reset = signal<ResetState | null>(null);
  readonly canRecover = computed(() => {
    const state = this.reset();
    return !!state && (!state.localRecovered || !!state.saved);
  });
  readonly recoverBook = computed(() => !!this.reset()?.saved);

  private readonly store = inject(BookService);
  private readonly destroy = inject(DestroyRef);
  readonly appearance = inject(AppearanceService);
  readonly device = inject(DeviceSettings);
  readonly value = this.device.value;
  readonly undo = signal<(() => void) | null>(null);
  readonly temporary = computed(
    () =>
      this.appearance.sessionOnly() ||
      this.device.temporary() ||
      this.store.densityTemporary(),
  );
  readonly alerts = signal<BookAlerts>(
    this.store.book()?.alerts ?? { revision: 0, minimum: "", closing_time: "" },
  );
  readonly minimum = signal(this.displayMinimum());
  readonly time = signal(this.alerts().closing_time);
  readonly dirty = computed(
    () =>
      this.minimum() !== this.displayMinimum() ||
      this.time() !== this.alerts().closing_time,
  );
  readonly retry = signal<"device" | "book" | null>(null);

  constructor(
    private readonly operations: SettingsOperations,
    private readonly draft: SettingsDraft,
    private readonly density: (value: string) => void,
  ) {}

  private displayMinimum() {
    return this.alerts().minimum ? inputMoney(this.alerts().minimum) : "";
  }
  discardAlerts() {
    this.minimum.set(this.displayMinimum());
    this.time.set(this.alerts().closing_time);
  }
  async saveAlerts() {
    let minimum: string;
    try {
      minimum = this.minimum().trim() ? parseMoney(this.minimum(), true) : "";
    } catch (error) {
      this.operations.error.set((error as Error).message);
      return;
    }
    const alerts = { ...this.alerts(), minimum, closing_time: this.time() };
    await this.operations.run(async () => {
      await api.mutate({ type: "save_alerts", alerts, reset: false });
      this.accept(alerts);
    }, "Avisos guardados.");
  }
  private accept(next: BookAlerts) {
    const old = this.alerts();
    const changed =
      old.minimum !== next.minimum || old.closing_time !== next.closing_time;
    this.alerts.set({ ...next, revision: old.revision + Number(changed) });
    this.discardAlerts();
  }
  theme(value: ThemePreference, trigger: HTMLElement) {
    const old = this.appearance.preference();
    this.appearance.setPreference(value, trigger);
    this.undo.set(() => this.appearance.setPreference(old));
  }
  readonly activeLayout = computed(() => {
    const {scale, width} = this.value();
    if (this.store.density() === "compact")
      return scale === 100 && width === "narrow" ? "compact" : null;
    if (width !== "auto") return null;
    return scale === 100 ? "comfortable" : scale === 125 ? "large" : null;
  });

  layout(mode: "comfortable" | "compact" | "large") {
    const previous = this.value();
    const density = this.store.density();
    this.device.update({
      scale: mode === "large" ? 125 : 100,
      width: mode === "compact" ? "narrow" : "auto",
    });
    this.density(mode === "compact" ? "compact" : "comfortable");
    this.undo.set(() => {
      this.device.update(previous);
      this.density(density);
    });
  }
  changeDensity(value: string) {
    const old = this.store.density();
    this.density(value);
    this.undo.set(() => this.density(old));
  }
  change(patch: Partial<DevicePreferences>) {
    const old = this.value();
    this.device.update(patch);
    this.undo.set(() => this.device.update(old));
  }
  revert() {
    this.undo()?.();
    this.undo.set(null);
  }
  resetSection(visual: boolean) {
    const defaults = decodePreferences({});
    const old = this.value();
    const theme = this.appearance.preference(),
      density = this.store.density();
    if (visual) {
      this.density("comfortable");
      this.appearance.setPreference("system");
      this.device.update({ accent: defaults.accent, scale: defaults.scale });
    } else {
      this.device.update({ ...defaults, accent: old.accent, scale: old.scale });
    }
    this.undo.set(() => {
      if (visual) {
        this.density(density);
        this.appearance.setPreference(theme);
      }
      this.device.update(old);
    });
  }
  async resetAll(book: boolean, pending = this.retry()) {
    if (!pending) {
      this.undo.set(null);
      this.reset.set({
        device: this.value(),
        theme: this.appearance.preference(),
        density: this.store.density(),
        operation: crypto.randomUUID(),
        recovery: crypto.randomUUID(),
        revision: this.alerts().revision,
      });
      this.device.update(decodePreferences({}));
      this.appearance.setPreference("system");
      this.density("comfortable");
    } else if (pending === "device") {
      // Retry the current values, including edits made since the first attempt.
      this.device.update(this.value());
      this.appearance.setPreference(this.appearance.preference());
      this.density(this.store.density());
    }
    const state = this.reset();
    if (!state) return;
    if (!book || pending === "device") {
      this.retry.set(this.temporary() ? "device" : null);
      this.operations.error.set("");
      this.operations.message.set(
        this.temporary()
          ? "Cambios aplicados solo en esta sesión."
          : "Preferencias del equipo guardadas.",
      );
      return;
    }
    this.retry.set("book");
    await this.operations.run(
      async () => {
        const result = await api.mutate({
          type: "reset_preferences",
          operation: state.operation,
          revision: state.revision,
        });
        if (this.destroy.destroyed) return;
        const saved = JSON.parse(result) as NonNullable<ResetState["saved"]>;
        this.reset.set({ ...state, saved });
        this.alerts.set({
          minimum: "",
          closing_time: "",
          revision: state.revision + 1,
        });
        this.discardAlerts();
        this.draft.resetUpdates();
        this.retry.set(this.temporary() ? "device" : null);
      },
      this.temporary()
        ? "Libro restablecido. Falta guardar las preferencias del equipo."
        : "Preferencias restablecidas.",
    );
  }

  async recover() {
    const state = this.reset();
    if (!state) return;
    const restoreDevice = () => {
      if (state.localRecovered) return;
      const defaults = decodePreferences({});
      const current = this.value();
      const patch: Partial<DevicePreferences> = {};
      for (const key of Object.keys(defaults) as (keyof DevicePreferences)[]) {
        if (current[key] === defaults[key])
          Object.assign(patch, { [key]: state.device[key] });
      }
      if (
        current.incomeKey !== defaults.incomeKey ||
        current.expenseKey !== defaults.expenseKey
      ) {
        delete patch.incomeKey;
        delete patch.expenseKey;
      }
      this.device.update(patch);
      if (this.appearance.preference() === "system")
        this.appearance.setPreference(state.theme);
      if (this.store.density() === "comfortable") this.density(state.density);
      this.undo.set(null);
    };
    if (!state.saved) {
      restoreDevice();
      // An interrupted response may hide a committed reset. Keep the same
      // receipt available for reconciliation even after local recovery.
      if (this.retry() === "book")
        this.reset.set({ ...state, localRecovered: true });
      else {
        this.reset.set(null);
        this.retry.set(null);
      }
      this.operations.error.set("");
      this.operations.message.set("Preferencias del equipo recuperadas.");
      return;
    }
    const previous = state.saved;
    await this.operations.run(async () => {
      const result = await api.mutate({
        type: "undo_preferences",
        operation: state.recovery,
        reset: state.operation,
        revision: state.revision,
      });
      if (this.destroy.destroyed) return;
      this.alerts.set(JSON.parse(result) as BookAlerts);
      this.discardAlerts();
      this.draft.resetUpdates(previous.check_updates);
      restoreDevice();
      this.reset.set(null);
      this.retry.set(null);
    }, "Preferencias recuperadas.");
  }
}
