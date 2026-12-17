import { createHash } from "node:crypto";
import { ListObjectsV2Command, HeadObjectCommand } from "@aws-sdk/client-s3";
import { transaction, requireThat } from "./db.mjs";

// Run against an isolated restore with the former writer stopped. The object
// list must match every id, including gaps caused by aborted transactions.
export async function* archiveIndex(client, bucket, environment) {
  requireThat(bucket && ["production", "staging"].includes(environment));
  const prefix = environment + "/audit/v1/";
  let cursor;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: cursor,
      }),
    );
    const objects = page.Contents ?? [];
    for (let i = 0; i < objects.length; i += 8) {
      const verified = await Promise.all(
        objects.slice(i, i + 8).map(async ({ Key }) => {
          const suffix = Key?.slice(prefix.length);
          requireThat(
            Key?.startsWith(prefix) && /^\d{20}\.json$/.test(suffix),
            "archive_key",
          );
          const head = await client.send(
            new HeadObjectCommand({
              Bucket: bucket,
              Key,
              ChecksumMode: "ENABLED",
            }),
          );
          requireThat(head.ChecksumSHA256, "archive_checksum_missing");
          return {
            id: BigInt(suffix.slice(0, 20)).toString(),
            digest: head.ChecksumSHA256,
          };
        }),
      );
      yield* verified;
    }
    if (!page.IsTruncated) return;
    requireThat(
      page.NextContinuationToken && cursor !== page.NextContinuationToken,
      "archive_pagination",
    );
    cursor = page.NextContinuationToken;
  } while (cursor);
}

export async function checkRecovery(pool, index) {
  return transaction(pool, async (db) => {
    await db.one("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    return verifySnapshot(db, index);
  });
}
async function verifySnapshot(db, index) {
  const stats = await db.one(`SELECT
 (SELECT count(*)::int FROM licenses) licenses,
 (SELECT count(*)::int FROM licenses WHERE state='revoked') revoked,
 (SELECT count(*)::int FROM bindings WHERE state='active' OR (state='retiring' AND held_until>now())) occupied,
 (SELECT count(*)::int FROM events) events,
 (SELECT count(*)::int FROM outbox) tracked`);
  requireThat(stats.events === stats.tracked, "incomplete_outbox");
  const inconsistent = await db.one(`SELECT l.id FROM licenses l
 LEFT JOIN LATERAL (
  SELECT e.action FROM events e
  WHERE e.license_id=l.id AND e.action IN ('issue','suspend','resume','revoke')
  ORDER BY e.id DESC LIMIT 1
 ) latest ON true
 WHERE
 (SELECT count(*) FROM bindings b WHERE b.license_id=l.id AND (state='active' OR (state='retiring' AND held_until>now())))>l.seats
 OR NOT EXISTS(SELECT 1 FROM events e WHERE e.license_id=l.id AND e.action='issue')
 OR l.state IS DISTINCT FROM CASE latest.action
   WHEN 'issue' THEN 'active'
   WHEN 'resume' THEN 'active'
   WHEN 'suspend' THEN 'suspended'
   WHEN 'revoke' THEN 'revoked'
 END
 OR (l.state<>'revoked' AND EXISTS(SELECT 1 FROM events e WHERE e.license_id=l.id AND e.action='revoke'))
 OR (l.state='revoked' AND EXISTS(SELECT 1 FROM bindings b WHERE b.license_id=l.id AND b.state IN ('active','pending')))
 LIMIT 1`);
  requireThat(!inconsistent, "license_state_mismatch");
  const unsafe =
    await db.one(`SELECT g.id FROM grants g JOIN bindings b ON b.id=g.binding_id
 JOIN licenses l ON b.license_id=l.id
 WHERE g.state='issued' AND g.expires_at>now() AND
 (g.token IS NULL OR b.held_until IS NULL OR b.held_until<g.expires_at
  OR b.state NOT IN ('active','retiring') OR g.generation>l.generation
  OR NOT EXISTS(SELECT 1 FROM events e WHERE e.license_id=l.id AND e.action='issued' AND e.details->>'grant'=g.id::text)) LIMIT 1`);
  requireThat(!unsafe, "unprotected_grant");
  let buffer = [],
    offset = 0,
    last = "0",
    verified = 0;
  for await (const remote of index) {
    if (offset === buffer.length) {
      buffer = await db.rows(
        "SELECT * FROM events WHERE id>$1 ORDER BY id LIMIT 500",
        last,
      );
      offset = 0;
    }
    const local = buffer[offset++];
    requireThat(local?.id === remote.id, "archive_divergence");
    requireThat(
      createHash("sha256").update(JSON.stringify(local)).digest("base64") ===
        remote.digest,
      "archive_checksum_mismatch",
    );
    last = local.id;
    verified++;
  }
  requireThat(verified === stats.events, "archive_incomplete");
  return { ...stats, verified };
}

export async function requireReady(pool) {
  const { rowCount } = await pool.query(
    "SELECT 1 FROM recovery_gate WHERE ready",
  );
  requireThat(rowCount === 1, "recovery_required");
  await pool.query(
    "SELECT a.result,b.snapshot_at FROM signing_attempts a CROSS JOIN backup_receipts b LIMIT 0",
  );
  // Check the commercial migrations before serving any requests.
  await pool.query(
    "SELECT o.revision,o.otp_enroll_until,l.operator_change FROM operators o CROSS JOIN panel_access_log l LIMIT 0",
  );
}

// Only the separate recovery process can release a quarantined clone.
// Any failed check leaves it closed. Never alter the original database.
export async function releaseRestore(pool, index) {
  return transaction(pool, async (db) => {
    await db.one("LOCK TABLE recovery_gate IN ACCESS EXCLUSIVE MODE");
    requireThat(
      !(await db.one("SELECT 1 FROM recovery_gate")),
      "not_quarantined",
    );
    await db.one(
      "LOCK TABLE licenses, bindings, grants, events, outbox, operators, invitations IN SHARE ROW EXCLUSIVE MODE",
    );
    const result = await verifySnapshot(db, index);
    // Discard transient approvals, never carry over enrollment windows or unsigned work.
    await db.one("TRUNCATE challenges,approvals,service_nonces,panel_sessions");
    await db.one(
      "UPDATE signing_attempts SET result='interrupted' WHERE result='pending'",
    );
    await db.one("DELETE FROM panel_factors WHERE confirmed_at IS NULL");
    await db.one(
      "UPDATE operators SET enroll_until=NULL,otp_enroll_until=NULL WHERE role='owner'",
    );
    const { paused } = await db.one(`WITH paused AS (
      UPDATE operators SET enabled=false,enroll_until=NULL,otp_enroll_until=NULL
      WHERE role<>'owner' AND enabled RETURNING subject
    ), logged AS (
      INSERT INTO panel_access_log(subject,action)
      SELECT subject,'recovery_hold' FROM paused RETURNING id
    ) SELECT count(*)::int AS paused FROM logged`);
    result.pausedOperators = paused;
    await db.one("UPDATE grants SET state='cancelled' WHERE state='reserved'");
    await db.one(
      "UPDATE invitations SET expires_at=least(expires_at,now()) WHERE consumed_at IS NULL",
    );
    await db.one("INSERT INTO recovery_gate(ready) VALUES(true)");
    return result;
  });
}
