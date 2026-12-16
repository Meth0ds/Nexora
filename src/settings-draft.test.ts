import "@angular/compiler";
import { expect, it } from "vitest";
import { SettingsDraft, type SaveSection } from "./settings-draft";

const initial = {
  business: "Tienda",
  opening_date: "2026-01-01",
  opening_cents: "1000",
  backup_dir: "/copias",
  retention: 30,
  check_updates: false,
};

function prepare(draft: SettingsDraft, section: SaveSection) {
  const result = draft.prepare(section);
  if ("field" in result) throw new Error(result.message);
  return result;
}

it("normaliza solo los campos enviados y conserva las ediciones posteriores", () => {
  const draft = new SettingsDraft(initial);
  draft.form.patchValue({ business: " Local ", opening: "15", retention: 15 });
  const first = prepare(draft, "general");
  expect(first.openingChanged).toBe(true);
  expect(first.settings.retention).toBe(30);
  draft.form.patchValue({ opening: "16", opening_date: "2026-01-02" });
  draft.accept(first);
  expect(draft.original()).toEqual({
    ...initial,
    business: "Local",
    opening_cents: "1500",
  });
  expect(draft.form.getRawValue()).toMatchObject({
    business: "Local",
    opening: "16",
    opening_date: "2026-01-02",
    retention: 15,
  });
  expect(draft.changes(draft.form.getRawValue())).toEqual({
    general: true,
    backups: true,
    app: false,
  });
});

it("mantiene la carpeta y la retención del nuevo borrador al confirmar el anterior", () => {
  const draft = new SettingsDraft(initial);
  draft.form.patchValue({ backup_dir: "/uno", retention: 1 });
  const first = prepare(draft, "backups");
  draft.form.patchValue({ backup_dir: "/dos", retention: 365 });
  draft.accept(first);
  expect(draft.original()).toMatchObject({ backup_dir: "/uno", retention: 1 });
  expect(prepare(draft, "backups").settings).toMatchObject({
    backup_dir: "/dos",
    retention: 365,
  });
});

it("cambiar solo la densidad no escribe en el libro", () => {
  const draft = new SettingsDraft(initial);
  expect(draft.form.getRawValue()).not.toHaveProperty("density");
  expect(prepare(draft, "app").persistBook).toBe(false);
  draft.form.patchValue({ check_updates: true });
  const first = prepare(draft, "app");
  expect(first.persistBook).toBe(true);
  draft.form.patchValue({ check_updates: false });
  draft.accept(first);
  expect(draft.form.getRawValue()).toMatchObject({ check_updates: false });
  expect(draft.changes(draft.form.getRawValue()).app).toBe(true);
});

it("valida solo la sección que se intenta guardar", () => {
  const draft = new SettingsDraft(initial);
  draft.form.patchValue({ opening: "x", retention: 0 });
  expect(draft.prepare("general")).toMatchObject({ field: "opening" });
  expect(draft.prepare("backups")).toMatchObject({ field: "retention" });
  expect(prepare(draft, "app").persistBook).toBe(false);
  draft.form.patchValue({ opening: "10,0", retention: 30 });
  expect(prepare(draft, "general").persistBook).toBe(false);
  expect(prepare(draft, "backups").persistBook).toBe(false);
});
