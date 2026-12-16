import { Pool } from "pg";
import { S3Client } from "@aws-sdk/client-s3";
import { archiveIndex, checkRecovery, releaseRestore } from "./recovery.mjs";
const { RECOVERY_DATABASE_URL, AUDIT_BUCKET, LICENSE_ENV } = process.env;
if (!RECOVERY_DATABASE_URL || !AUDIT_BUCKET || !LICENSE_ENV)
  throw Error("Missing recovery configuration");
const pool = new Pool({ connectionString: RECOVERY_DATABASE_URL, max: 1 });
const client = new S3Client({});
try {
  const index = archiveIndex(client, AUDIT_BUCKET, LICENSE_ENV);
  const release = process.argv[2] === "--release-isolated-restore";
  const result = await (release ? releaseRestore : checkRecovery)(pool, index);
  console.log(JSON.stringify({ released: release, ...result }));
} finally {
  client.destroy();
  await pool.end();
}
