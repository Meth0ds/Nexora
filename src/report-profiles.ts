import { computed, signal } from "@angular/core";
import { api, call } from "./api";
import { errorText } from "./ipc-error";
import type { ReportPreset } from "./report-model";
import type { ReportPreferences } from "./report-preferences";
import type { ReportSession } from "./report-session";

interface NamedReports {
  revision: number;
  items: ReportPreset[];
}

export class ReportProfiles {
  readonly collection = signal<NamedReports | null>(null);
  readonly name = signal("");
  readonly busy = signal(false);
  readonly saving = signal(false);
  readonly error = signal("");
  readonly status = signal("");
  readonly matching = computed(() => {
    const key = this.name().trim().toLowerCase();
    return this.collection()?.items.find(
      (item) => item.name.toLowerCase() === key,
    );
  });

  constructor(
    private readonly preferences: ReportPreferences,
    private readonly session: ReportSession,
    readonly readOnly: () => boolean,
  ) {}

  async load() {
    if (this.busy() || !this.session.active || this.session.closing()) return;
    this.busy.set(true);
    this.error.set("");
    this.status.set("");
    try {
      const current = await call<NamedReports>("named_reports");
      if (this.session.active) this.collection.set(current);
    } catch (error) {
      this.collection.set(null);
      this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
    }
  }

  apply(item: ReportPreset) {
    if (this.busy() || !this.session.active || this.session.closing()) return;
    const { name, options, corrected, hide_balance, hide_provenance } = item;
    this.name.set(name);
    this.status.set("Perfil aplicado.");
    const form = this.preferences.form;
    // A delayed read of the last report must not overwrite this choice.
    for (const key of Object.keys(options) as (keyof ReportPreset["options"])[])
      form.controls[key].markAsDirty();
    form.patchValue({ ...options, corrected, hide_balance, hide_provenance });
  }

  async save(remove = false) {
    const current = this.collection();
    const name = this.name().trim();
    if (
      this.busy() ||
      this.readOnly() ||
      !current ||
      !name ||
      this.session.closing() ||
      !this.session.active
    )
      return;
    const existing = this.matching();
    if (remove && !existing) return;
    const {
      scope: _scope,
      corrected,
      hide_balance,
      hide_provenance,
      ...options
    } = this.preferences.form.getRawValue();
    const preset = { name, options, corrected, hide_balance, hide_provenance };
    const items = current.items.filter((item) => item !== existing);
    if (!remove) items.push(preset);
    this.error.set("");
    this.status.set("");
    this.busy.set(true);
    this.saving.set(true);
    try {
      const revision = await api.mutate({
        type: "save_named_reports",
        operation: crypto.randomUUID(),
        revision: current.revision,
        items,
      });
      if (!this.session.active) return;
      this.collection.set({ revision: Number(revision), items });
      this.name.set(remove ? "" : name);
      this.status.set(remove ? "Perfil eliminado." : "Perfil guardado.");
    } catch (error) {
      this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
      this.saving.set(false);
    }
  }
}
