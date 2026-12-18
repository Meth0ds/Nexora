import { chromium, webkit } from "@playwright/test";
import { strict as assert } from "node:assert";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1040, height: 700 },
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.setDefaultTimeout(4000);
    await page.addInitScript(() => {
      const entry = {
        path: "/Copias/Caja mayo.sqlite",
        label: "Tienda central",
        origin: "Reciente",
        modified: 1780344000,
        bytes: 2234121,
      };
      const extra = {
        ...entry,
        path: "/Copias/Caja abril.nexora",
        label: "Caja auxiliar",
        origin: "Recuperación",
      };
      window.__TAURI_INTERNALS__ = {
        invoke: async (cmd, args) => {
          switch (cmd) {
            case "inventory":
              return {
                entries: window.empty ? [] : [entry, extra],
                skipped: 0,
              };
            case "browse":
              return window.skip
                ? null
                : {
                    ...entry,
                    path: "/Copias/Mal <b>nombre</b>.sqlite",
                    label: "<b>Prueba</b>",
                  };
            case "review":
              if (args.path.includes("Mal")) throw "Copia dañada";
              return {
                hash: "123",
                encrypted: args.path.endsWith("nexora"),
                movements: 2412,
                last: "2026-05-30",
                schema: 14,
              };
            case "save":
              return window.skip
                ? null
                : "/Destino/Rescate-Nexora-profile/copia.sqlite";
            case "reveal":
              window.revealed = true;
              return;
            default:
              throw Error(cmd);
          }
        },
      };
    });
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== "http://localhost") return route.abort();
      return route.fulfill({
        path: new URL(
          "./dist/browser" +
            (url.pathname === "/" ? "/index.html" : url.pathname),
          import.meta.url,
        ).pathname,
      });
    });
    await page.goto("http://localhost/");
    const click = (id) => page.locator("#" + id).click();
    const expectText = async (text) =>
      page.getByText(text, { exact: false }).first().waitFor();
    await click("review");
    await expectText("Integridad comprobada");
    if (process.env.RESCUE_SCREENSHOT)
      await page.screenshot({ path: process.env.RESCUE_SCREENSHOT });
    await page.evaluate(() => (window.skip = true));
    await click("save");
    assert(await page.locator("#save").isVisible());
    await click("pick");
    assert(await page.locator("#save").isVisible());
    await page.evaluate(() => (window.skip = false));
    await click("save");
    await expectText("Copia guardada");
    await click("show");
    assert(await page.evaluate(() => window.revealed));
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForSelector('html[data-theme="dark"]');
    await page.setViewportSize({ width: 680, height: 530 });
    await page.fill("#search", "auxiliar");
    assert.equal(await page.locator("#list button").count(), 1);
    await page.locator("#list button").click();
    await click("review");
    await expectText("Copia cifrada");
    if (process.env.RESCUE_SCREENSHOT)
      await page.screenshot({
        path: process.env.RESCUE_SCREENSHOT + ".dark.png",
      });
    assert(!(await page.getByText("Integridad comprobada").count()));
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    await click("pick");
    await click("review");
    await expectText("Copia dañada");
    assert(await page.locator("#save").isHidden());
    assert.equal(await page.locator("#detail b").count(), 0);
    await page.evaluate(() => (window.empty = true));
    await click("refresh");
    await expectText("Recupera una copia");
    assert(await page.locator("#review").isHidden());
    assert.deepEqual(errors, []);
    console.log(engine.name(), "OK");
  } finally {
    await browser.close();
  }
}
