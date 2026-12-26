import { FormControl, FormGroup } from "@angular/forms";
import { api, call, previewOnly } from "./api";
import {
  reportLabels,
  type ReportKind,
  type ReportOptions,
} from "./report-model";
import type { ReportSession } from "./report-session";

const fields = [
  "kind",
  "paper",
  "landscape",
  "corporate",
  "notes",
  "breakdown",
] as const;
export type ReportScope = "query" | "selection";

export class ReportPreferences {
  readonly form = new FormGroup({
    scope: new FormControl(this.initialScope, { nonNullable: true }),
    kind: new FormControl<ReportKind>(
      this.initialScope === "selection" ? "custom" : "detailed",
      { nonNullable: true },
    ),
    paper: new FormControl<"A4" | "A3">("A4", { nonNullable: true }),
    landscape: new FormControl(false, { nonNullable: true }),
    corporate: new FormControl(true, { nonNullable: true }),
    notes: new FormControl(false, { nonNullable: true }),
    breakdown: new FormControl(false, { nonNullable: true }),
    corrected: new FormControl(false, { nonNullable: true }),
    hide_balance: new FormControl(false, { nonNullable: true }),
    hide_provenance: new FormControl(false, { nonNullable: true }),
  });

  constructor(
    private readonly initialScope: ReportScope,
    private readonly session: ReportSession,
  ) {}

  async load() {
    const saved = await call<Partial<ReportOptions> | null>(
      "report_preferences",
    ).catch(() => null);
    if (!saved || !this.session.active || this.session.closing()) return;
    const available = {
      ...saved,
      kind:
        this.initialScope === "query" &&
        saved.kind &&
        Object.hasOwn(reportLabels, saved.kind)
          ? saved.kind
          : undefined,
      paper:
        saved.paper === "A4" || saved.paper === "A3" ? saved.paper : undefined,
    };
    const updates = fields.filter(
      (field) =>
        !this.form.controls[field].dirty &&
        available[field] !== undefined &&
        available[field] !== this.form.controls[field].value,
    );
    if (updates.length)
      this.form.patchValue(
        Object.fromEntries(updates.map((field) => [field, available[field]])),
      );
  }

  async save(readOnly: boolean) {
    const changed = fields.filter((field) => this.form.controls[field].dirty);
    if (!changed.length || !this.session.active || previewOnly) return;
    if (readOnly)
      return "Las preferencias del informe no se guardaron. El libro está en solo lectura.";
    this.session.closing.set(true);
    const preferences = Object.fromEntries(
      changed.map((field) => [field, this.form.controls[field].value]),
    );
    try {
      await api.mutate({ type: "save_report_preferences", preferences });
    } catch {
      return "No se han guardado las preferencias del informe.";
    }
  }
}
