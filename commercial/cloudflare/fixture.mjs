import { generateKeyPair, SignJWT } from "jose";
import { createWorker } from "./worker.mjs";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

// No external request. The browser only sees the Worker and local test authority.
export async function connectFixture(page, origin, local, key) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwt = await new SignJWT({
    type: "app",
    sub: "admin",
    email: "owner@example.org",
  })
    .setProtectedHeader({ alg: "RS256" })
    .setAudience("fixture")
    .setIssuer("https://lab.cloudflareaccess.com")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  const env = {
    ACCESS_TEAM: "lab",
    ACCESS_AUD: "fixture",
    PANEL_KEY: key,
    CONTROL_CLIENT_ID: "test",
    CONTROL_CLIENT_SECRET: "test-only",
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const type = /^\/chunks\/[A-Z0-9]{8}\.js$/.test(path)
          ? "application/javascript"
          : {
              "/": "text/html; charset=utf-8",
              "/panel.js": "application/javascript",
              "/panel.css": "text/css",
            }[path];
        assert.ok(type);
        return new Response(
          await readFile(
            new URL(
              "public" + (path === "/" ? "/index.html" : path),
              import.meta.url,
            ),
          ),
          { headers: { "content-type": type } },
        );
      },
    },
  };
  const app = createWorker(
    () => publicKey,
    (target, init) => {
      assert.equal(target.origin, "https://control-licencias.uvh.es");
      assert.equal(init.headers.get("cf-access-client-id"), "test");
      return fetch(new URL(target.pathname, local), init);
    },
  );
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (new URL(req.url()).origin !== origin) return route.abort();
    const headers = await req.allHeaders();
    headers["cf-access-jwt-assertion"] = jwt;
    const body = req.postDataBuffer();
    if (body) headers["content-length"] = String(body.byteLength);
    const response = await app.fetch(
      new Request(req.url(), { method: req.method(), headers, body }),
      env,
    );
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
}
