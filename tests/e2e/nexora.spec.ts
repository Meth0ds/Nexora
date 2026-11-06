import { test, expect } from "@playwright/test";
import { today } from "../../src/money";
test("configuración, recaudación agrupada, gasto, informe y recuperación", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  await page.goto("/");
  await page
    .getByLabel("Nombre del negocio o del libro")
    .fill("Nexora · Prueba de negocio");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page.getByLabel("Fecha de apertura").fill(today().slice(0, 7) + "-01");
  await page.getByLabel("Efectivo inicial (€)").fill("450,00");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page.getByRole("button", { name: "Abrir mi libro" }).click();
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Entrada", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Nueva entrada" });
  await form.getByText("Caja 1", { exact: true }).click();
  await form.getByText("Caja 2", { exact: true }).click();
  await form.getByLabel("Importe Caja 1").fill("175,00");
  await form.getByLabel("Importe Caja 2").fill("125,00");
  await form.getByRole("button", { name: "Guardar movimiento" }).click();
  await expect(page.locator(".summary-card.dark strong")).toHaveText(
    "750,00 €",
  );
  await expect(page.locator(".movement-row")).toHaveCount(1);
  await expect(page.locator(".concept-button")).toContainText(
    "Caja 1 + Caja 2",
  );
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const out = page.getByRole("dialog", { name: "Nueva salida" });
  await out
    .getByLabel("Concepto", { exact: true })
    .fill("Material de limpieza");
  await out.getByLabel("Importe", { exact: true }).fill("24,00");
  await out.getByRole("button", { name: "Guardar movimiento" }).click();
  await expect(page.locator(".summary-card.dark strong")).toHaveText(
    "726,00 €",
  );
  await expect(page.locator(".movement-row")).toHaveCount(2);
  await page
    .getByRole("button", { name: "Libro detallado", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: /^Material de limpieza/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page
    .locator(".filter-boxes")
    .getByText("Caja 1", { exact: true })
    .click();
  await expect(page.locator(".query-summary")).toContainText("175,00 €");
  await expect(page.locator(".summary-card.dark strong")).toHaveText(
    "726,00 €",
  );
  await page
    .locator(".query-summary")
    .getByRole("button", { name: "Limpiar filtros" })
    .click();
  await page.getByLabel("Seleccionar Caja 1 + Caja 2", { exact: true }).check();
  await page
    .getByLabel("Seleccionar Material de limpieza", { exact: true })
    .check();
  await page
    .getByRole("button", { name: "Preparar informe", exact: true })
    .click();
  await expect(page.getByTitle("Vista previa del informe PDF")).toBeVisible({
    timeout: 60000,
  });
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Guardar PDF", exact: true }).click();
  const download = await downloadPromise;
  await download.saveAs(testInfo.outputPath("informe.pdf"));
  const csvPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar CSV", exact: true }).click();
  await (await csvPromise).saveAs(testInfo.outputPath("informe.csv"));
  const excelPromise = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Exportar Excel", exact: true })
    .click();
  const excelPath = testInfo.outputPath("informe.xlsx");
  await (await excelPromise).saveAs(excelPath);
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(excelPath);
  expect(workbook.getWorksheet("Movimientos")?.getCell("E2").value).toBe(
    "30000",
  );
  expect(workbook.getWorksheet("Movimientos")?.rowCount).toBe(3);
  await page.getByRole("button", { name: "Cerrar ventana" }).click();
  await page.getByLabel("Quitar selección").click();
  await page.screenshot({
    path: testInfo.outputPath("libro.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Acciones Material de limpieza" })
    .click();
  await page
    .getByRole("button", { name: "Anular movimiento", exact: true })
    .click();
  await expect(page.locator(".summary-card.dark strong")).toHaveText(
    "750,00 €",
  );
  await page.getByRole("button", { name: "Deshacer", exact: true }).click();
  await expect(page.locator(".summary-card.dark strong")).toHaveText(
    "726,00 €",
  );
  await page.reload();
  await expect(page.locator(".summary-card.dark strong")).toHaveText(
    "726,00 €",
  );
  expect(errors).toEqual([]);
  await page
    .getByRole("button", { name: "Libro detallado", exact: true })
    .click();
  const first = page
    .locator(".movement-row")
    .filter({ has: page.getByRole("button", { name: /^Caja 1 \+ Caja 2/ }) });
  const second = page
    .locator(".movement-row")
    .filter({
      has: page.getByRole("button", { name: /^Material de limpieza/ }),
    });
  await second
    .locator(".drag-handle")
    .dragTo(first, { targetPosition: { x: 100, y: 5 } });
  await expect(page.locator(".movement-row").first()).toContainText(
    "Material de limpieza",
  );
  await expect(page.locator(".movement-row").first()).toContainText("426,00 €");
  await expect(page.locator(".summary-card.dark strong")).toHaveText(
    "726,00 €",
  );
  await page.reload();
  await page
    .getByRole("button", { name: "Libro detallado", exact: true })
    .click();
  await expect(page.locator(".movement-row").first()).toContainText(
    "Material de limpieza",
  );
});
