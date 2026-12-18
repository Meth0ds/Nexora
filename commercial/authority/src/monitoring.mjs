import { z } from "zod";
import { operator } from "./admin.mjs";
import { transaction, requireThat } from "./db.mjs";
import { newestLocalBackup } from "./local-backup-status.mjs";

export const version = z
  .string()
  .max(48)
  .regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/);
const filters = z.strictObject({
  minutes: z
    .union([z.literal(10), z.literal(60), z.literal(1440), z.literal(10080)])
    .default(60),
  platform: z.enum(["macos", "windows"]).optional(),
  version: version.optional(),
  cause: z.enum(["failed", "interrupted", "pending"]).optional(),
  before: z
    .string()
    .regex(/^[1-9][0-9]{0,17}$/)
    .optional(),
});

// Status traffic is frequent. Retain its failures only. The renewal denominator
// consists exclusively of real signing attempts, never rejected access checks.
export async function monitoredSign(pool, sign, request, claims, type) {
  const args = [request.binding, request.version ?? null, request.intent];
  const renew = request.intent === "renew";
  const attempt = renew
    ? (
        await pool.query(
          "INSERT INTO signing_attempts(binding_id,version,kind) VALUES($1,$2,$3) RETURNING id",
          args,
        )
      ).rows[0].id
    : null;
  const start = performance.now();
  let result = "failed";
  try {
    const token = await sign(claims, type);
    result = "signed";
    return token;
  } finally {
    const elapsed = Math.round(performance.now() - start);
    if (renew)
      await pool.query(
        "UPDATE signing_attempts SET result=$2,elapsed_ms=$3 WHERE id=$1",
        [attempt, result, elapsed],
      );
    else if (result === "failed")
      await pool.query(
        "INSERT INTO signing_attempts(binding_id,version,kind,result,elapsed_ms) VALUES($1,$2,$3,'failed',$4)",
        [...args, elapsed],
      );
  }
}

export function monitoring(pool, subject, input = {}, directory, localBackupDirectory) {
  const parsed = filters.safeParse(input);
  requireThat(parsed.success);
  const f = parsed.data;
  return transaction(pool, async (db) => {
    await db.one("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    requireThat(
      ["owner", "auditor"].includes(await operator(db, subject)),
      "forbidden",
    );
    const service = await db.one(`SELECT now() AS checked_at,
 (SELECT max(snapshot_at) FROM backup_receipts) AS backup_at,
 (SELECT count(*)::int FROM outbox WHERE archived_at IS NULL) AS queued,
 (SELECT min(e.occurred_at) FROM outbox o JOIN events e ON e.id=o.event_id WHERE o.archived_at IS NULL) AS oldest,
 (SELECT count(*)::int FROM signing_attempts WHERE result='pending' AND started_at<now()-interval '2 minutes') AS stalled,
 (SELECT count(*)::int FROM bindings WHERE state='active' AND held_until BETWEEN now() AND now()+interval '24 hours') AS expiring`);
    const recent = await db.one(`SELECT count(*)::int AS attempts,
 count(*) FILTER(WHERE result IN ('failed','interrupted'))::int AS failures
 FROM signing_attempts WHERE kind='renew' AND result<>'pending' AND started_at>=now()-interval '10 minutes'`);
    const scope = `FROM signing_attempts a JOIN bindings b ON b.id=a.binding_id
 WHERE a.started_at>=now()-$1::int*interval '1 minute'
 AND ($2::text IS NULL OR b.platform=$2)
 AND ($3::text IS NULL OR a.version=$3)`;
    const args = [f.minutes, f.platform ?? null, f.version ?? null];
    const stats = await db.rows(
      `SELECT b.platform,
 count(*) FILTER(WHERE kind='renew' AND result<>'pending')::int AS attempts,
 count(*) FILTER(WHERE kind='renew' AND result IN ('failed','interrupted'))::int AS failures,
 count(*) FILTER(WHERE kind='status')::int AS status_failures,
 percentile_disc(0.95) WITHIN GROUP (ORDER BY elapsed_ms) FILTER(WHERE result='signed') AS p95
 ${scope} GROUP BY b.platform ORDER BY b.platform`,
      ...args,
    );
    const rows = await db.rows(
      `SELECT a.id::text AS id,b.license_id,b.alias,b.platform,b.id AS binding,a.version,a.started_at,a.kind,a.result
 ${scope} AND a.result<>'signed' AND ($4::text IS NULL OR a.result=$4) AND ($5::bigint IS NULL OR a.id<$5)
 ORDER BY a.id DESC LIMIT 26`,
      ...args,
      f.cause ?? null,
      f.before ?? null,
    );
    const alerts = [];
    if (recent.attempts >= 20 && recent.failures * 100 > 5 * recent.attempts)
      alerts.push("renewals");
    if (service.stalled) alerts.push("stalled");
    const age = (when) => service.checked_at.getTime() - when.getTime();
    if (service.oldest && age(service.oldest) > 300000) alerts.push("archive");
    if (!service.backup_at || age(service.backup_at) > 86400000)
      alerts.push("backup");
    const signingDirectory = directory
      ? { revision: directory.revision, expires_at: new Date(directory.exp * 1000) }
      : undefined;
    if (signingDirectory) {
      const remaining = -age(signingDirectory.expires_at);
      if (remaining <= 0) alerts.push("directory_expired");
      else if (remaining <= 14 * 86400000) alerts.push("directory_soon");
    }
    let local_backup;
    if (localBackupDirectory) {
      const file = await newestLocalBackup(localBackupDirectory).catch(() => undefined);
      local_backup = {
        started_at: file?.startedAt ?? null,
        completed_at: file?.completedAt ?? null,
        unavailable: file === undefined,
      };
      if (!file || age(file.startedAt) < 0 || age(file.startedAt) > 86400000)
        alerts.push("local_backup_missing");
      if (file && await db.one(
        "SELECT 1 FROM events WHERE occurred_at >= $1 LIMIT 1",
        file.startedAt,
      )) alerts.push("local_backup_behind");
    }
    return {
      service: { ...service, signing_directory: signingDirectory, local_backup },
      recent,
      alerts,
      stats,
      incidents: rows.slice(0, 25),
      more: rows.length > 25,
    };
  });
}
