import { createPrivateKey, createPublicKey } from "node:crypto";
import { link, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compactVerify, SignJWT } from "jose";
import { z } from "zod";
import { point, verifyDirectory } from "./directory.mjs";

const keyId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const manifestFormat = z.strictObject({
  environment: z.enum(["production", "staging"]),
  rootId: keyId,
  expiresAt: z.int().positive(),
  issuers: z.record(keyId, z.strictObject({
    kty: z.literal("EC"),
    crv: z.literal("P-256"),
    x: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    y: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })),
});

export async function publishDirectory(manifest, privateKey, output, now) {
  const { environment, rootId, expiresAt, issuers } = manifestFormat.parse(manifest);
  if (privateKey.type !== "private" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1")
    throw Error("Expected offline P-256 private key");
  if (expiresAt <= now) throw Error("Directory expiration must be in the future");

  const root = createPublicKey(privateKey);
  const prefix = "directory-" + environment + "-r";
  const revisions = (await readdir(output))
    .map((name) => new RegExp("^" + prefix + "([1-9][0-9]*)\\.jwt$").exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1]));
  const previous = Math.max(0, ...revisions);
  if (!Number.isSafeInteger(previous + 1)) throw Error("Invalid previous revision");
  const audience = "nexora.cashbook." + environment;
  if (previous) {
    const predecessor = (await readFile(join(output, prefix + previous + ".jwt"), "utf8")).trim();
    const { payload, protectedHeader } = await compactVerify(predecessor, root, { algorithms: ["ES256"] });
    const claims = JSON.parse(Buffer.from(payload).toString("utf8"));
    if (protectedHeader.kid !== rootId || protectedHeader.typ !== "nexora-keys+jwt" ||
        claims.aud !== audience || claims.revision !== previous)
      throw Error("Previous directory does not match the offline archive");
  }
  const keys = Object.fromEntries(
    Object.entries(issuers).map(([id, jwk]) => [id, point(createPublicKey({ format: "jwk", key: jwk }))]),
  );
  const entries = Object.entries(keys);
  if (!entries.length || entries.length > 8 || Object.hasOwn(keys, rootId) ||
      Object.values(keys).includes(point(root)))
    throw Error("Invalid directory issuers");
  const list = { aud: audience, nbf: now, exp: expiresAt, revision: previous + 1, keys };
  const token = await new SignJWT(list)
    .setProtectedHeader({ alg: "ES256", typ: "nexora-keys+jwt", kid: rootId })
    .sign(privateKey);
  const [kid] = entries[0];
  await verifyDirectory({
    root, rootId, environment, kid, token,
    issuer: createPublicKey({ format: "jwk", key: issuers[kid] }),
  });

  const path = join(output, prefix + list.revision + ".jwt");
  const staging = await mkdtemp(join(output, ".nexora-directory-"));
  try {
    const file = join(staging, "directory.jwt");
    await writeFile(file, token + "\n", { flag: "wx", mode: 0o600 });
    await link(file, path);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return { path, revision: list.revision, rootId, rootJwk: root.export({ format: "jwk" }), rootPoint: point(root) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , manifest, output] = process.argv;
  if (!manifest || !output || process.argv.length !== 4 || process.stdin.isTTY)
    throw Error("Pass the public manifest, offline archive directory and pipe the private key");
  const chunks = [];
  let length = 0;
  let pem;
  let privateKey;
  try {
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
      length += chunk.length;
      if (length > 8192) throw Error("Private key input exceeds limit");
    }
    pem = Buffer.concat(chunks);
    privateKey = createPrivateKey(pem);
  } finally {
    pem?.fill(0);
    for (const chunk of chunks) chunk.fill(0);
  }
  console.log(JSON.stringify(await publishDirectory(
    JSON.parse(await readFile(manifest, "utf8")),
    privateKey,
    output,
    Math.floor(Date.now() / 1000),
  )));
}
