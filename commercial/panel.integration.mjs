import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { temporaryDatabase } from "./authority/test/database.mjs";
import { administration } from "./authority/src/admin.mjs";
import { approvals } from "./authority/src/approval.mjs";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { devices } from "./authority/src/devices.mjs";
import { kmsSigner } from "./authority/src/signer.mjs";
import { adminServer, deviceServer } from "./authority/src/http.mjs";

test("panel → loopback admin API → isolated PostgreSQL", async (t) => {
  const pool = await temporaryDatabase(t);
  const key = randomBytes(32);
  await pool.query(
    "UPDATE operators SET enroll_until=now()+interval '5 minutes' WHERE subject='admin'",
  );
  const url = "https://nexora.test";
  const secret = randomBytes(32);
  const issuer = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const machine = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const signer = kmsSigner(
    {
      async send({ input }) {
        return { Signature: sign("sha256", input.Message, issuer.privateKey) };
      },
    },
    "fixture",
    "test",
    issuer.publicKey,
  );
  const client = deviceServer(
    devices({ pool, secret, sign: signer, environment: "test" }),
  );
  await new Promise((resolve) => client.listen(0, "127.0.0.1", resolve));
  t.after(() => client.close());
  async function send(path, body) {
    const res = await fetch(
      "http://127.0.0.1:" + client.address().port + "/v1/" + path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return res.json();
  }
  async function proof(intent, fields) {
    const request = {
      intent,
      op: randomUUID(),
      key: machine.publicKey.export({ format: "jwk" }),
      ...fields,
    };
    const { challenge, message } = await send("challenge", request);
    const signature = sign("sha256", Buffer.from(message), {
      key: machine.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    return send("prove", { request, challenge, signature });
  }
  const server = adminServer({
    pool,
    admin: administration(pool, secret),
    serviceKey: key,
    approvals: approvals(pool, url),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const local = "http://127.0.0.1:" + server.address().port;
  const require = createRequire(
    new URL("./panel/package.json", import.meta.url),
  );
  const panel = fileURLToPath(new URL("./panel/", import.meta.url));
  const { outputFiles } = await require("esbuild").build({
    bundle: true,
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    stdin: {
      resolveDir: panel,
      loader: "tsx",
      contents: `import {createRoot} from 'react-dom/client';import Console from './app/console';createRoot(document.querySelector('main')).render(<Console name="Operador de pruebas" />)`,
    },
  });
  const css = await readFile(
    new URL("./panel/app/globals.css", import.meta.url),
    "utf8",
  );
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1366, height: 850 },
  });
  page.setDefaultTimeout(5000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.route(url + "/**", async (route) => {
    const req = route.request();
    if (req.url() === url + "/api/control") {
      const { action, body } = req.postDataJSON();
      const path = "/v1/" + action;
      const data = JSON.stringify({
        subject: "admin",
        at: Date.now(),
        nonce: randomUUID(),
        body,
      });
      const mac = createHmac("sha256", key)
        .update(path + "\n" + data)
        .digest("hex");
      const res = await fetch(local + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-panel-signature": mac,
        },
        body: data,
      });
      await route.fulfill({ status: res.status, json: await res.json() });
    } else
      await route.fulfill({
        contentType: "text/html",
        body:
          '<!doctype html><meta charset="utf-8"><style>' +
          css +
          "</style><main></main>",
      });
  });
  await page.goto(url);
  await page.addScriptTag({ content: outputFiles[0].text });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const confirm = async () => {
    await page.getByLabel("Motivo").fill("Prueba del panel");
    await click("Confirmar");
  };
  const registered = page.waitForEvent("dialog");
  await click("Registrar llave");
  const notification = await registered;
  assert.equal(notification.message(), "Llave registrada");
  await notification.dismiss();
  await click("Emitir licencia");
  await page.getByLabel("Cliente", { exact: true }).fill("Taller Norte");
  await page.getByLabel("Plazas", { exact: true }).fill("3");
  await confirm();
  await page.getByRole("heading", { name: "Taller Norte" }).waitFor();
  await click("Generar invitación");
  await confirm();
  await page.locator("code").waitFor();
  assert.equal((await page.locator("code").innerText()).length, 27);
  const code = await page.locator("code").innerText();
  await click("Cerrar");
  const binding = await proof("register", {
    code,
    alias: "Caja principal",
    platform: "macos",
  });
  assert.equal(binding.state, "pending");
  assert.equal(
    (await proof("renew", { binding: binding.binding })).error,
    "unavailable",
  );
  await click("Actualizar");
  await click("Aprobar");
  await confirm();
  await page.getByRole("button", { name: "Retirar", exact: true }).waitFor();
  const { token } = await proof("renew", { binding: binding.binding });
  const [header, payload, sig] = token.split(".");
  assert.ok(
    verify(
      "sha256",
      Buffer.from(header + "." + payload),
      { key: issuer.publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(sig, "base64url"),
    ),
  );
  assert.equal(
    JSON.parse(Buffer.from(payload, "base64url")).device,
    binding.binding,
  );

  await click("Cambiar plazas");
  await page.getByLabel("Plazas", { exact: true }).fill("5");
  await confirm();
  await page.getByText("5 plazas", { exact: false }).last().waitFor();
  await click("Gestión");
  await click("Suspender");
  await confirm();
  await page.getByRole("button", { name: "Reanudar" }).waitFor();
  assert.equal(
    (await proof("renew", { binding: binding.binding })).error,
    "unavailable",
  );
  await click("Reanudar");
  await confirm();
  await page.getByRole("button", { name: "Suspender" }).waitFor();
  await click("Revocar");
  const {
    rows: [l],
  } = await pool.query("SELECT id FROM licenses");
  await page.getByLabel(/Acción definitiva/).fill(l.id.slice(0, 8));
  await confirm();
  await page.getByText("Consulta de solo lectura.").waitFor();
  assert.equal(
    (await proof("renew", { binding: binding.binding })).error,
    "unavailable",
  );
  await page.getByLabel("Filtrar licencias").selectOption("active");
  await page.getByText("No hay licencias para mostrar.").waitFor();
  await page.getByLabel("Filtrar licencias").selectOption("revoked");
  await page.getByRole("heading", { name: "Taller Norte" }).waitFor();
  await click("Actividad");
  await page.getByText("3 → 5 plazas").waitFor();
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    375,
  );
  const {
    rows: [result],
  } = await pool.query("SELECT seats,state FROM licenses");
  assert.deepEqual(result, { seats: 5, state: "revoked" });
});
