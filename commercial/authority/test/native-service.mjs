// Isolated local device-service fixture. Its parent owns the control pipe.
import {
  randomBytes,
  randomUUID,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { createInterface } from "node:readline";
import { SignJWT } from "jose";
import { temporaryDatabase } from "./database.mjs";
import { administration } from "../src/admin.mjs";
import { devices } from "../src/devices.mjs";
import { deviceServer } from "../src/http.mjs";
import { kmsSigner } from "../src/signer.mjs";
import { point } from "../src/directory.mjs";

let close;
const pool = await temporaryDatabase({
  after(fn) {
    close = fn;
  },
});
const pair = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const root = pair(),
  issuer = pair();
const time = Math.floor(Date.now() / 1000);
const directory = await new SignJWT({
  aud: "nexora.cashbook.test",
  revision: 1,
  nbf: time - 60,
  exp: time + 864000,
  keys: { online: point(issuer.publicKey) },
})
  .setProtectedHeader({ alg: "ES256", kid: "root", typ: "nexora-keys+jwt" })
  .sign(root.privateKey);
const signer = kmsSigner(
  {
    async send({ input }) {
      return { Signature: sign("sha256", input.Message, issuer.privateKey) };
    },
  },
  "temporary",
  "online",
  issuer.publicKey,
);
const secret = randomBytes(32);
const admin = administration(pool, secret);
const command = (kind, props) =>
  admin("admin", { kind, op: randomUUID(), reason: "Test", ...props });
const server = deviceServer(
  devices({ pool, secret, sign: signer, environment: "test", directory }),
);
try {
  const license = await command("issue", {
    customer: "Test",
    seats: 1,
    end: null,
    manual: true,
    hours: 72,
  });
  const { invitation } = await command("invite", license);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const lines = createInterface({ input: process.stdin });
  console.log(
    JSON.stringify({
      origin: "http://127.0.0.1:" + server.address().port,
      root: point(root.publicKey),
      invitation,
    }),
  );
  for await (const kind of lines) {
    if (kind === "stop") break;
    if (!["approve", "suspend", "resume", "revoke"].includes(kind))
      throw Error("Invalid test action");
    const {
      rows: [current],
    } = await pool.query("SELECT id,revision FROM licenses");
    if (kind === "approve")
      current.binding = (
        await pool.query("SELECT id FROM bindings WHERE state='pending'")
      ).rows[0].id;
    await command(kind, current);
    console.log("ok");
  }
} finally {
  server.closeAllConnections();
  server.close();
  await close();
}
