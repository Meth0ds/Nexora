import { beforeEach, expect, it, vi } from "vitest";
import type { CategorySettings } from "./category-model";
import { movementWarning } from "./movement-review";
const call = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ call }));

const settings: CategorySettings = {
  revision: 1,
  items: [],
  rules: [],
  limit_cents: "50000",
};
const expense = {
  id: "original",
  kind: "expense" as const,
  date: "2026-11-06",
  concept: "Endesa",
  cents: "50000",
};
beforeEach(() => {
  call.mockReset();
});

it("comprueba duplicados excluyendo el movimiento editado sin exponer observaciones", async () => {
  const withNotes = { ...expense, notes: "Texto privado" };
  call.mockResolvedValue(false);
  expect(await movementWarning(withNotes, settings)).toBe("");
  expect(call).toHaveBeenCalledWith("possible_duplicate", {
    candidate: expense,
  });
});

it("avisa del posible duplicado aunque el importe no supere el límite", async () => {
  call.mockResolvedValue(true);
  const warning = await movementWarning(expense, settings);
  expect(warning).toContain("Ya hay un movimiento");
  expect(warning).not.toContain("supera el límite");
});

it("combina ambas advertencias en una sola confirmación", async () => {
  call.mockResolvedValue(true);
  const warning = await movementWarning(
    { ...expense, cents: "50001" },
    settings,
  );
  expect(warning).toContain("Ya hay un movimiento");
  expect(warning).toContain("500,01 € supera el límite de 500,00 €");
});

it("si falla la consulta no confunde el error con una autorización para guardar", async () => {
  call.mockRejectedValue(new Error("No disponible"));
  await expect(movementWarning(expense, settings)).rejects.toThrow(
    "No disponible",
  );
});
