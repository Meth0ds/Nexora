import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("accesibilidad del libro y paneles con recursos de producción", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:1422");
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  const audit = async () => {
    await page.mouse.move(0, 0);
    await page.evaluate(async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      );
    });
    await page.waitForTimeout(300);
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(
      result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.map((n) => ({
          target: n.target,
          summary: n.failureSummary,
        })),
      })),
    ).toEqual([]);
  };
  await audit();
  await page
    .getByRole("button", { name: "Buscar una acción", exact: true })
    .click();
  const palette = page.getByRole("dialog", { name: "Buscar una acción" });
  await expect(palette.getByLabel("¿Qué quieres hacer?")).toBeFocused();
  await audit();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await audit();
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  const discard = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "¿Descartar los cambios?" }),
  });
  await discard.getByRole("button", { name: "Descartar", exact: true }).click();
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Ajustes", exact: true }),
  ).toBeVisible();
  await audit();
});
