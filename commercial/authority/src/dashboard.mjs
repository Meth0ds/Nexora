import { transaction, requireThat } from "./db.mjs";
import { operator } from "./admin.mjs";
import { z } from "zod";
export function dashboard(pool, subject, filter = {}) {
  const parsed = z
    .strictObject({
      filter: z
        .enum([
          "total",
          "active",
          "pending",
          "expiring",
          "offline",
          "expired",
          "revoked",
          "suspended",
        ])
        .default("total"),
      q: z.string().trim().max(100).default(""),
      page: z.int().min(0).max(100000).default(0),
      id: z.uuid().optional(),
      before: cursor,
      binding: z.uuid().optional(),
      background: z.boolean().optional(),
      event: z.string().regex(/^[A-Za-z_]{1,48}$/).optional(),
      since: z.iso.datetime().optional(),
      until: z.iso.datetime().optional(),
    })
    .safeParse(filter);
  requireThat(parsed.success);
  const { q, page, id, filter: category, before, binding } = parsed.data;
  requireThat(id || (!before && !binding));
  return transaction(pool, async (db) => {
    await db.one("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const role = await operator(db, subject);
    const keySetup = ["owner", "manager"].includes(role)
      ? await db.one(
          `SELECT EXISTS (SELECT 1 FROM authenticators WHERE subject=o.subject) AS ready,
                  coalesce(o.enroll_until>clock_timestamp(),false) AS window_open
           FROM operators o WHERE o.subject=$1`,
          subject,
        )
      : undefined;
    const stats = await db.one(`SELECT count(*)::int AS total,
 count(*) FILTER(WHERE state='active' AND (expires_at IS NULL OR expires_at>now()))::int AS active,
 count(*) FILTER(WHERE state='active' AND expires_at BETWEEN now() AND now()+interval '30 days')::int AS expiring,
 (SELECT count(*)::int FROM bindings WHERE state='pending' AND created_at>now()-interval '24 hours') AS pending
 FROM licenses`);
    const licenses = await db.rows(
      `SELECT l.*,count(*) OVER()::int AS matches,
 (SELECT count(*)::int FROM bindings WHERE license_id=l.id AND (state='active' OR (state='retiring' AND held_until>now()))) AS used,
 (SELECT count(*)::int FROM bindings WHERE license_id=l.id AND state='pending' AND created_at>now()-interval '24 hours') AS pending
 FROM licenses l WHERE (strpos(lower(customer),lower($1))>0 OR strpos(id::text,lower($1))>0 OR EXISTS
 (SELECT 1 FROM bindings WHERE license_id=l.id AND (strpos(lower(alias),lower($1))>0 OR strpos(id::text,lower($1))>0)))
 AND CASE $3::text
 WHEN 'total' THEN TRUE
 WHEN 'active' THEN state='active' AND (expires_at IS NULL OR expires_at>now())
 WHEN 'expired' THEN state='active' AND expires_at<=now()
 WHEN 'offline' THEN EXISTS (SELECT 1 FROM bindings WHERE license_id=l.id AND state='active' AND held_until BETWEEN now() AND now()+interval '24 hours')
 WHEN 'expiring' THEN state='active' AND expires_at BETWEEN now() AND now()+interval '30 days'
 WHEN 'pending' THEN EXISTS (SELECT 1 FROM bindings WHERE license_id=l.id AND state='pending' AND created_at>now()-interval '24 hours')
 ELSE state=$3 END
 ORDER BY created_at DESC,id LIMIT 30 OFFSET $2`,
      q,
      page * 30,
      category,
    );
    const current = id ?? licenses[0]?.id;
    let detail;
    if (current) {
      const license = await db.one(
        "SELECT * FROM licenses WHERE id=$1",
        current,
      );
      requireThat(license, "unavailable");
      const devices = await db.rows(
        `SELECT id,alias,platform,last_seen,created_at,created_at+interval '24 hours' AS pending_until,held_until,coalesce(held_until>now(),false) AS reserved,
 CASE WHEN (state='retiring' AND held_until<=now()) OR (state='pending' AND created_at<=now()-interval '24 hours') THEN 'retired' ELSE state END AS state
 FROM bindings WHERE license_id=$1 ORDER BY created_at DESC`,
        current,
      );
      const events = await db.rows(
        `SELECT id,action,occurred_at,
          CASE WHEN $4 THEN split_part(actor,':',1) ELSE actor END AS actor,
          CASE WHEN NOT $4 THEN reason END AS reason,
          CASE WHEN $4 THEN jsonb_strip_nulls(jsonb_build_object(
            'binding',details->'binding','expires',details->'expires',
            'seats',details->'seats','hours',details->'hours','manual',details->'manual',
            'before',details->'before','effectiveAt',details->'effectiveAt'
          )) ELSE details END AS details FROM events
          WHERE license_id=$1 AND ($2::bigint IS NULL OR id<$2)
          AND ($3::text IS NULL OR details->>'binding'=$3
            OR (action IN ('register','release') AND details->>'id'=$3)
            OR details->'bindings' ? $3 OR details->'retire' ? $3)
          AND ($5::text IS NULL OR action=$5)
          AND ($6::timestamptz IS NULL OR occurred_at >= $6)
          AND ($7::timestamptz IS NULL OR occurred_at < $7)
          ORDER BY id DESC LIMIT 26`,
        current,
        before ?? null,
        binding ?? null,
        role === "support",
        parsed.data.event ?? null,
        parsed.data.since ?? null,
        parsed.data.until ?? null,
      );
      detail = {
        license,
        devices,
        events: events.slice(0, 25),
        more: events.length > 25,
      };
    }
    const health = await db.one(`SELECT count(*)::int AS waiting,
 min(e.occurred_at) AS oldest FROM outbox o JOIN events e ON o.event_id=e.id WHERE o.archived_at IS NULL`);
    return {
      role,
      key_setup: keySetup,
      stats,
      licenses,
      detail,
      health,
      environment: process.env.LICENSE_ENV ?? "test",
    };
  });
}

const cursor = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((v) => BigInt(v) <= 9223372036854775807n)
  .optional();
export function accessHistory(pool, subject, filter = {}) {
  const parsed = z
    .strictObject({ before: cursor, alerts: z.boolean().default(false) })
    .safeParse(filter);
  requireThat(parsed.success);
  return transaction(pool, async (db) => {
    const role = await operator(db, subject);
    const all = role === "owner" || role === "auditor";
    const events = await db.rows(
      `SELECT id::text AS id,subject,action,occurred_at,CASE WHEN $1::boolean THEN operator_change END AS operator_change
 FROM panel_access_log a WHERE ($1::boolean OR subject=$2)
 AND ($3::bigint IS NULL OR a.id<$3)
 AND (NOT $4 OR action IN ('rejected','locked'))
 ORDER BY a.id DESC LIMIT 26`,
      all,
      subject,
      parsed.data.before ?? null,
      parsed.data.alerts,
    );
    return { all, events: events.slice(0, 25), more: events.length > 25 };
  });
}

// Receipts contain only the actor's current, permitted view of committed work.
// A missing row can still be in flight. Never infer that the command failed.
export function operationHistory(pool, subject, input) {
  const request = z.strictObject({ op: z.uuid().optional() }).safeParse(input);
  requireThat(request.success);
  return transaction(pool, async (db) => {
    const role = await operator(db, subject);
    requireThat(["owner", "manager"].includes(role), "forbidden");
    const items = await db.rows(
      `SELECT id AS op, created_at, result->>'id' AS id,
              (result->>'revision')::int AS revision
       FROM operations
       WHERE actor=$1 AND ($2::uuid IS NULL OR id=$2)
         AND result ? 'revision' AND ($3 OR result ? 'id')
       ORDER BY created_at DESC, id DESC LIMIT 20`,
      "operator:" + subject, request.data.op ?? null, role === "owner",
    );
    return { items };
  });
}
