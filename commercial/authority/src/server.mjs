import { panelOtp } from "./otp.mjs";
import { requireReady } from "./recovery.mjs";
import { S3Client } from "@aws-sdk/client-s3";
import { archiveBatch, s3Archive } from "./archive.mjs";
import { verifyDirectory } from "./directory.mjs";
import { KMSClient } from "@aws-sdk/client-kms";
import { Pool } from "pg";
import { createPublicKey } from "node:crypto";
import { administration } from "./admin.mjs";
import { devices } from "./devices.mjs";
import { approvals } from "./approval.mjs";
import { awsSignMessage, checkSigner, licenseSigner } from "./signer.mjs";
import { ociSigningClient, ociSignMessage } from "./oci-signing.mjs";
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
});
const provider = process.env.LICENSE_SIGNER ?? "aws";
if (!["aws", "oci"].includes(provider)) throw Error("Invalid signing provider");
let signMessage, closeSigningClient;
if (provider === "oci") {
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
});
const desktop = deviceServer(
  devices({ pool, secret, sign, environment, directory }),
);
const archiveClient = new S3Client({});
const archive = s3Archive(archiveClient, required("AUDIT_BUCKET"), environment);
let delivery;
function deliver() {
  if (delivery) return;
  delivery = archiveBatch(pool, archive)
    .catch(() => console.error("Archive delivery pending"))
    .finally(() => {
      delivery = undefined;
    });
}
try {
  await requireReady(pool);
  await pool.query("SELECT subject FROM panel_factors LIMIT 0");
  await checkSigner(signMessage, key);
  await maintain(pool);
  await once(panel.listen(8211, bindHost), "listening");
  await once(desktop.listen(8212, bindHost), "listening");
} catch (error) {
  await closeServers();
  await pool.end();
  archiveClient.destroy();
  closeSigningClient();
  throw error;
}
deliver();
const archiveTimer = setInterval(deliver, 10000);
const timer = setInterval(
  () => maintain(pool).catch(() => console.error("Maintenance failed")),
  60000,
);
async function closeServers() {
  await Promise.all(
    [panel, desktop]
      .filter((server) => server.listening)
      .map((server) => new Promise((resolve) => server.close(resolve))),
  );
}
async function stop() {
  clearInterval(timer);
  clearInterval(archiveTimer);
  await delivery;
  archiveClient.destroy();
  await closeServers();
  await pool.end();
  closeSigningClient();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
