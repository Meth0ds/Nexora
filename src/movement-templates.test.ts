import { expect, it } from "vitest";
import { movementSeed, templateFromEntry } from "./movement-templates";
import type { Entry } from "./types";

const boxes = [
  { id: "1", name: "Caja 1", active: true },
  { id: "2", name: "Caja 2", active: false },
];
const expense = {
  id: "gasto",
  date: "2026-11-06",
  kind: "expense",
  concept: "Pan",
  cents: "1200",
  category: "",
  notes: "",
  boxes: ["1"],
  allocations: [],
  allocated: false,
} as unknown as Entry;

it("conserva la caja de una salida en la plantilla y al duplicarla", () => {
  expect(templateFromEntry(expense)).toMatchObject({
    boxes: ["1"],
    allocations: [],
    split: false,
    fixed_cents: "1200",
  });
  expect(movementSeed(expense, boxes)).toMatchObject({
    boxes: ["1"],
    reassign: false,
    split: false,
  });
});

it("deja sin indicar una caja retirada sin obligar a reasignar la salida", () => {
  const retired = { ...expense, boxes: ["2"] };
  expect(movementSeed(retired, boxes)).toMatchObject({
    boxes: [],
    reassign: false,
    split: false,
    amount: "12,00",
  });
  // Editing keeps what was recorded.
  expect(movementSeed(retired, boxes, true).boxes).toEqual(["2"]);
  expect(movementSeed({ ...retired, kind: "collection" }, boxes).reassign).toBe(
    true,
  );
});
