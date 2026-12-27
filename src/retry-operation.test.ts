import { expect, it } from "vitest";
import { RetryOperation } from "./retry-operation";

it("repite el identificador al reintentar y lo renueva tras guardar", () => {
  const retry = new RetryOperation();
  const action = { type: "save_query", item: { name: "Ventas" } };
  const first = retry.id(action);
  expect(retry.id({ ...action })).toBe(first);
  retry.saved();
  expect(retry.id(action)).not.toBe(first);
});

it("no comparte el identificador entre acciones distintas", () => {
  const retry = new RetryOperation();
  const first = retry.id({ type: "delete_query", id: "1" });
  expect(retry.id({ type: "delete_query", id: "2" })).not.toBe(first);
});
