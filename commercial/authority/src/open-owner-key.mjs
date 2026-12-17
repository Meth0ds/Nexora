import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { requireThat, transaction } from "./db.mjs";

export async function openOwnerKey(pool, subject) {
  requireThat(/^cf:[a-z0-9-]+:[a-zA-Z0-9_-]{1,128}$/.test(subject), "invalid_subject");
  return transaction(pool, async (db) => {
    // WebAuthn registration locks the same operator row before inserting a key.
    const owner = await db.one(
      "SELECT subject FROM operators WHERE subject=$1 AND role='owner' AND enabled FOR UPDATE",
      subject,
    );
    requireThat(owner, "owner_not_available");
    const result = await db.one(
      `UPDATE operators SET enroll_until=clock_timestamp()+interval '5 minutes'
       WHERE subject=$1
         AND (enroll_until IS NULL OR enroll_until<=clock_timestamp())
         AND EXISTS (SELECT 1 FROM panel_factors WHERE subject=$1 AND confirmed_at IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM authenticators WHERE subject=$1)
       RETURNING enroll_until`,
      subject,
    );
    requireThat(result, "owner_key_enrollment_unavailable");
    await db.one(
      "INSERT INTO panel_access_log(subject,action) VALUES($1,'operator_openKey')",
      subject,
    );
    return result;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { OWNER_ADMIN_DATABASE_URL } = process.env;
  const subject = process.argv[2];
  if (!OWNER_ADMIN_DATABASE_URL || !subject || process.argv.length !== 3)
    throw Error("Set OWNER_ADMIN_DATABASE_URL and pass the verified Cloudflare subject");
  const pool = new Pool({ connectionString: OWNER_ADMIN_DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  try {
    console.log(JSON.stringify(await openOwnerKey(pool, subject)));
  } finally {
    await pool.end();
  }
}
