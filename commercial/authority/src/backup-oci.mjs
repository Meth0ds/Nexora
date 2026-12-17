import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { snapshot } from "./snapshot.mjs";

const pgSql = promisify(execFile);

async function encryptSnapshot(output, recipients, env) {
  const child = spawn("age", ["--encrypt", "--recipients-file", recipients], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { PATH: env.PATH },
  });
  const tasks = [
    once(child, "close").then(([status]) => {
      if (status !== 0) throw Error("Snapshot encryption failed");
    }),
    pipeline(child.stdout, createWriteStream(output, { flags: "wx", mode: 0o600 })),
    snapshot(child.stdin, env),
  ];
  try {
    await Promise.all(tasks);
  } catch (error) {
    child.kill();
    await Promise.allSettled(tasks);
    throw error;
  }
}

async function sql(statement, env) {
  const { stdout } = await pgSql(
    "psql",
    ["--no-psqlrc", "--no-password", "--tuples-only", "--no-align",
      "--set=ON_ERROR_STOP=1", "--command", statement],
    { env },
  );
  return stdout.trim();
}

export async function uploadBackup(client, object, path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const digest = hash.digest();
  const checksum = digest.toString("base64");
  const { size } = await stat(path);
  const putObjectBody = createReadStream(path);
  try {
    await client.putObject({
      ...object,
      putObjectBody,
      contentLength: size,
      contentType: "application/octet-stream",
      ifNoneMatch: "*",
      opcChecksumAlgorithm: "SHA256",
      opcContentSha256: checksum,
    });
  } finally {
    putObjectBody.destroy();
  }
  const remote = await client.headObject(object);
  if (remote.opcContentSha256 !== checksum || remote.contentLength !== size)
    throw Error("Encrypted backup verification failed");
  return digest.toString("hex");
}

export async function backupToOci(client, env = process.env) {
  const { PGSERVICE, BACKUP_RECIPIENTS_FILE, BACKUP_BUCKET, OCI_OBJECT_NAMESPACE,
    LICENSE_ENV } = env;
  if (!PGSERVICE || !BACKUP_RECIPIENTS_FILE || !BACKUP_BUCKET ||
      !OCI_OBJECT_NAMESPACE || !["production", "staging"].includes(LICENSE_ENV) ||
      BACKUP_BUCKET === env.AUDIT_BUCKET)
    throw Error("Invalid encrypted backup configuration");
  // Use the same libpq service for the dump and receipt. Its server clock
  // supplies a conservative lower bound on the time covered by the snapshot.
  const snapshotAt = await sql(
    "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')",
    env,
  );
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(snapshotAt))
    throw Error("Invalid database snapshot time");
  const dir = await mkdtemp(join(tmpdir(), "nexora-backup-"));
  try {
    const path = join(dir, "snapshot.dump.age");
    await encryptSnapshot(path, BACKUP_RECIPIENTS_FILE, env);
    const objectName = LICENSE_ENV + "/postgres/v1/" + snapshotAt + ".dump.age";
    const digest = await uploadBackup(client, {
      namespaceName: OCI_OBJECT_NAMESPACE,
      bucketName: BACKUP_BUCKET,
      objectName,
    }, path);
    // Both interpolated literals are validated fixed-format values.
    await sql(
      "INSERT INTO backup_receipts(snapshot_at,sha256) VALUES ('" +
        snapshotAt + "','" + digest + "') ON CONFLICT(sha256) DO NOTHING",
      env,
    );
    return { snapshotAt, sha256: digest };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [{ default: common }, { default: storage }] = await Promise.all([
    import("oci-common"),
    import("oci-objectstorage"),
  ]);
  const authenticationDetailsProvider =
    await new common.InstancePrincipalsAuthenticationDetailsProviderBuilder().build();
  const client = new storage.ObjectStorageClient({ authenticationDetailsProvider });
  try {
    if (process.env.OCI_OBJECT_REGION) client.regionId = process.env.OCI_OBJECT_REGION;
    console.log(JSON.stringify(await backupToOci(client)));
  } finally {
    client.close();
  }
}
