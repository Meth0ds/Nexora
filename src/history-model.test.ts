import { expect, it } from "vitest";
import { historyChanges } from "./history-model";
import type { Audit } from "./types";

const event: Audit = {
  id: 1,
  entry_id: null,
  occurred_at: "2026-11-17",
  action: "preferencias de informe",
  before_json: JSON.stringify({ kind: "daily", paper: "A4", notes: false }),
  after_json: JSON.stringify({ kind: "monthly", paper: "A3", notes: true }),
};

it("explica las preferencias de informe y tolera un evento ilegible", () => {
  expect(historyChanges(event, String)).toEqual([
    {
      key: "kind",
      label: "Tipo de informe",
      before: "Resumen diario",
      after: "Resumen mensual",
    },
    { key: "notes", label: "Mostrar observaciones", before: "No", after: "Sí" },
    { key: "paper", label: "Papel", before: "A4", after: "A3" },
  ]);
  expect(
    historyChanges({ ...event, after_json: "invalido" }, String)[0].key,
  ).toBe("invalid");
});

it("muestra la denominación de la caja en el momento del cambio", () => {
  const changes = historyChanges(
    {
      ...event,
      action: "creación",
      before_json: null,
      after_json: JSON.stringify({ boxes: ["1"] }),
      context: { boxes: { "1": "Caja anterior" } },
    },
    () => "Caja actual",
  );
  expect(changes[0].after).toBe("Caja anterior");
});
