import assert from "node:assert/strict";
import { chromium, webkit, firefox } from "playwright";
import { readFileSync } from "node:fs";
const list = [
  "Estudio Norte",
  "Casa Alameda",
  "Librería Olmo",
  "Taller del Mar",
  "Marea Estudio",
].map((customer, i) => ({
  customer,
  id: "fa008fc" + i + "-4221-4202-99bb-852f16d1f022",
  state: i === 2 ? "suspended" : i === 4 ? "revoked" : "active",
  manual: true,
  revision: 1,
  offline_hours: 72,
  used: i === 0 ? 3 : 1,
  pending: i ? 0 : 1,
  seats: i === 0 ? 4 : 3,
  matches: 5,
  expires_at: "2027-06-01T10:00:00Z",
}));
const devices = [
  "Mac de Irene",
  "Caja central",
  "Portátil de ventas",
  "Equipo anterior",
].map((alias, i) => ({
  id: "07dfa00" + i,
  alias,
  platform: i ? "windows" : "macos",
  state: i === 0 ? "pending" : i === 3 ? "retiring" : "active",
  reserved: i === 3,
  held_until: i === 3 ? "2027-01-02T18:00:00Z" : null,
  last_seen: "2026-12-17T10:00:00Z",
}));
for (const browser of [chromium, webkit, firefox]) {
  const b = await browser.launch();
  const errors = [];
  try {
    const p = await b.newPage();
    p.setDefaultTimeout(4500);
    p.on("pageerror", (e) => errors.push(e.message));
    await p.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/identity")
        return route.fulfill({
          json: { email: "gestor@example.org", subject: "test" },
        });
      if (path === "/api/control") {
        const { action } = route.request().postDataJSON();
        return route.fulfill({
          json:
            action === "state"
              ? { authenticated: true }
              : {
                  role: "owner",
                  environment: "test",
                  stats: { total: 5, active: 3, pending: 1, expiring: 0 },
                  licenses: list,
                  detail: {
                    license: list[0],
                    devices,
                    events: [],
                    more: false,
                  },
                  health: { waiting: 0 },
                  key_setup: { ready: true },
                },
        });
      }
      if (
        !["/", "/panel.css", "/panel.js"].includes(path) &&
        !/^\/chunks\/[A-Z0-9]{8}\.js$/.test(path)
      )
        return route.abort();
      return route.fulfill({
        body: readFileSync(
          new URL(
            "./cloudflare/public" + (path === "/" ? "/index.html" : path),
            import.meta.url,
          ),
        ),
        contentType: path.endsWith("js")
          ? "application/javascript"
          : path.endsWith("css")
            ? "text/css"
            : "text/html",
      });
    });
    await p.goto("https://panel.test/");
    await p.locator("md-list-item").first().waitFor();
    for (const width of [1440, 1024, 900, 768, 390, 320]) {
      await p.setViewportSize({ width, height: 970 });
      if (width < 900) {
        await p.locator("md-list-item").first().click();
        await p.locator(".back-to-list").waitFor();
        await p
          .locator(".license-console > md-linear-progress:visible")
          .waitFor({ state: "hidden" });
        await p.getByRole("button", { name: "Aprobar", exact: true }).waitFor();
        await p.waitForFunction(() =>
          Array.from(document.querySelectorAll("md-linear-progress")).every(
            (el) => !el.getClientRects().length,
          ),
        );
      }
      assert.equal(
        await p.evaluate(() => document.documentElement.scrollWidth),
        width,
        browser.name() + " at " + width,
      );
      if (process.env.PANEL_SHOTS && browser === chromium)
        await p.screenshot({
          path: process.env.PANEL_SHOTS + "/" + width + ".png",
        });
      if (width < 900) await p.locator(".back-to-list").click();
    }
    await p.setViewportSize({ width: 1366, height: 935 });
    await p.locator(".appearance md-icon-button").click();
    await p.locator(".appearance md-icon-button").click();
    await p.locator(".metrics md-filter-chip").nth(2).click();
    await p.waitForFunction(
      () =>
        document.documentElement.dataset.theme === "dark" &&
        document.querySelector(".list-filters md-outlined-select").value ===
          "pending",
    );
    assert.deepEqual(errors, []);
    console.log(browser.name(), "6 widths, dark theme and filtering passed");
    if (process.env.PANEL_SHOTS && browser === chromium)
      await p.screenshot({ path: process.env.PANEL_SHOTS + "/dark.png" });
  } finally {
    await b.close();
  }
}
