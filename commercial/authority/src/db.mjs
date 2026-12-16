import { createHash } from "node:crypto";

export class Rejection extends Error {}
export function requireThat(ok, code = "invalid") {
  if (!ok) throw new Rejection(code);
}
export async function transaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const rows = async (text, ...args) => (await client.query(text, args)).rows;
    const one = async (...args) => (await rows(...args))[0];
    const result = await fn({ rows, one });
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function once(db, actor, id, body, execute) {
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(body))
    .digest("hex");
  await db.one(
    "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    actor + ":" + id,
  );
  const prior = await db.one(
    "SELECT * FROM operations WHERE actor=$1 AND id=$2",
    actor,
    id,
  );
  if (prior) {
    requireThat(prior.fingerprint === fingerprint, "operation_conflict");
    return prior.result;
  }
  const result = await execute();
  await db.one(
    "INSERT INTO operations(actor,id,fingerprint,result) VALUES ($1,$2,$3,$4)",
    actor,
    id,
    fingerprint,
    result,
  );
  return result;
}

export async function audit(db, id, actor, action, details, reason = null) {
  await db.one(
    `WITH event AS (INSERT INTO events(license_id,actor,action,details,reason)
 VALUES ($1,$2,$3,$4,$5) RETURNING id)
 INSERT INTO outbox(event_id) SELECT id FROM event`,
    id,
    actor,
    action,
    details,
    reason,
  );
}

// All allocations, retirements and final deliveries lock the parent first.
export async function lockLicense(db, id) {
  const license = await db.one(
    "SELECT * FROM licenses WHERE id=$1 FOR UPDATE",
    id,
  );
  requireThat(license, "unavailable");
  const expired = await db.rows(
    `UPDATE bindings SET state='retired' WHERE license_id=$1 AND
 ((state='retiring' AND held_until<=clock_timestamp()) OR
 (state='pending' AND created_at<=clock_timestamp()-interval '24 hours')) RETURNING id`,
    id,
  );
  if (expired.length) {
    await audit(db, id, "system", "released", {
      bindings: expired.map((b) => b.id),
    });
  }
  const { used } = await db.one(
    "SELECT count(*)::int AS used FROM bindings WHERE license_id=$1 AND state IN ('active','retiring')",
    id,
  );
  if (license.target_seats && used <= license.target_seats) {
    await audit(db, id, "system", "resize_applied", {
      from: license.seats,
      to: license.target_seats,
    });
    Object.assign(
      license,
      await db.one(
        "UPDATE licenses SET seats=target_seats,target_seats=NULL,revision=revision+1 WHERE id=$1 RETURNING *",
        id,
      ),
    );
  }
  return { ...license, used };
}
export async function usable(db, l) {
  requireThat(
    l.state === "active" &&
      (!l.expires_at ||
        (
          await db.one(
            "SELECT clock_timestamp()<$1::timestamptz AS valid",
            l.expires_at,
          )
        ).valid),
    "unavailable",
  );
}
export function space(l) {
  requireThat(l.used < (l.target_seats ?? l.seats), "capacity");
}

// Called under the parent lock. A reduction takes effect when the number
// of remaining reservations fits the target, not always at the last expiry.
export async function effectiveAt(db, id, target) {
  if (!target) return null;
  const row = await db.one(
    `WITH occupied AS (
  SELECT state,held_until FROM bindings WHERE license_id=$1
  AND (state='active' OR (state='retiring' AND held_until>clock_timestamp()))
 )
 SELECT held_until FROM occupied WHERE state='retiring'
 ORDER BY held_until OFFSET (SELECT greatest(count(*)-$2::integer-1,0) FROM occupied)
 LIMIT 1`,
    id,
    target,
  );
  return row?.held_until ?? null;
}
