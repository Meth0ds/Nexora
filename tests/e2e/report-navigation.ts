import { expect, type Page } from "@playwright/test";

export async function reportMenu(
  page: Page,
  name: string | RegExp = /Vista actual del libro/,
) {
  const button = page.getByRole("button", { name: "Informes", exact: true });
  await expect(page.locator(".app-shell")).toBeVisible();
  if (await button.isVisible()) await button.click();
  else {
    await page.getByRole("button", { name: "Navegación", exact: true }).click();
    await page.getByRole("tab", { name: "Informes", exact: true }).click();
    return page.getByRole("dialog").getByRole("button", { name });
  }
  return page.getByRole("menuitem", { name });
}
export async function currentReport(page: Page) {
  await (await reportMenu(page)).click();
}
export async function checkReportAccess(page: Page) {
  await expect(await reportMenu(page)).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
