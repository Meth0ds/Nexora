import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { SignJWT } from "jose";
import { point, verifyDirectory } from "../src/directory.mjs";

test("the offline authority can rotate online issuers without changing device keys", async () => {
  const generate = () =>
    generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const root = generate();
  const previous = generate().publicKey;
  const current = generate().publicKey;
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({
    aud: "nexora.cashbook.staging",
    nbf: now,
    exp: now + 864000,
    revision: 4,
    keys: { old: point(previous), new: point(current) },
  })
    .setProtectedHeader({ alg: "ES256", typ: "nexora-keys+jwt", kid: "root" })
    .sign(root.privateKey);
  const config = {
    root: root.publicKey,
    rootId: "root",
    environment: "staging",
    issuer: current,
    kid: "new",
    token,
  };
  assert.equal((await verifyDirectory(config)).revision, 4);
  assert.equal(
    (await verifyDirectory({ ...config, issuer: previous, kid: "old" }))
      .revision,
    4,
  );
  await assert.rejects(
    verifyDirectory({ ...config, environment: "production" }),
  );
  await assert.rejects(
    verifyDirectory({ ...config, issuer: generate().publicKey }),
  );
});
