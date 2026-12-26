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
  draft.boxes.forEach((box) => (box.active = false));
  expect(draft.validate(1)?.field).toBe("business");
  expect(draft.validate(2)?.field).toBe("boxes");
  expect(draft.validate(3)?.field).toBe("date");
  expect(draft.validate(4)?.field).toBe("directory");

  draft.form.patchValue({ business: "Tienda", date: "2024-02-29" });
  draft.boxes[1].active = true;
  expect(draft.validate(1)).toBeNull();
  expect(draft.validate(2)).toBeNull();
  expect(draft.validate(3)?.field).toBe("amount");
  draft.form.patchValue({ amount: "0" });
  expect(draft.validate(3)?.field).toBe("zero");
  draft.form.patchValue({ zero: true });
  expect(draft.validate(3)).toBeNull();
});

it("envía las cajas originales y el saldo en céntimos sin alterar la ruta", () => {
  const draft = new SetupDraft(" Mi negocio ");
  draft.form.patchValue({
    date: "2026-02-28",
    amount: "1.230,45",
    directory: "/mi carpeta",
  });
  draft.boxes[0].active = false;
  const action = draft.prepare();
  expect(action).toEqual({
    type: "initialize",
    settings: {
      business: "Mi negocio",
      opening_date: "2026-02-28",
      opening_cents: "123045",
      backup_dir: "/mi carpeta",
      retention: 30,
      check_updates: true,
    },
    boxes: draft.boxes,
    confirm_zero: false,
  });
  draft.boxes[0].active = true;
  expect(action.boxes[0].active).toBe(false);
});
