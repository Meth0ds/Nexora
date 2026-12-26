import { test, expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { preview } from "../../src/preview";
import { monthRange } from "../../src/money";
declare global {
  interface Window {
    __reportTest: typeof import("../../src/reportDocument") &
      typeof import("../../src/preview") &
      typeof import("../../src/report-data");
  }
}

test("pagina informes extensos y observaciones largas en A4 y A3", async ({
  page,
}, testInfo) => {
  await page.goto("/__tests/reports");
  await page.waitForFunction(() => !!window.__reportTest);
  for (const landscape of [false, true]) {
    const bytes = await page.evaluate(async (landscape) => {
      const { preview, generatePdf } = window.__reportTest;
      const query = {
        from: "2026-11-01",
        to: "2026-11-30",
        text: "",
        boxes: [],
        kind: "",
        category: "",
        min_cents: "",
        max_cents: "",
        include_voided: false,
        show_empty: false,
      };
      const book = preview(query);
      book.settings!.business = "Documento ficticio · prueba de paginación";
      book.entries = Array.from({ length: 530 }, (_, i) => ({
        id: String(i),
        date: "2026-11-06",
        position: i + 1,
        kind: "expense",
        concept:
          i === 0
            ? "Movimiento ficticio 1. " +
              "Concepto largo de prueba. ".repeat(18)
            : `Movimiento ficticio ${i + 1}`,
        cents: "1",
        category: "Prueba",
        notes:
          i === 1
            ? "Observación extensa para comprobar los saltos de página. ".repeat(
                85,
              )
            : "",
        boxes: [],
        allocations: [],
        allocated: false,
        voided: false,
        version: 1,
        created_at: "",
        updated_at: "",
        balance_cents: "0",
        query_cents: "1",
        pending: false,
      }));
      const pdf = await generatePdf(book, {
        kind: "custom",
        paper: landscape ? "A3" : "A4",
        landscape,
        corporate: !landscape,
        notes: true,
        breakdown: false,
        partial: true,
        scope:
          "Datos ficticios para comprobar la presentación. Sin valor contable.",
      });
      return Array.from(new Uint8Array(await pdf.arrayBuffer()));
    }, landscape);
    const loading = getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: true,
    });
    const document = await loading.promise;
    try {
      expect(document.numPages).toBeGreaterThan(1);
      const text: string[] = [];
      for (let i = 1; i <= document.numPages; i++) {
        const pdfPage = await document.getPage(i);
        const viewport = pdfPage.getViewport({ scale: 1 });
        expect(Math.round(viewport.width)).toBe(landscape ? 1191 : 595);
        expect(Math.round(viewport.height)).toBe(842);
        const content = await pdfPage.getTextContent();
        text.push(
          content.items
            .map((item) => ("str" in item ? item.str : ""))
            .join(" "),
        );
        // Parse every page's drawing commands as well as its text.
        expect(
          (await pdfPage.getOperatorList()).fnArray.length,
        ).toBeGreaterThan(0);
      }
      const allText = text.join(" ").replace(/\s+/g, " ");
      const movements = [...allText.matchAll(/Movimiento ficticio (\d+)/g)].map(
        (match) => Number(match[1]),
      );
      expect(movements).toHaveLength(530);
      expect(new Set(movements)).toEqual(
        new Set(Array.from({ length: 530 }, (_, i) => i + 1)),
      );
      expect(allText.match(/INFORME PARCIAL/g)).toHaveLength(1);
      expect(allText).toContain(
        "Observación extensa para comprobar los saltos de página.",
      );
      expect(text[0]).toContain("Documento ficticio");
      expect(text.at(-1)).toContain(
        `Página ${document.numPages} de ${document.numPages}`,
      );
    } finally {
      await loading.destroy();
    }
    await writeFile(
      testInfo.outputPath(landscape ? "extenso-a3.pdf" : "extenso-a4.pdf"),
      Buffer.from(bytes),
    );
  }
});

