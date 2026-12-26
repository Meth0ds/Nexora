import { signal } from "@angular/core";
import { hasMovementFilters } from "./book.service";
import { errorText } from "./ipc-error";
import type { ReportOptions } from "./report-model";
import type { ReportPreferences } from "./report-preferences";
import type { ReportSession } from "./report-session";
import type { ReportsService } from "./reports.service";
import type { Query } from "./types";

interface ReportSource {
  query: Query;
  selected: string[];
  selectionVersion?: string;
  paged: boolean;
  scopeText(): string;
}

export class ReportGeneration {
  readonly busy = signal(false);
  readonly previewBusy = signal(false);
  readonly changed = signal(false);
  private timer?: ReturnType<typeof setTimeout>;
  private rendering?: AbortController;
  private started = false;
  private queued = false;
  private readonly changes = this.preferences.form.valueChanges.subscribe(
    () => {
      this.changed.set(true);
      this.queued = false;
      this.rendering?.abort();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.generate(), 500);
    },
  );

  constructor(
    private readonly session: ReportSession,
    private readonly service: Pick<ReportsService, "prepare" | "pdf">,
    private readonly preferences: ReportPreferences,
    private readonly source: ReportSource,
  ) {}

  async initialize() {
    await this.preferences.load();
    // The user can generate a preview while preferences are loading. If they
    // change the form, valueChanges already schedules the next generation.
    if (!this.started) await this.generate();
  }

  private prepare(signal: AbortSignal) {
    const { query, selected, paged, selectionVersion } = this.source;
    const { scope, ...settings } = this.preferences.form.getRawValue();
    const boxIds = query.attributed_box ? [query.attributed_box] : query.boxes;
    const options: ReportOptions = {
      ...settings,
      scope: this.source.scopeText(),
      ...(scope === "query" && boxIds.length ? { boxIds } : {}),
      partial:
        scope === "selection" ||
        hasMovementFilters(query) ||
        ["boxes", "outgoing", "income", "custom"].includes(settings.kind),
    };
    return this.service.prepare(
      { ...query, corrected: settings.corrected },
      scope === "selection" ? selected : null,
      options,
      paged,
      signal,
      scope === "selection" ? selectionVersion : undefined,
    );
  }

  async generate() {
    if (!this.session.active || this.session.closing()) return;
    clearTimeout(this.timer);
    if (this.rendering || this.session.exporting()) {
      this.queued = true;
      return;
    }
    this.started = true;
    const controller = new AbortController();
    this.rendering = controller;
    const current = () => !controller.signal.aborted && this.session.active;
    this.busy.set(true);
    this.session.clear();
    this.session.errorTitle.set("No se ha preparado el informe");
    this.session.error.set("");
    try {
      const report = await this.prepare(controller.signal);
      if (!current()) {
        this.session.release(report);
        return;
      }
      this.session.report.set(report);
      this.busy.set(false);
      this.changed.set(false);
      this.previewBusy.set(true);
      const blob = await this.service.pdf(report, controller.signal);
      if (current()) this.session.showPdf(report, blob);
    } catch (e) {
      if (current()) {
        if (this.previewBusy())
          this.session.errorTitle.set("No se ha preparado la vista previa PDF");
        this.session.error.set(errorText(e));
      }
    } finally {
      this.rendering = undefined;
      this.busy.set(false);
      this.previewBusy.set(false);
      this.resume();
    }
  }

  resume() {
    if (!this.queued) return;
    this.queued = false;
    void this.generate();
  }

  dispose() {
    this.changes.unsubscribe();
    clearTimeout(this.timer);
    this.queued = false;
    this.rendering?.abort();
  }
}
