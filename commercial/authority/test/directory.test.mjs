import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT } from "jose";
import { point, verifyDirectory } from "../src/directory.mjs";
import { publishDirectory } from "../src/sign-directory.mjs";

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

test("offline directory publishing preserves the root and never replaces an existing revision", async (t) => {
  const generate = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const root = generate();
  const issuer = generate().publicKey;
  const rotated = generate().publicKey;
  const now = Math.floor(Date.now() / 1000);
  const folder = await mkdtemp(join(tmpdir(), "nexora-directory-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const manifest = {
    environment: "production",
    rootId: "root",
    expiresAt: now + 864000,
    issuers: { initial: issuer.export({ format: "jwk" }) },
  };
  const first = await publishDirectory(manifest, root.privateKey, folder, now);
  assert.equal(first.revision, 1);
  assert.equal(first.rootPoint, point(root.publicKey));
  const rotatedManifest = {
    ...manifest,
    issuers: { ...manifest.issuers, next: rotated.export({ format: "jwk" }) },
  };
  const results = await Promise.allSettled([
    publishDirectory(rotatedManifest, root.privateKey, folder, now),
    publishDirectory(rotatedManifest, root.privateKey, folder, now),
  ]);
  const completed = results.filter(({ status }) => status === "fulfilled");
  for (const result of results.filter(({ status }) => status === "rejected"))
    assert.equal(result.reason.code, "EEXIST");
  assert.equal(new Set(completed.map(({ value }) => value.revision)).size, completed.length);
  const second = completed.find(({ value }) => value.revision === 2);
  assert.ok(second);
  const token = (await readFile(second.value.path, "utf8")).trim();
  for (const [kid, key] of [["initial", issuer], ["next", rotated]]) {
    const list = await verifyDirectory({
      token, kid, issuer: key, environment: "production", rootId: "root", root: root.publicKey,
    });
    assert.equal(list.revision, 2);
  }
  await assert.rejects(publishDirectory(manifest, generate().privateKey, folder, now));
  await assert.rejects(
    publishDirectory(
      { ...manifest, issuers: { nested: root.publicKey.export({ format: "jwk" }) } },
      root.privateKey, folder, now,
    ),
    /Invalid directory issuers/,
  );
});
