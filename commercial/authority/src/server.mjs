import { panelOtp } from "./otp.mjs";
import { requireReady } from "./recovery.mjs";
import { archiveBatch } from "./archive.mjs";
import { archiveStorage } from "./archive-storage.mjs";
import { verifyDirectory } from "./directory.mjs";
import { KMSClient } from "@aws-sdk/client-kms";
import { Pool } from "pg";
import { createPublicKey } from "node:crypto";
import { administration } from "./admin.mjs";
import { devices } from "./devices.mjs";
import { approvals } from "./approval.mjs";
import { awsSignMessage, checkSigner, licenseSigner } from "./signer.mjs";
import { ociSigningClient, ociSignMessage } from "./oci-signing.mjs";
import { macSignMessage } from "./mac-signing.mjs";
import { adminServer, deviceServer } from "./http.mjs";
import { maintain } from "./maintenance.mjs";
import { once } from "node:events";
import { isIP } from "node:net";

function required(name) {
  const value = process.env[name];
  if (!value) throw Error("Missing configuration: " + name);
  return value;
}
const environment = required("LICENSE_ENV");
if (!["production", "staging"].includes(environment))
  throw Error("Invalid environment");
const bindHost = process.env.AUTHORITY_BIND_HOST ?? "127.0.0.1";
if (!isIP(bindHost)) throw Error("Invalid authority bind address");
function bindPort(name, fallback) {
  const port = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid port: " + name);
  return port;
}
const panelPort = bindPort("AUTHORITY_PANEL_PORT", 8211);
const devicePort = bindPort("AUTHORITY_DEVICE_PORT", 8212);
const cloudflareTunnel = process.env.AUTHORITY_TRUST_CLOUDFLARE === "1";
if (cloudflareTunnel && !["127.0.0.1", "::1"].includes(bindHost))
  throw Error("Cloudflare client IP requires a loopback-only origin");
const secret = Buffer.from(required("INVITATION_KEY"), "base64url");
const serviceKey = Buffer.from(required("PANEL_KEY"));
const key = createPublicKey({
  key: JSON.parse(required("LICENSE_PUBLIC_JWK")),
  format: "jwk",
});
if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1")
  throw Error("Expected P-256");
const directory = required("LICENSE_DIRECTORY");
const list = await verifyDirectory({
  root: createPublicKey({
    key: JSON.parse(required("LICENSE_ROOT_JWK")),
    format: "jwk",
  }),
  rootId: required("LICENSE_ROOT_KID"),
  environment,
  issuer: key,
  kid: required("LICENSE_KID"),
  token: directory,
  allowExpired: true,
});
const provider = process.env.LICENSE_SIGNER ?? "aws";
if (!["aws", "oci", "mac"].includes(provider)) throw Error("Invalid signing provider");
let signMessage, closeSigningClient;
if (provider === "mac") {
  signMessage = macSignMessage(required("MAC_SIGNER_PROGRAM"), required("MAC_SIGNER_HANDLE"));
  closeSigningClient = () => {};
} else if (provider === "oci") {
  const keyId = required("OCI_KEY_ID");
  const keyVersion = required("OCI_KEY_VERSION_ID");
  const client = await ociSigningClient(required("OCI_KMS_ENDPOINT"));
  signMessage = ociSignMessage(client, keyId, keyVersion, key);
  closeSigningClient = () => client.close();
} else {
  const keyId = required("KMS_KEY_ID");
  const client = new KMSClient({});
  signMessage = awsSignMessage(client, keyId);
  closeSigningClient = () => client.destroy();
}
const kmsSign = licenseSigner(signMessage, required("LICENSE_KID"), key);
const sign = async (claims, type) => {
  if (Date.now() >= list.exp * 1000 || claims.exp > list.exp)
    throw Error("Renew signing directory");
  return kmsSign(claims, type);
};
const pool = new Pool({
  connectionString: required("DATABASE_URL"),
  max: 16,
  connectionTimeoutMillis: 5000,
  statement_timeout: 10000,
});
pool.on("error", () => console.error("Idle database connection lost"));
const otpKey = Buffer.from(required("PANEL_OTP_KEY"), "base64url");
if (
  otpKey.equals(secret) ||
  required("PANEL_OTP_KEY") === required("PANEL_KEY")
)
  throw Error("Independent OTP key required");
const panel = adminServer({
  otp: panelOtp(pool, otpKey),
  pool,
  admin: administration(pool, secret),
  approvals: approvals(pool, required("PANEL_ORIGIN")),
  serviceKey,
  signingDirectory: list,
  localBackupDirectory: process.env.LOCAL_BACKUP_DIRECTORY,
});
const desktop = deviceServer(
  devices({ pool, secret, sign, environment, directory, directoryExpiresAt: list.exp }),
  { cloudflareTunnel },
);
const archive = await archiveStorage();
let delivery;
function deliver() {
  if (delivery) return;
  delivery = archiveBatch(pool, archive.write)
    .catch(() => console.error("Archive delivery pending"))
    .finally(() => {
      delivery = undefined;
    });
}
try {
  await requireReady(pool);
  await pool.query("SELECT subject FROM panel_factors LIMIT 0");
  if (Date.now() < list.exp * 1000) await checkSigner(signMessage, key);
  else console.error("Signing directory expired. Device signing unavailable.");
  await maintain(pool);
  await once(panel.listen(panelPort, bindHost), "listening");
  await once(desktop.listen(devicePort, bindHost), "listening");
} catch (error) {
  await closeServers();
  await pool.end();
  archive.close();
  closeSigningClient();
  throw error;
}
deliver();
const archiveTimer = setInterval(deliver, 10000);
let maintenance;
const timer = setInterval(() => {
  if (maintenance) return;
  maintenance = maintain(pool)
    .catch(() => console.error("Maintenance failed"))
    .finally(() => { maintenance = undefined; });
}, 60000);
async function closeServers() {
  await Promise.all(
    [panel, desktop]
      .filter((server) => server.listening)
      .map((server) => new Promise((resolve) => server.close(resolve))),
  );
}
let stopping;
function stop() {
  if (stopping) return stopping;
  clearInterval(timer);
  clearInterval(archiveTimer);
  stopping = (async () => {
    await Promise.all([closeServers(), delivery, maintenance]);
    archive.close();
    await pool.end();
    closeSigningClient();
  })();
  return stopping;
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
