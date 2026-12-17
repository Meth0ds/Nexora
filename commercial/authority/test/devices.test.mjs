import { test } from "node:test";
import assert from "node:assert/strict";
import {
  randomUUID,
  randomBytes,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { jwtVerify } from "jose";
import { temporaryDatabase } from "./database.mjs";
import { administration } from "../src/admin.mjs";
import { devices } from "../src/devices.mjs";
import { kmsSigner } from "../src/signer.mjs";
test("device registration and signed grants", async (t) => {
  const pool = await temporaryDatabase(t);
  const secret = randomBytes(32);
  const admin = administration(pool, secret);
  const cmd = (kind, props) =>
    admin("admin", { op: randomUUID(), reason: "prueba", kind, ...props });
  const root = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  let beforeSign = async () => {};
  const signer = kmsSigner(
    {
      async send({ input }) {
        await beforeSign();
        return { Signature: sign("sha256", input.Message, root.privateKey) };
      },
    },
    "test",
    "test-1",
    root.publicKey,
  );
  const api = devices({ pool, secret, sign: signer, environment: "test" });
  function device() {
    const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const key = keys.publicKey.export({ format: "jwk" });
    return async (input) => {
      const request = { op: randomUUID(), key, ...input };
      const { challenge, message } = await api.challenge(request);
      return {
        request,
        challenge,
        signature: sign("sha256", Buffer.from(message), {
          key: keys.privateKey,
          dsaEncoding: "ieee-p1363",
        }).toString("base64url"),
      };
    };
  }
  const first = device(),
    second = device();
  const license = await cmd("issue", {
    customer: "Demo",
    hours: 72,
    seats: 1,
    end: null,
    manual: false,
  });
  const version = async () =>
    (
      await pool.query("SELECT id,revision FROM licenses WHERE id=$1", [
        license.id,
      ])
    ).rows[0];
  const invite = async () => (await cmd("invite", await version())).invitation;
  const register = async (dev) =>
    dev({
      intent: "register",
      code: await invite(),
      alias: "Caja",
      platform: "windows",
    });
  const original = await register(first);
  const { binding } = await api.prove(original);
  await assert.rejects(api.prove(original), /unavailable/);
  await assert.rejects(
    api.prove(await second({ intent: "renew", binding })),
    /unavailable/,
  );
  const statusRequest = await first({ intent: "status", binding });
  const { status } = await api.prove(statusRequest);
  const checked = await jwtVerify(status, root.publicKey, {
    typ: "nexora-status+jwt",
    audience: "nexora.cashbook.test",
  });
  assert.equal(checked.payload.operation, statusRequest.request.op);
  assert.equal(checked.payload.used, 1);
  const request = { intent: "renew", binding, op: randomUUID() };
  const { token } = await api.prove(await first(request));
  const { payload } = await jwtVerify(token, root.publicKey, {
    audience: "nexora.cashbook.test",
    issuer: "nexora-authority",
    algorithms: ["ES256"],
  });
  assert.equal(payload.exp - payload.iat, 72 * 3600);
  assert.equal(payload.device, binding);
  assert.equal((await api.prove(await first(request))).token, token);
  const directoryExpiresAt = payload.iat + 3600;
  const limited = devices({
    pool, secret, sign: signer, environment: "test", directoryExpiresAt,
  });
  const shortened = await limited.prove(await first({ intent: "renew", binding }));
  const { payload: shortenedClaims } = await jwtVerify(shortened.token, root.publicKey);
  assert.equal(shortenedClaims.exp, directoryExpiresAt);
  const { status: limitedStatus } = await limited.prove(await first({ intent: "status", binding }));
  const { payload: limitedStatusClaims } = await jwtVerify(limitedStatus, root.publicKey);
  assert.equal(limitedStatusClaims.ends, null);
  assert.equal(limitedStatusClaims.expired, false);
  await assert.rejects(limited.prove(await first(request)), /unavailable/);
  const expiredDirectory = devices({
    pool, secret, sign: signer, environment: "test", directoryExpiresAt: 1,
  });
  await assert.rejects(expiredDirectory.prove(await first({ intent: "renew", binding })), /Signing directory expired/);
  const next = await register(second);
  await assert.rejects(api.prove(next), /capacity/);
  const released = await api.prove(await first({ intent: "release", binding }));
  assert.equal(released.state, "retiring");
  await assert.rejects(api.prove(await first(request)), /unavailable/);
  await assert.rejects(api.prove(next), /unavailable/);
  await pool.query("UPDATE bindings SET held_until=now()-interval '1 second'");
  const approved = await api.prove(await second(next.request));
  beforeSign = async () => {
    await cmd("revoke", await version());
  };
  await assert.rejects(
    api.prove(await second({ intent: "renew", binding: approved.binding })),
    /unavailable/,
  );
  const grants = await pool.query("SELECT state FROM grants ORDER BY state");
  assert.deepEqual(
    grants.rows.map((g) => g.state),
    ["cancelled", "issued", "issued"],
  );
});
