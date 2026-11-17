import "@angular/compiler";
import { Injector, runInInjectionContext } from "@angular/core";
import { MAT_DIALOG_DATA } from "@angular/material/dialog";
import { expect, it, vi } from "vitest";
vi.mock("./api", () => ({ api: { history: vi.fn().mockResolvedValue([]) } }));
import { BookService } from "./book.service";
import { HistoryComponent } from "./history.component";
it("explica las preferencias de informe y tolera un evento ilegible", () => {
  const injector = Injector.create({
    providers: [
      { provide: BookService, useValue: { book: () => ({ boxes: [] }) } },
      { provide: MAT_DIALOG_DATA, useValue: { id: null } },
    ],
  });
  const history = runInInjectionContext(injector, () => new HistoryComponent());
  const base = {
    id: 1,
    entry_id: null,
    occurred_at: "2026-11-17",
    action: "preferencias de informe",
    before_json: JSON.stringify({ kind: "daily", paper: "A4", notes: false }),
    after_json: JSON.stringify({ kind: "monthly", paper: "A3", notes: true }),
  };
  const changes = history.changes(base);
  expect(changes).toContainEqual({
    key: "kind",
    label: "Tipo de informe",
    before: "Resumen diario",
    after: "Resumen mensual",
  });
  expect(changes).toContainEqual({
    key: "paper",
    label: "Papel",
    before: "A4",
    after: "A3",
  });
  expect(changes).toContainEqual({
    key: "notes",
    label: "Mostrar observaciones",
    before: "No",
    after: "Sí",
  });
  expect(history.changes({ ...base, after_json: "invalido" })[0].key).toBe(
    "invalid",
  );
  injector.destroy();
});