test("permite exportar la instantánea aunque falle el motor PDF", async ({
  page,
  context,
}, testInfo) => {
  const query = {
    ...monthRange(),
    text: "",
    boxes: [],
    kind: "",
    category: "",
    min_cents: "",
    max_cents: "",
    include_voided: false,
    show_empty: false,
  };
  const book = preview(query);
  book.settings!.business = "Negocio de exportación independiente";
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: book }),
  );
  await page.route("**/bridge/report_snapshot", (route) =>
    route.fulfill({ json: book }),
  );
  await page.route("**/bridge/report_preferences", (route) =>
    route.fulfill({ json: null }),
  );
  await context.route("**/fonts/*", (route) => route.abort());
  await page.goto("/");
  await page
    .getByRole("button", { name: "Informes de la vista actual", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "Exportar CSV", exact: true }),
  ).toBeEnabled();
  await expect(
    dialog.getByRole("button", { name: "Guardar PDF", exact: true }),
  ).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("vista previa PDF");
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar CSV", exact: true }).click();
  const path = testInfo.outputPath("sin-pdf.csv");
  await (await downloaded).saveAs(path);
  const csv = await readFile(path, "utf8");
  expect(csv).toContain(book.settings!.business);
  expect(csv).toContain("Consulta completa");
  expect(csv).toContain('"Debe";"Haber"');
});

test("una consulta reabre con el último tipo de informe guardado", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/report_preferences", (route) =>
    route.fulfill({ json: { kind: "monthly", paper: "A4" } }),
  );
  await page.route("**/bridge/report_snapshot", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.goto("/");
  const request = page.waitForRequest("**/bridge/report_snapshot");
  await page
    .getByRole("button", { name: "Informes de la vista actual", exact: true })
    .click();
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  expect((await request).postDataJSON().reportKind).toBe("monthly");
  await expect(
    report.getByRole("combobox", { name: "Tipo de informe", exact: true }),
  ).toHaveText("Resumen mensual");
});

test("una exportación por caja solo desglosa las cajas filtradas", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/report_preferences", (route) =>
    route.fulfill({ json: { kind: "detailed", breakdown: true } }),
  );
  await page.route("**/bridge/report_snapshot", (route) => {
    const { query } = route.request().postDataJSON();
    expect(query.boxes).toEqual(["1"]);
    const book = preview(query);
    book.entries = [
      {
        id: "venta",
        date: query.from,
        kind: "collection",
        concept: "Cierre de ventas",
        position: 1,
        cents: "30000",
        query_cents: "17500",
        balance_cents: "30000",
        boxes: ["1", "2"],
        allocations: [
          { box_id: "1", cents: "17500" },
          { box_id: "2", cents: "12500" },
        ],
        allocated: true,
        voided: false,
        pending: false,
        version: 1,
        created_at: "",
        updated_at: "",
        category: "",
        notes: "",
      },
    ];
    return route.fulfill({ json: book });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await page
    .locator(".filter-boxes")
    .getByText("Caja 1", { exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Quitar filtro Caja 1" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Informes de la vista actual", exact: true })
    .click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar CSV", exact: true }).click();
  const csv = await readFile((await (await download).path())!, "utf8");
  expect(csv).toContain("Caja 1: 175,00 €");
  expect(csv).not.toContain("Caja 2");
});

test("un perfil de informe cambia la perspectiva y las columnas sin alterar la consulta", async ({
  page,
}) => {
  await page.route("**/bridge/get_book", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.route("**/bridge/report_preferences", (route) =>
    route.fulfill({ json: null }),
  );
  await page.route("**/bridge/named_reports", (route) =>
    route.fulfill({
      json: {
        revision: 1,
        items: [
          {
            name: "Para gestoría",
            corrected: true,
            hide_provenance: true,
            hide_balance: true,
            options: {
              kind: "detailed",
              paper: "A4",
              landscape: false,
              notes: false,
              breakdown: false,
              corporate: true,
            },
          },
        ],
      },
    }),
  );
  await page.route("**/bridge/report_snapshot", (route) =>
    route.fulfill({ json: preview(route.request().postDataJSON().query) }),
  );
  await page.goto("/");
  await page
    .getByRole("button", { name: "Informes de la vista actual", exact: true })
    .click();
  const report = page.getByRole("dialog", { name: "Preparar informe" });
  await report.getByRole("button", { name: "Perfiles de informe" }).click();
  await report.getByRole("combobox", { name: "Aplicar perfil" }).click();
  const request = page.waitForRequest(
    (req) =>
      req.url().endsWith("/bridge/report_snapshot") &&
      req.postDataJSON().query.corrected === true,
  );
  await page.getByRole("option", { name: "Para gestoría" }).click();
  expect((await request).postDataJSON().ids).toBeNull();
  await expect(
    report.getByRole("checkbox", { name: "Vista corregida" }),
  ).toBeChecked();
  const download = page.waitForEvent("download");
  await report
    .getByRole("button", { name: "Exportar CSV", exact: true })
    .click();
  const csv = await readFile(await (await download).path(), "utf8");
  expect(csv).toContain("Vista corregida");
  expect(csv).toContain('"Fecha";"Concepto";"Debe";"Haber"');
  expect(csv).not.toContain("Procedencia");
});
