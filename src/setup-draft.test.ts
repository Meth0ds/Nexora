import "@angular/compiler";
import { expect, it } from "vitest";
import { SetupDraft } from "./setup-draft";

it("valida solo los campos del paso activo al configurar el libro", () => {
  const draft = new SetupDraft("   ");
  draft.form.patchValue({
    date: "2026-02-29",
    amount: "12,345",
    directory: " ",
  });
  expect(draft.validate("business")?.field).toBe("business");
  expect(draft.validate("backups")?.field).toBe("directory");
  expect(draft.validate("boxes")).toBeNull();

  draft.form.patchValue({ business: "Tienda" });
  expect(draft.validate("business")?.field).toBe("date");
  draft.form.patchValue({ date: "2024-02-29" });
  expect(draft.validate("business")?.field).toBe("amount");
  draft.form.patchValue({ amount: "0" });
  expect(draft.validate("business")?.field).toBe("zero");
  draft.form.patchValue({ zero: true });
  expect(draft.validate("business")).toBeNull();
});

it("empieza con las cinco cajas habituales y permite añadir, renombrar y quitar", () => {
  const draft = new SetupDraft("");
  const names = () => draft.boxes.getRawValue().map((box) => box.name);
  expect(names()).toEqual(["Caja 1", "Caja 2", "Caja 3", "Caja 10", "Caja 11"]);
  draft.addBox();
  expect(names().at(-1)).toBe("Caja 4");
  draft.boxes.at(0).controls.name.setValue("Barra");
  draft.removeBox(1);
  expect(names()).toEqual(["Barra", "Caja 3", "Caja 10", "Caja 11", "Caja 4"]);
  const ids = draft.boxes.getRawValue().map((box) => box.id);
  expect(new Set(ids).size).toBe(ids.length);
  while (draft.boxes.length > 1) draft.removeBox(0);
  draft.removeBox(0);
  expect(names()).toEqual(["Caja 4"]);
});

it("señala la caja sin nombre o con un nombre repetido y lo retira al corregirla", () => {
  const draft = new SetupDraft("");
  const first = draft.boxes.at(0).controls.name;
  const second = draft.boxes.at(1).controls.name;
  second.setValue(" caja 1 ");
  expect(first.valid).toBe(false);
  expect(draft.validate("boxes")).toMatchObject({ field: "boxes", index: 0 });
  first.setValue("Barra");
  expect(second.valid).toBe(true);
  expect(draft.validate("boxes")).toBeNull();
  second.setValue("   ");
  expect(draft.validate("boxes")).toMatchObject({
    field: "boxes",
    index: 1,
    message: "Escribe un nombre para la caja.",
  });
});

it("envía las cajas y el saldo en céntimos sin alterar la ruta", () => {
  const draft = new SetupDraft(" Mi negocio ");
  draft.form.patchValue({
    date: "2026-02-28",
    amount: "1.230,45",
    directory: "/mi carpeta",
    zero: true,
  });
  while (draft.boxes.length > 2) draft.removeBox(2);
  draft.boxes.at(1).controls.name.setValue(" Terraza ");
  expect(draft.prepare()).toEqual({
    type: "initialize",
    settings: {
      business: "Mi negocio",
      opening_date: "2026-02-28",
      opening_cents: "123045",
      backup_dir: "/mi carpeta",
      retention: 30,
      check_updates: true,
    },
    boxes: [
      { id: "1", name: "Caja 1", active: true },
      { id: "2", name: "Terraza", active: true },
    ],
    // A confirmation given for a previous zero amount must not be sent.
    confirm_zero: false,
  });
});
