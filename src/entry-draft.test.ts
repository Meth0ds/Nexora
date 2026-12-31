import { expect, it } from "vitest";
import { amountAfterSplit, validateEntryDraft } from "./entry-draft";
import type { Entry } from "./types";

const draft = {
  date: "2026-03-01",
  openingDate: "2026-01-01",
  kind: "collection" as const,
  amount: "12,34",
  boxes: ["1", "2"],
  split: true,
  amounts: { "1": "0,10", "2": "0,20" },
  concept: " ",
  suggested: "Uno + Dos",
  category: "",
  notes: "",
};

it("al quitar el desglose suma solo las cajas elegidas y nunca convierte un reparto parcial en total", () => {
  const { boxes, amount } = draft;
  expect(amountAfterSplit(boxes, { ...draft.amounts, "3": "90" }, amount)).toBe(
    "0,30",
  );
  expect(amountAfterSplit(boxes, {}, amount)).toBe(amount);
  expect(amountAfterSplit(boxes, { "1": amount }, amount)).toBe(amount);
  expect(amountAfterSplit(boxes, { "1": "7" }, amount)).toBe("");
  expect(amountAfterSplit(boxes, { "1": "7", "2": "1,234" }, amount)).toBe("");
});

it("suma el desglose en céntimos y no usa el importe anterior", () => {
  expect(validateEntryDraft(draft)).toMatchObject({
    field: "valid",
    entry: {
      concept: "Uno + Dos",
      cents: "30",
      allocated: true,
      allocations: [
        { box_id: "1", cents: "10" },
        { box_id: "2", cents: "20" },
      ],
    },
  });
});

it("no reparte un total desconocido y asigna el importe completo a una sola caja", () => {
  expect(validateEntryDraft({ ...draft, split: false })).toMatchObject({
    entry: { allocated: false, allocations: [], cents: "1234" },
  });
  expect(validateEntryDraft({ ...draft, boxes: ["2"] })).toMatchObject({
    entry: { allocated: true, allocations: [{ box_id: "2", cents: "1234" }] },
  });
});

it("rechaza fechas, importes y repartos incompatibles", () => {
  expect(validateEntryDraft({ ...draft, date: "2025-12-31" }).field).toBe(
    "date",
  );
  expect(validateEntryDraft({ ...draft, date: "2026-02-29" }).field).toBe(
    "date",
  );
  expect(validateEntryDraft({ ...draft, amounts: {} })).toMatchObject({
    field: "allocations",
    errors: { "1": expect.any(String), "2": expect.any(String) },
  });
  expect(
    validateEntryDraft({ ...draft, amounts: { "1": "90000000000", "2": "1" } })
      .field,
  ).toBe("total");
  expect(
    validateEntryDraft({
      ...draft,
      initial: { cents: "31" } as Entry,
      allocationOnly: true,
    }).field,
  ).toBe("total");
});

it("descarta las cajas al cambiar a un gasto", () => {
  expect(
    validateEntryDraft({ ...draft, kind: "expense", concept: " Pago " }),
  ).toMatchObject({
    entry: {
      boxes: [],
      allocated: false,
      allocations: [],
      concept: "Pago",
      cents: "1234",
    },
  });
});

it("guarda la caja de una salida como dato, sin repartir el importe", () => {
  for (const kind of ["expense", "other_outgoing"] as const) {
    const input = { ...draft, kind, concept: "Pan", boxes: ["2"], split: true };
    expect(validateEntryDraft(input)).toMatchObject({
      entry: {
        boxes: ["2"],
        allocations: [],
        allocated: false,
        cents: "1234",
        concept: "Pan",
      },
    });
    expect(validateEntryDraft({ ...input, boxes: [] })).toMatchObject({
      field: "valid",
      entry: { boxes: [], allocations: [], allocated: false },
    });
  }
  for (const kind of ["other_income", "adjustment_negative"] as const)
    expect(
      validateEntryDraft({ ...draft, kind, concept: "Pan", boxes: ["2"] }),
    ).toMatchObject({ entry: { boxes: [], allocations: [] } });
});
