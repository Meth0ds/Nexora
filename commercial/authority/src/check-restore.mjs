import { Pool } from "pg";
import { archiveStorage } from "./archive-storage.mjs";
import { checkRecovery, releaseRestore } from "./recovery.mjs";
const { RECOVERY_DATABASE_URL, AUDIT_BUCKET, LICENSE_ENV } = process.env;
if (!RECOVERY_DATABASE_URL || !AUDIT_BUCKET || !LICENSE_ENV)
  throw Error("Missing recovery configuration");
const pool = new Pool({ connectionString: RECOVERY_DATABASE_URL, max: 1 });
const archive = await archiveStorage();
try {
  const index = archive.index();
  const release = process.argv[2] === "--release-isolated-restore";
  const result = await (release ? releaseRestore : checkRecovery)(pool, index);
  console.log(JSON.stringify({ released: release, ...result }));
} finally {
  archive.close();
  await pool.end();
}
