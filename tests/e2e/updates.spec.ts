import { test, expect, type Page } from "@playwright/test";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";

async function open(
  page: Page,
  scenario: "success" | "invalid" | "interrupted" | "backup",
) {
  const query = {
    ...monthRange(),
    text: "",
    boxes: [],
    kind: "" as const,
    category: "",
    min_cents: "",
    max_cents: "",
    include_voided: false,
    show_empty: false,
  };
  const book = preview(query);
  book.settings!.check_updates = false;
  await page.addInitScript(
    ({ book, scenario }) => {
      const release = {
        version: "1.7.0",
        notes: "## Mejoras\n- Descarga más rápida",
        phase: "available",
        received: 0,
        total: 0,
      };
      const callbacks = new Map<number, (value: unknown) => void>();
      const events = new Map<string, number>();
      function send(event: string, payload: unknown) {
        callbacks.get(events.get(event)!)?.({ event, payload, id: 1 });
      }
      let finish: ((value: unknown) => void) | undefined;
      let paused = false;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: (fn: (value: unknown) => void) => {
            const n = callbacks.size + 1;
            callbacks.set(n, fn);
            return n;
          },
          invoke: async (command: string, args: Record<string, unknown>) => {
            switch (command) {
              case "plugin:event|listen":
                events.set(String(args.event), Number(args.handler));
                return 1;
              case "plugin:app|version":
                return "1.6.4";
              case "license_status":
                return { required: false, state: "disabled", canWrite: true };
              case "security_status":
                return {
                  phase: "plain",
                  protected: false,
                  revision: 0,
                  session: "test-session",
                  metadataAvailable: true,
                };
              case "get_book":
                return book;
              case "open_ledger":
                return {
                  view: "123",
                  summary: { ...book, entries: [] },
                  movement_count: book.entries.length,
                  page: {
                    cursor: { view: "123", page: 0 },
                    start: 0,
                    entries: book.entries,
                    has_next: false,
                    has_previous: false,
                  },
                };
              case "update_configured":
                return true;
              case "restore_release":
                return scenario === "interrupted"
                  ? { ...release, phase: "interrupted" }
                  : null;
              case "check_release":
                return release;
              case "download_release":
                if (scenario === "invalid")
                  throw Error("signature verification failed");
                if (paused || scenario === "backup")
                  return {
                    ...release,
                    phase: "downloaded",
                    received: 100,
                    total: 100,
                  };
                send("nexora:update-progress", { received: 50, total: 100 });
                return new Promise((resolve) => (finish = resolve));
              case "stop_download":
                paused = true;
                finish?.({
                  ...release,
                  phase: "paused",
                  received: 50,
                  total: 100,
                });
                return;
              case "install_release":
                throw Error("No se pudo crear la copia de recuperación.");
              case "update_event":
              case "schedule_update":
                return;
              default:
                throw Error("Comando no simulado: " + command);
            }
          },
        },
      });
    },
    { book, scenario },
  );
  await page.goto("http://127.0.0.1:1422");
  await page.getByRole("button", { name: "Herramientas", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Actualizaciones", exact: true })
    .click();
  return page.getByRole("dialog", { name: "Actualizaciones", exact: true });
}

test("actualización integrada con pausa, reanudación, cierre y preferencias", async ({
  page,
}, info) => {
  const panel = await open(page, "success");
  await panel.getByText("Buscar actualizaciones", { exact: true }).click();
  await panel.getByText("Descargar actualización", { exact: true }).click();
  await expect(panel.getByText("50 %", { exact: true })).toBeVisible();
  await panel.getByText("Pausar", { exact: true }).click();
  await expect(
    panel.getByText("Descarga pausada", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Descarga pausada", exact: true })
    .click();
  await panel.getByText("Reanudar", { exact: true }).click();
  await expect(panel.getByText("Todo listo para actualizar")).toBeVisible();
  await panel.getByText("Actualizar al salir", { exact: true }).click();
  await panel
    .getByText("Cancelar instalación al salir", { exact: true })
    .click();
  await panel.getByText("Qué hay de nuevo").click();
  await expect(panel.getByText("Descarga más rápida")).toBeVisible();
  await page.screenshot({ path: info.outputPath("actualizaciones.png") });
  await page.setViewportSize({ width: 320, height: 480 });
  await panel.getByText("Preferencias de este equipo").click();
  await expect(
    panel.getByText("Recuperar la vista y el periodo"),
  ).toBeVisible();
  expect(
    await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await panel.getByText("Más tarde", { exact: true }).click();
  await expect(panel).toHaveCount(0);
});
for (const scenario of ["invalid", "interrupted", "backup"] as const) {
  test("recuperación del actualizador · " + scenario, async ({ page }) => {
    const panel = await open(page, scenario);
    if (scenario === "interrupted")
      await expect(
        panel.getByText("La actualización no terminó"),
      ).toBeVisible();
    await panel.getByText("Buscar actualizaciones", { exact: true }).click();
    await panel.getByText("Descargar actualización", { exact: true }).click();
    if (scenario === "backup") {
      await panel.getByText("Reiniciar y actualizar").click();
      await expect(panel.getByRole("alert")).toContainText("copia");
      await expect(panel.getByText("Reintentar instalación")).toBeEnabled();
    } else if (scenario === "invalid") {
      await expect(panel.getByRole("alert")).toContainText("firma");
      await expect(panel.getByText("Reiniciar y actualizar")).toHaveCount(0);
    } else await expect(panel.getByText("Pausar")).toBeVisible();
  });
}
