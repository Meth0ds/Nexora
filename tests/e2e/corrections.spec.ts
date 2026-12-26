import { test, expect } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange, shiftBookDay, today } from "../../src/money";
import type { Action } from "../../src/types";

test("una compensación revisada se reintenta con la misma operación y conserva el vínculo", async ({
  page,
}) => {
  const date = shiftBookDay(today(), -1)!;
  const book = preview({
    ...monthRange(),
    text: "",
    boxes: [],
    kind: "",
    category: "",
    min_cents: "",
    max_cents: "",
    include_voided: false,
    show_empty: false,
  });
  book.settings!.opening_date = date;
  book.closed_days = { [date]: "closed" };
  book.days.push({
    date,
    count: 1,
    opening_cents: "45000",
    closing_cents: "35000",
    income_cents: "0",
    outgoing_cents: "10000",
    adjustment_cents: "0",
  });
  book.entries.push({
    date,
    id: "purchase",
    kind: "expense",
    concept: "Compra de material",
    notes: "",
    category: "Compras",
    cents: "10000",
    query_cents: "10000",
    balance_cents: "35000",
    allocations: [],
    boxes: [],
    version: 1,
    position: 1,
    voided: false,
    allocated: false,
    pending: false,
    created_at: date,
    updated_at: date,
  });
  const writes: Action[] = [];
  await page.exposeFunction("recordCorrection", (action: Action) =>
    writes.push(action),
  );
  await page.addInitScript(
    ({ book, day }) => {
      let saved = false;
      const hooks = window as unknown as {
        recordCorrection: (action: Action) => Promise<number>;
      };
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, any>) => {
            if (command === "plugin:event|listen") return 1;
            if (command === "security_status")
              return {
                phase: "plain",
                protected: false,
                session: "test",
                revision: 0,
              };
            if (command === "license_status")
              return { required: false, state: "disabled", canWrite: true };
            if (command === "plugin:app|version") return "1.6.4";
            if (command === "update_configured") return false;
            if (command === "movement_attachments" || command === "recurrences")
              return [];
            if (command === "get_book") return { ...book, query: args.query };
            if (command === "correction_links")
              return saved
                ? [
                    {
                      original_id: "purchase",
                      original_date: book.entries[0].date,
                      adjustment_id: "adjustment",
                      adjustment_date: day,
                      before_cents: "10000",
                      after_cents: "8000",
                      reason: "Ticket revisado",
                      active: true,
                    },
                  ]
                : [];
            if (command === "preview_correction")
              return {
                date: day,
                closing_before: "35000",
                closing_after: "37000",
                delta_cents: "2000",
                affected_days: [],
                closure_revision: 1,
                book_revision: "rev",
              };
            if (command === "mutate_and_get_book") {
              if ((await hooks.recordCorrection(args.action)) === 1)
                throw Error("Fallo de transporte");
              saved = true;
              return { ...book, query: args.query };
            }
            throw Error("Comando inesperado: " + command);
          },
        },
      });
    },
    { book, day: today() },
  );
  await page.goto("http://127.0.0.1:1422");
  const open = async () => {
    await page
      .getByRole("button", { name: "Acciones Compra de material" })
      .click();
    await page.getByRole("menuitem", { name: "Ver detalle" }).click();
  };
  await open();
  await page.getByRole("button", { name: "Corregir importe" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Corregir importe",
    exact: true,
  });
  await dialog.getByLabel("Importe correcto").fill("80");
  await dialog.getByLabel("Motivo de la compensación").fill("Ticket revisado");
  await dialog.getByRole("button", { name: "Revisar impacto" }).click();
  await expect(dialog.getByText("370,00 €", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(0);
  const confirm = dialog.getByRole("button", {
    name: "Registrar compensación",
  });
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText("Fallo de transporte");
  await confirm.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[0]).toMatchObject({
    type: "correct_movement",
    draft: {
      id: "purchase",
      corrected_cents: "8000",
      compensation_date: today(),
    },
    preview: { book_revision: "rev" },
    operation: expect.any(String),
  });
  expect(writes[0]).toEqual(writes[1]);
  await open();
  await expect(
    page.getByRole("button", { name: /Ver historial de la compensación/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Corregir importe" }),
  ).toBeDisabled();
});
