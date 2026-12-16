// Exposes only a fresh issuer public key and a short-lived synthetic test grant.
import { generateKeyPairSync, sign } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { kmsSigner } from "../src/signer.mjs";
const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});
const key = publicKey.export({ format: "jwk" });
const device = Buffer.from(process.argv[2], "base64url");
const jkt = await calculateJwkThumbprint({
  kty: "EC",
  crv: "P-256",
  x: device.subarray(1, 33).toString("base64url"),
  y: device.subarray(33).toString("base64url"),
});
const issue = kmsSigner(
  {
    async send({ input }) {
      return { Signature: sign("sha256", input.Message, privateKey) };
    },
  },
  "temporary",
  "test-1",
  publicKey,
);
const token = await issue({
  iss: "nexora-authority",
  aud: "nexora.cashbook.test",
  sub: "test-license",
  device: "test-binding",
  cnf: { jkt },
  generation: 3,
  jti: "test-grant",
  v: 1,
  rights: ["edit"],
  iat: 1000,
  nbf: 1000,
  exp: 4600,
  refresh: 2000,
});
process.stdout.write(
  JSON.stringify({
    token,
    key: Buffer.concat([
      Buffer.of(4),
      Buffer.from(key.x, "base64url"),
      Buffer.from(key.y, "base64url"),
    ]).toString("base64url"),
  }),
);
