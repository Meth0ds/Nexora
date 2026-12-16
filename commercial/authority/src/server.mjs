import { KMSClient } from "@aws-sdk/client-kms";
import { Pool } from "pg";
import { createPublicKey } from "node:crypto";
import { administration } from "./admin.mjs";
import { devices } from "./devices.mjs";
import { approvals } from "./approval.mjs";
import { kmsSigner } from "./signer.mjs";
import { adminServer, deviceServer } from "./http.mjs";
import { maintain } from "./maintenance.mjs";

function required(name) {
  const value = process.env[name];
  if (!value) throw Error("Missing configuration: " + name);
  return value;
}
const environment = required("LICENSE_ENV");
if (!["production", "staging"].includes(environment))
  throw Error("Invalid environment");
const secret = Buffer.from(required("INVITATION_KEY"), "base64url");
const serviceKey = Buffer.from(required("PANEL_KEY"));
const key = createPublicKey({
  key: JSON.parse(required("LICENSE_PUBLIC_JWK")),
  format: "jwk",
});
if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1")
  throw Error("Expected P-256");
const kms = new KMSClient({});
const sign = kmsSigner(
  kms,
  required("KMS_KEY_ID"),
  required("LICENSE_KID"),
  key,
);
const pool = new Pool({
  connectionString: required("DATABASE_URL"),
  max: 16,
  connectionTimeoutMillis: 5000,
  statement_timeout: 10000,
});
const panel = adminServer({
  pool,
  admin: administration(pool, secret),
  approvals: approvals(pool, required("PANEL_ORIGIN")),
  serviceKey,
});
const desktop = deviceServer(devices({ pool, secret, sign, environment }));
await maintain(pool);
const timer = setInterval(
  () => maintain(pool).catch(() => console.error("Maintenance failed")),
  60000,
);
panel.listen(8211, "127.0.0.1");
desktop.listen(8212, "127.0.0.1");
async function stop() {
  clearInterval(timer);
  await Promise.all(
    [panel, desktop].map(
      (server) => new Promise((resolve) => server.close(resolve)),
    ),
  );
  await pool.end();
  kms.destroy();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
