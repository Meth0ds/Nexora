import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { SignJWT } from "jose";
import { point } from "../src/directory.mjs";
import { temporaryDatabase } from "./database.mjs";

test("the authority entry point refuses an incorrect signer or a quarantined database", { timeout: 15000 }, async (t) => {
  const db = await temporaryDatabase(t);
  await db.query(
    await readFile(new URL("../src/privileges.sql", import.meta.url), "utf8"),
  );
  const keyPair = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const root = keyPair();
  const issuer = keyPair();
  let kmsKey = issuer.privateKey;
  const mockKms = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const signature = sign("sha256", Buffer.from(body.Message, "base64"), kmsKey);
    res.setHeader("content-type", "application/x-amz-json-1.1");
    res.end(JSON.stringify({ Signature: signature.toString("base64") }));
  });
  await once(mockKms.listen(0, "127.0.0.1"), "listening");
  t.after(() => mockKms.close());
  const sockets = [createServer(), createServer()];
  await Promise.all(sockets.map((server) => once(server.listen(0, "127.0.0.1"), "listening")));
  const [panelPort, devicePort] = sockets.map((server) => server.address().port);
  await Promise.all(sockets.map((server) => new Promise((resolve) => server.close(resolve))));
  const token = await new SignJWT({
    aud: "nexora.cashbook.staging",
    revision: 1,
    nbf: Math.floor(Date.now() / 1000) - 5,
    exp: Math.floor(Date.now() / 1000) + 3600,
    keys: { issuer: point(issuer.publicKey) },
  }).setProtectedHeader({ alg: "ES256", typ: "nexora-keys+jwt", kid: "root" })
    .sign(root.privateKey);
  const { port, password } = db.options;
  const database = new URL("postgres://postgres@127.0.0.1:" + port + "/postgres");
  database.password = password;
  database.searchParams.set("options", "-c role=nexora_runtime");
  const key = () => randomBytes(32).toString("base64url");
  function launch() {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("../src/server.mjs", import.meta.url))],
      {
        env: {
          LICENSE_ENV: "staging",
          AUTHORITY_PANEL_PORT: String(panelPort),
          AUTHORITY_DEVICE_PORT: String(devicePort),
          LICENSE_ROOT_KID: "root",
          LICENSE_ROOT_JWK: JSON.stringify(root.publicKey.export({ format: "jwk" })),
          LICENSE_KID: "issuer",
          LICENSE_PUBLIC_JWK: JSON.stringify(issuer.publicKey.export({ format: "jwk" })),
          LICENSE_DIRECTORY: token,
          KMS_KEY_ID: "staging-synthetic",
          AWS_ACCESS_KEY_ID: "local-test",
          AWS_SECRET_ACCESS_KEY: "local-test",
          AWS_REGION: "us-east-1",
          AWS_ENDPOINT_URL_KMS: "http://127.0.0.1:" + mockKms.address().port,
          DATABASE_URL: database.toString(),
          INVITATION_KEY: key(),
          PANEL_KEY: key(),
          PANEL_OTP_KEY: key(),
          PANEL_ORIGIN: "https://licencias.uvh.es",
          AUDIT_BUCKET: "unused-empty-test-queue",
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let errors = "";
    child.stderr.on("data", (chunk) => { errors += chunk; });
    const exited = once(child, "close");
    t.after(async () => {
      child.kill("SIGKILL");
      await exited;
    });
    return { child, exited, errors: () => errors };
  }
  const post = (port, path) => fetch("http://127.0.0.1:" + port + "/v1/" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(1000),
  });

  const ready = launch();
  let response;
  for (let attempt = 0; attempt < 30 && !response && ready.child.exitCode === null; attempt++) {
    response = await post(panelPort, "state").catch(() => undefined);
    if (!response) await delay(50);
  }
  assert.equal(response?.status, 403, ready.errors());
  await response.text();
  const client = await post(devicePort, "challenge");
  assert.equal(client.status, 400);
  await client.text();
  ready.child.kill("SIGTERM");
  assert.equal((await ready.exited)[0], 0, ready.errors());

  kmsKey = keyPair().privateKey;
  const invalid = launch();
  assert.equal((await invalid.exited)[0], 1);
  assert.match(invalid.errors(), /kms_key_mismatch/);
  await assert.rejects(post(panelPort, "state"));
  await assert.rejects(post(devicePort, "challenge"));

  await db.query("DELETE FROM recovery_gate");
  const quarantined = launch();
  assert.equal((await quarantined.exited)[0], 1);
  assert.match(quarantined.errors(), /recovery_required/);
});
