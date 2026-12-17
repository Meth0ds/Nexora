import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { generateKeyPair, SignJWT } from "jose";
import { createWorker } from "../worker.mjs";
const origin = "https://licencias.uvh.es";
const issuer = "https://sample.cloudflareaccess.com";
const { privateKey, publicKey } = await generateKeyPair("RS256");
const env = {
  ACCESS_TEAM: "sample",
  ACCESS_AUD: "panel",
  PANEL_KEY: randomBytes(32).toString("base64url"),
  CONTROL_CLIENT_ID: "fixture-access",
  CONTROL_CLIENT_SECRET: randomBytes(32).toString("hex"),
  ASSETS: { fetch: async (r) => new Response("static") },
};
const token = (extra = {}) =>
  new SignJWT({
    email: "sample@example.org",
    type: "app",
    sub: "user-1",
    iss: issuer,
    aud: ["panel"],
    exp: Math.floor(Date.now() / 1000) + 300,
    ...extra,
  })
    .setIssuedAt()
    .setProtectedHeader({ alg: "RS256" })
    .sign(privateKey);
const assertion = await token();
function req(path, jwt = assertion, post = false, site = origin) {
  const body = post
    ? JSON.stringify({
        action: "verify",
        body: { code: "123456" },
        subject: "ignored",
      })
    : undefined;
  return new Request(origin + path, {
    method: post ? "POST" : "GET",
    headers: {
      "Cf-Access-Jwt-Assertion": jwt,
      Origin: site,
      "content-type": "application/json",
      "Content-Length": String(body?.length ?? 0),
      "oai-authenticated-user-id": "ignored",
      Cookie: "other=demo",
    },
    body,
  });
}
const worker = createWorker(() => publicKey);
test("panel y recursos exigen identidad de usuario de la aplicación correcta", async () => {
  for (const path of [
    "/",
    "/identity",
    "/panel.css",
    "/panel.js",
    "/api/control",
  ]) {
    const missing = await worker.fetch(
      req(path, "", path === "/api/control"),
      env,
    );
    assert.equal(missing.status, 403);
    assert.equal(missing.headers.get("cache-control"), "private, no-store");
  }
  for (const values of [
    { exp: 1 },
    { iss: "https://other.cloudflareaccess.com" },
    { aud: "other" },
    { type: "org" },
    { common_name: "service" },
    { email: "" },
  ]) {
    assert.equal(
      (await worker.fetch(req("/identity", await token(values)), env)).status,
      403,
    );
  }
  assert.equal((await worker.fetch(req("/"), {})).status, 503);
  assert.equal((await worker.fetch(req("/"), env)).status, 200);
  const identity = await worker.fetch(req("/identity"), env);
  assert.deepEqual(await identity.json(), {
    email: "sample@example.org",
    subject: "cf:sample:user-1",
  });
  assert.equal(
    (
      await worker.fetch(
        req("/api/control", assertion, true, "https://other.example"),
        env,
      )
    ).status,
    403,
  );
});
test("el Worker separa identidad, sesión del navegador y autorización del túnel", async () => {
  const raw = randomBytes(32).toString("base64url");
  let calls = 0;
  const app = createWorker(
    () => publicKey,
    async (url, init) => {
      calls++;
      assert.equal(url.href, "https://control-licencias.uvh.es/v1/verify");
      assert.equal(init.redirect, "manual");
      assert.equal(
        init.headers.get("cf-access-client-secret"),
        env.CONTROL_CLIENT_SECRET,
      );
      assert.equal(
        init.headers.get("cf-access-client-id"),
        env.CONTROL_CLIENT_ID,
      );
      assert.equal(init.headers.get("cookie"), null);
      assert.equal(init.headers.get("cf-access-jwt-assertion"), null);
      assert.equal(
        init.headers.get("x-panel-signature"),
        createHmac("sha256", env.PANEL_KEY)
          .update("/v1/verify\n" + init.body)
          .digest("hex"),
      );
      assert.equal(JSON.parse(init.body).subject, "cf:sample:user-1");
      return Response.json({ token: raw });
    },
  );
  const request = req("/api/control", assertion, true);
  request.headers.delete("content-length");
  const result = await app.fetch(request, env);
  assert.equal(calls, 1);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { authenticated: true });
  assert.match(
    result.headers.get("set-cookie"),
    /Secure; HttpOnly; SameSite=Strict/,
  );
  assert.equal(result.headers.has("CF-Access-Client-Secret"), false);
  assert.equal(
    (
      await app.fetch(req("/api/control", assertion, true), {
        ...env,
        CONTROL_CLIENT_SECRET: "",
      })
    ).status,
    503,
  );
  assert.equal(calls, 1);
});

test("el Worker rechaza cuerpos grandes y no sigue redirecciones del origen", async () => {
  let calls = 0;
  const app = createWorker(() => publicKey, async () => {
    calls++;
    return new Response(null, {
      status: 302, headers: { Location: "https://example.test/" },
    });
  });
  const headers = req("/api/control", assertion, true).headers;
  headers.delete("content-length");
  const oversized = new Request(origin + "/api/control", {
    method: "POST", headers, body: "A".repeat(64001),
  });
  assert.equal((await app.fetch(oversized, env)).status, 400);
  for (const body of ["{", "null", '{"action":"state","body":[]}']) {
    const malformed = new Request(origin + "/api/control", {
      method: "POST", headers, body,
    });
    assert.equal((await app.fetch(malformed, env)).status, 400);
  }
  assert.equal(calls, 0);
  const redirected = await app.fetch(req("/api/control", assertion, true), env);
  assert.equal(redirected.status, 503);
  assert.equal(redirected.headers.get("location"), null);
  assert.equal(calls, 1);
});
