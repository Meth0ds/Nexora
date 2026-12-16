import { signal } from "@angular/core";
import { FormControl, FormGroup } from "@angular/forms";
import { errorText } from "./ipc-error";
import { inputMoney, isBookDate, parseMoney } from "./money";
import type { Settings } from "./types";

export type SaveSection = "general" | "backups" | "app";

function settingsForm(settings: Settings) {
  return new FormGroup({
    business: new FormControl(settings.business, { nonNullable: true }),
    opening_date: new FormControl(settings.opening_date, { nonNullable: true }),
    opening: new FormControl(inputMoney(settings.opening_cents), {
      nonNullable: true,
    }),
    backup_dir: new FormControl(settings.backup_dir, { nonNullable: true }),
    retention: new FormControl(settings.retention, { nonNullable: true }),
    check_updates: new FormControl(settings.check_updates, {
      nonNullable: true,
    }),
  });
}

type SettingsForm = ReturnType<typeof settingsForm>;
type Values = ReturnType<SettingsForm["getRawValue"]>;
interface Submission {
  section: SaveSection;
  submitted: Values;
  settings: Settings;
  openingChanged: boolean;
  persistBook: boolean;
}
interface InvalidSetting {
  field: "business" | "opening_date" | "opening" | "backup_dir" | "retention";
  message: string;
}

function acceptSavedValue<T>(control: FormControl<T>, submitted: T, saved: T) {
  if (control.value === submitted) control.reset(saved);
}

export class SettingsDraft {
  readonly form;
  private readonly saved;
  readonly original;

  constructor(settings: Settings) {
    this.form = settingsForm(settings);
    this.saved = signal({ ...settings });
    this.original = this.saved.asReadonly();
  }

  changes(values: Values) {
    const saved = this.original();
    let openingChanged = true;
    try {
      openingChanged = parseMoney(values.opening, true) !== saved.opening_cents;
    } catch {
      // Invalid input is still an unsaved draft.
    }
    return {
      general:
        openingChanged ||
        values.business.trim() !== saved.business ||
        values.opening_date !== saved.opening_date,
      backups:
        values.backup_dir !== saved.backup_dir ||
        values.retention !== saved.retention,
      app: values.check_updates !== saved.check_updates,
    };
  }

  discard(section: SaveSection) {
    const saved = this.original();
    const c = this.form.controls;
    if (section === "general") {
      c.business.reset(saved.business);
      c.opening.reset(inputMoney(saved.opening_cents));
      c.opening_date.reset(saved.opening_date);
    } else if (section === "app") c.check_updates.reset(saved.check_updates);
    else {
      c.backup_dir.reset(saved.backup_dir);
      c.retention.reset(saved.retention);
    }
  }

  resetUpdates(enabled = true) {
    this.saved.update((value) => ({ ...value, check_updates: enabled }));
    this.discard("app");
  }

  prepare(section: SaveSection): Submission | InvalidSetting {
    const submitted = this.form.getRawValue();
    const saved = this.original();
    const settings = { ...saved };
    let openingChanged = false;
    let persistBook: boolean;
    switch (section) {
      case "general":
        settings.business = submitted.business.trim();
        if (!settings.business)
          return {
            field: "business",
            message: "Escribe el nombre de tu negocio.",
          };
        if (!isBookDate(submitted.opening_date))
          return {
            field: "opening_date",
            message: "Elige una fecha entre 1900 y 9999.",
          };
        settings.opening_date = submitted.opening_date;
        try {
          settings.opening_cents = parseMoney(submitted.opening, true);
        } catch (error) {
          return { field: "opening", message: errorText(error) };
        }
        openingChanged =
          settings.opening_cents !== saved.opening_cents ||
          settings.opening_date !== saved.opening_date;
        persistBook = openingChanged || settings.business !== saved.business;
        break;
      case "backups":
        if (!submitted.backup_dir.trim())
          return {
            field: "backup_dir",
            message: "Indica dónde guardar tus copias.",
          };
        if (
          !Number.isInteger(submitted.retention) ||
          submitted.retention < 1 ||
          submitted.retention > 365
        )
          return {
            field: "retention",
            message: "Conserva entre 1 y 365 copias automáticas.",
          };
        settings.backup_dir = submitted.backup_dir;
        settings.retention = submitted.retention;
        persistBook =
          settings.backup_dir !== saved.backup_dir ||
          settings.retention !== saved.retention;
        break;
      case "app":
        settings.check_updates = submitted.check_updates;
        persistBook = settings.check_updates !== saved.check_updates;
        break;
    }
    return { section, submitted, settings, openingChanged, persistBook };
  }

  accept({ section, submitted, settings }: Submission) {
    this.saved.set(settings);
    const controls = this.form.controls;
    // An edit made while the write was pending belongs to the next submission.
    switch (section) {
      case "general":
        acceptSavedValue(
          controls.business,
          submitted.business,
          settings.business,
        );
        acceptSavedValue(
          controls.opening_date,
          submitted.opening_date,
          settings.opening_date,
        );
        acceptSavedValue(
          controls.opening,
          submitted.opening,
          inputMoney(settings.opening_cents),
        );
        break;
      case "backups":
        acceptSavedValue(
          controls.backup_dir,
          submitted.backup_dir,
          settings.backup_dir,
        );
        acceptSavedValue(
          controls.retention,
          submitted.retention,
          settings.retention,
        );
        break;
      case "app":
        acceptSavedValue(
          controls.check_updates,
          submitted.check_updates,
          settings.check_updates,
        );
        break;
    }
  }
}
