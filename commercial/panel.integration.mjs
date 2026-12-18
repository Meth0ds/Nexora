import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { panelOtp } from "./authority/src/otp.mjs";
import { testAuthenticator } from "./authority/test/authenticator.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { temporaryDatabase, testRolePool } from "./authority/test/database.mjs";
import { administration } from "./authority/src/admin.mjs";
import { approvals } from "./authority/src/approval.mjs";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { devices } from "./authority/src/devices.mjs";
import { kmsSigner } from "./authority/src/signer.mjs";
import { adminServer, deviceServer } from "./authority/src/http.mjs";

const cloudflare = process.env.NEXORA_TEST_WORKER === "1";
test(
  (cloudflare ? "Cloudflare Worker" : "Sites") +
    " → panel → loopback admin API → isolated PostgreSQL",
  async (t) => {
    const replicas = [];
    const pool = await temporaryDatabase(t, replicas);
    await pool.query(
      await readFile(
        new URL("./authority/src/privileges.sql", import.meta.url),
        "utf8",
      ),
    );
    const runtime = testRolePool(pool, "nexora_runtime", replicas);
    const key = randomBytes(32).toString("base64url");
    await pool.query(
      "UPDATE operators SET otp_enroll_until=now()+interval '10 minutes',enroll_until=now()+interval '5 minutes' WHERE subject='admin'",
    );
    if (cloudflare)
      await pool.query(
        "UPDATE operators SET subject='cf:lab:admin' WHERE subject='admin'",
      );
    const url = cloudflare ? "https://licencias.uvh.es" : "https://nexora.test";
    const secret = randomBytes(32);
    const issuer = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const machine = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const signer = kmsSigner(
      {
        async send({ input }) {
          return {
            Signature: sign("sha256", input.Message, issuer.privateKey),
          };
        },
      },
      "fixture",
      "test",
      issuer.publicKey,
    );
    const client = deviceServer(
      devices({ pool: runtime, secret, sign: signer, environment: "test" }),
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
      pool: runtime,
      admin: administration(runtime, secret),
      serviceKey: key,
      otp: panelOtp(runtime, randomBytes(32)),
      approvals: approvals(runtime, url),
      signingDirectory: {
        revision: 3,
        exp: Math.floor(Date.now() / 1000) + 10 * 86400,
      },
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
      loader: { ".svg": "text" },
      write: false,
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      stdin: {
        resolveDir: panel,
        loader: "tsx",
        contents: `import {createRoot} from 'react-dom/client';import Console from './app/access';createRoot(document.querySelector('main')).render(<Console name="Operador de pruebas" />)`,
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
    await page.addInitScript(() => {
      // Older browsers can support WebAuthn without the newer JSON helpers.
      Reflect.deleteProperty(
        PublicKeyCredential,
        "parseCreationOptionsFromJSON",
      );
      Reflect.deleteProperty(
        PublicKeyCredential,
        "parseRequestOptionsFromJSON",
      );
      Reflect.deleteProperty(PublicKeyCredential.prototype, "toJSON");
    });
    page.setDefaultTimeout(7000);
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const addKey = () =>
      cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });

    const firstKey = await addKey();
    if (cloudflare) {
      const { connectFixture } = await import("./cloudflare/fixture.mjs");
      await connectFixture(page, url, local, key);
      await page.goto(url);
    } else {
      const forwardBundle = await require("esbuild").build({
        bundle: true,
        write: false,
        platform: "node",
        format: "esm",
        entryPoints: [panel + "/app/api/control/forward.ts"],
      });
      const { forward } = await import(
        "data:text/javascript;base64," +
          Buffer.from(forwardBundle.outputFiles[0].contents).toString("base64")
      );
      const config = { PANEL_KEY: key, AUTHORITY_URL: local };
      const denied = await forward(
        new Request(url + "/api/control", {
          method: "POST",
          body: JSON.stringify({ action: "dashboard", body: {} }),
        }),
        "admin",
        config,
      );
      assert.equal((await denied.json()).error, "otp_required");
      await page.route(url + "/**", async (route) => {
        const req = route.request();
        if (req.url() === url + "/api/control") {
          const headers = await req.allHeaders();
          const res = await forward(
            new Request(req.url(), {
              method: "POST",
              headers,
              body: req.postData(),
            }),
            "admin",
            config,
          );
          const json = await res.json();
          assert.equal(Object.hasOwn(json, "token"), false);
          await route.fulfill({
            status: res.status,
            json,
            headers: Object.fromEntries(res.headers),
          });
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
    }
    const click = (name) =>
      ["Actividad", "Gestión", "Equipos"].includes(name)
        ? page.locator("md-primary-tab").filter({ hasText: name }).click()
        : page.getByRole("button", { name, exact: true }).click();
    const choose = async (label, value) => {
      const select = page
        .locator("md-outlined-select")
        .filter({ has: page.locator('[aria-label="' + label + '"]') });
      const field = (await select.count())
        ? select
        : page.locator('md-outlined-select[aria-label="' + label + '"]');
      await field.click();
      const opts = field.locator("md-select-option");
      const index = await opts.evaluateAll(
        (els, v) => els.findIndex((o) => o.value === v),
        value,
      );
      assert.ok(index >= 0);
      await opts.nth(index).click();
      await field.evaluate((el) => el.updateComplete);
      assert.equal(await field.evaluate((el) => el.value), value);
    };
    const confirm = async () => {
      await page
        .getByRole("textbox", { name: "Motivo" })
        .fill("Prueba del panel");
      const result = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          r.url() === url + "/api/control" &&
          r.request().postDataJSON().action === "change",
      );
      if (
        await page
          .getByRole("button", { name: "Revisar", exact: true })
          .isVisible()
      )
        await click("Revisar");
      await click("Confirmar");
      assert.equal((await result).status(), 200);
    };
    await page.setViewportSize({ width: 320, height: 640 });
    await page
      .getByRole("heading", { name: "Configura tu autenticador" })
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      320,
    );
    await click("Mostrar código QR");
    const image = await page
      .getByAltText("QR para vincular el autenticador")
      .getAttribute("src");
    const auth = testAuthenticator(image);
    await page.getByLabel("Código de seis cifras").fill(auth.generate());
    await click("Verificar acceso");
    await page.getByRole("button", { name: "Mis llaves" }).waitFor();
    await page.setViewportSize({ width: 1366, height: 850 });
    const session = (await page.context().cookies()).find(
      (c) => c.name === "__Host-nexora-panel",
    );
    assert.ok(
      session?.secure && session.httpOnly && session.sameSite === "Strict",
    );
    await click("Accesos");
    await page.getByText("Inicio de sesión", { exact: true }).waitFor();
    await page.getByLabel("Solo incidencias").check();
    await page
      .getByText("Inicio de sesión", { exact: true })
      .waitFor({ state: "hidden" });
    await click("Cerrar registro");
    await page.getByText("Completa el alta para gestionar licencias").waitFor();
    assert.ok(
      await page.getByRole("button", { name: "Emitir licencia" }).isDisabled(),
    );
    await click("Configurar llave");
    await click("Registrar llave");
    await page.getByText("Llave registrada", { exact: true }).waitFor();
    assert.ok(
      await page.getByRole("button", { name: "Emitir licencia" }).isEnabled(),
    );
    await page
      .getByText("Completa el alta para gestionar licencias")
      .waitFor({ state: "hidden" });
    assert.equal(
      await page.getByRole("button", { name: "Retirar llave" }).count(),
      0,
    );
    await click("Autorizar llave adicional");
    await page.getByRole("button", { name: "Registrar otra llave" }).waitFor();
    await cdp.send("WebAuthn.removeVirtualAuthenticator", firstKey);
    await addKey();
    await click("Registrar otra llave");
    await page.getByText("Llave registrada", { exact: true }).waitFor();
    const remove = page.getByRole("button", { name: "Retirar llave" });
    assert.equal(await remove.count(), 2);
    await page.setViewportSize({ width: 320, height: 640 });
    const fits = async () =>
      assert.ok(
        await page
          .getByRole("dialog")
          .evaluate(
            (d) =>
              d.scrollWidth <= d.clientWidth &&
              d.getBoundingClientRect().right <= innerWidth,
          ),
      );
    await fits();
    await remove.first().click();
    await fits();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await click("Mis llaves");
    await remove.first().click();
    await click("Confirmar retirada");
    await page.getByText("Llave retirada", { exact: true }).waitFor();
    assert.equal(await remove.count(), 0);
    await click("Cerrar llaves");
    await click("Accesos");
    await page.getByText("Llave adicional registrada").waitFor();
    await page.getByText("Llave retirada").waitFor();
    await click("Cerrar registro");
    await page.setViewportSize({ width: 1366, height: 850 });
    await click("Operadores");
    await click("Añadir operador");
    await page.getByLabel("Referencia de operador").fill("operador-demo");
    await choose("Rol asignado", "manager");
    await confirm();
    await click("Autorizar alta OTP");
    await confirm();
    await page.getByText(/Alta OTP disponible hasta/).waitFor();
    await click("Cambiar rol");
    await choose("Rol asignado", "support");
    await confirm();
    await page.getByText("Soporte", { exact: true }).waitFor();
    await page.setViewportSize({ width: 320, height: 640 });
    await fits();
    await click("Deshabilitar acceso");
    await fits();
    await confirm();
    await page.getByText("Deshabilitado", { exact: true }).waitFor();
    await click("Cerrar operadores");
    await click("Accesos");
    await page.getByText("Gestor → Soporte").waitFor();
    await page.getByText("Acceso deshabilitado").waitFor();
    await click("Cerrar registro");
    await page.setViewportSize({ width: 1366, height: 850 });
    await click("Emitir licencia");
    await page.getByLabel("Cliente", { exact: true }).fill("Taller Norte");
    await page.getByLabel("Plazas", { exact: true }).fill("3");
    const end = page.getByLabel("Fin de vigencia en hora local");
    assert.equal(await end.evaluate((el) => el.validity.valueMissing), true);
    await page.getByLabel("Sin fecha de caducidad").check();
    assert.equal(await end.isDisabled(), true);
    await confirm();
    await page.getByRole("heading", { name: "Taller Norte" }).waitFor();
    await click("Mis cambios");
    await page
      .getByText(/Operación · /)
      .first()
      .waitFor();
    await click("Cerrar cambios");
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
    const { token } = await proof("renew", {
      binding: binding.binding,
      version: "1.7.1",
    });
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

    await click("Supervisión");
    await page.getByText(/1 firma de renovación/).waitFor();
    await page.getByText(/Sin confirmación de copia externa/).waitFor();
    await page.getByText("Revisión 3", { exact: true }).waitFor();
    await page
      .getByText(/directorio de firma vence en los próximos 14 días/)
      .waitFor();
    await choose("Plataforma", "windows");
    await page.getByText(/Sin actividad registrada/).waitFor();
    await choose("Plataforma", "macos");
    await page.getByText(/1 firma de renovación/).waitFor();
    await click("Cerrar supervisión");
    await click("Actualizar");
    await page
      .getByText(/Permiso hasta /)
      .first()
      .waitFor();
    await click("Retirar");
    await page.getByText(/Plaza reservada hasta/).waitFor();
    await click("Cerrar");
    await click("Cambiar plazas");
    await page.getByLabel("Plazas", { exact: true }).fill("5");
    await page
      .locator("md-dialog[open]")
      .getByText(/4 libres por cupo/)
      .waitFor();
    await confirm();
    await page.getByText("5 plazas", { exact: false }).last().waitFor();
    await click("Gestión");
    await click("Cambiar política");
    await choose("Tiempo sin conexión", "24");
    await page.getByLabel(/Aprobar automáticamente/).check();
    await page.getByText(/Se anularán/).waitFor();
    await confirm();
    await click("Actividad");
    await page.getByText(/72 h · manual → 24 h · automática/).waitFor();
    await click("Gestión");
    await click("Suspender");
    await confirm();
    await page.getByRole("button", { name: "Reanudar" }).waitFor();
    assert.equal(
      (await proof("renew", { binding: binding.binding })).error,
      "unavailable",
    );
    await click("Reanudar");
    // Discard the response only after the authority has committed the signed command.
    await page.evaluate(() => {
      const send = window.fetch;
      window.fetch = async (url, init) => {
        const response = await send(url, init);
        if (
          init?.body &&
          JSON.parse(init.body).action === "change" &&
          response.ok
        ) {
          window.fetch = send;
          throw new TypeError("Simulated connection loss");
        }
        return response;
      };
    });
    await confirm();
    await page.getByText(/Resultado sin confirmar/).waitFor();
    await click("Consultar estado");
    await page.getByText(/Cambio confirmado/).waitFor();
    assert.equal(
      (await pool.query("SELECT id FROM events WHERE action='resume'"))
        .rowCount,
      1,
    );
    await page.getByRole("button", { name: "Suspender" }).waitFor();
    await pool.query(`INSERT INTO bindings(license_id,thumbprint,alias,platform,state,held_until)
    SELECT id,'other','Caja secundaria','macos','active',now()+interval '1 hour' FROM licenses`);
    await click("Actualizar");
    await page
      .getByText(/2 en uso · 0 en reserva · 3 libres por cupo/)
      .waitFor();
    await click("Cambiar plazas");
    await page.getByLabel("Plazas", { exact: true }).fill("1");
    await page.getByText(/Falta seleccionar 1 equipo/).waitFor();
    await page.getByLabel(/Caja secundaria/).check();
    await page
      .locator("md-dialog[open]")
      .getByText(/Reducción prevista para el/)
      .waitFor();
    await confirm();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page
      .locator(".sheet")
      .getByText(/1 en uso · 1 en reserva · 0 libres por cupo/)
      .waitFor();
    await page.getByText(/Reducción prevista para el/).waitFor();
    const { status: receipt } = await proof("status", {
      binding: binding.binding,
    });
    const [sh, sp, ss] = receipt.split(".");
    assert.ok(
      verify(
        "sha256",
        Buffer.from(sh + "." + sp),
        { key: issuer.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(ss, "base64url"),
      ),
    );
    const signed = JSON.parse(Buffer.from(sp, "base64url"));
    assert.equal(signed.targetSeats, 1);
    assert.equal(signed.used, 2);
    const {
      rows: [hold],
    } = await pool.query(
      "SELECT held_until FROM bindings WHERE state='retiring'",
    );
    assert.equal(
      signed.reductionAt,
      Math.ceil(hold.held_until.getTime() / 1000),
    );
    const {
      rows: [audit],
    } = await pool.query(
      "SELECT details FROM events WHERE action='resize' ORDER BY id DESC LIMIT 1",
    );
    assert.equal(audit.details.effectiveAt, hold.held_until.toISOString());
    await click("Revocar");
    await page
      .getByText(/Último permiso sin conexión registrado hasta/)
      .waitFor();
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
    await choose("Filtrar licencias", "active");
    await page.getByText("No hay licencias para mostrar.").waitFor();
    await choose("Filtrar licencias", "revoked");
    await page.getByRole("heading", { name: "Taller Norte" }).waitFor();
    await click("Actividad");
    await page.getByText("3 → 5 plazas").waitFor();
    await choose("Actividad por equipo", binding.binding);
    await page.getByText("3 → 5 plazas").waitFor({ state: "hidden" });
    await page.getByText(/Solo acciones directas/).waitFor();
    await page.setViewportSize({ width: 375, height: 812 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      375,
    );
    await page
      .locator("md-list-item")
      .filter({ hasText: /Taller Norte.*plazas/ })
      .click();
    await page.waitForFunction(
      () => document.activeElement?.textContent === "Taller Norte",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      "Taller Norte",
    );
    await page.getByRole("link", { name: "Volver al listado" }).click();
    assert.equal(new URL(page.url()).hash, "#license-list-title");
    await click("Cerrar sesión");
    await page.getByLabel("Código de seis cifras").waitFor();
    await page.waitForFunction(
      () => !document.querySelector("md-filled-button[disabled]"),
    );
    assert.equal(
      (await pool.query("SELECT count(*)::int AS n FROM panel_sessions"))
        .rows[0].n,
      0,
    );
    const {
      rows: [result],
    } = await pool.query("SELECT seats,state FROM licenses");
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(result, { seats: 5, state: "revoked" });
  },
);
