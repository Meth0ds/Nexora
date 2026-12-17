import { z } from "zod";
import { operator } from "./admin.mjs";
import { transaction, once, requireThat } from "./db.mjs";

const role = z.enum(["manager", "support", "auditor"]);
const base = {
  kind: z.literal("operator"),
  op: z.uuid(),
  target: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^\s\p{C}]+$/u),
  reason: z.string().trim().min(3).max(240),
};
const revision = z.int().positive();
const command = z.discriminatedUnion("action", [
  z.strictObject({ ...base, action: z.literal("create"), role }),
  z.strictObject({ ...base, action: z.literal("role"), revision, role }),
  ...["disable", "enable", "openOtp", "openKey"].map((action) =>
    z.strictObject({ ...base, action: z.literal(action), revision }),
  ),
]);
const filter = z.strictObject({
  q: z.string().trim().max(256).default(""),
  page: z.int().min(0).max(100000).default(0),
});
export function listOperators(pool, subject, input) {
  const parsed = filter.safeParse(input);
  requireThat(parsed.success);
  return transaction(pool, async (db) => {
    requireThat((await operator(db, subject)) === "owner", "forbidden");
    const rows = await db.rows(
      `SELECT o.subject,o.role,o.enabled,o.revision,
   f.confirmed_at IS NOT NULL AS enrolled,
   CASE WHEN o.otp_enroll_until>now() THEN o.otp_enroll_until END AS otp_until,
   CASE WHEN o.enroll_until>now() THEN o.enroll_until END AS key_until,
   (SELECT count(*)::int FROM authenticators a WHERE a.subject=o.subject) AS keys,
   (SELECT max(occurred_at) FROM panel_access_log a WHERE a.subject=o.subject AND action='login') AS last_login
   FROM operators o LEFT JOIN panel_factors f ON o.subject=f.subject
   WHERE strpos(lower(o.subject),lower($1))>0 ORDER BY o.subject LIMIT 21 OFFSET $2`,
      parsed.data.q,
      parsed.data.page * 20,
    );
    return { items: rows.slice(0, 20), more: rows.length > 20 };
  });
}

export function changeOperator(pool, subject, input, authorize) {
  const parsed = command.safeParse(input);
  requireThat(parsed.success);
  const c = parsed.data;
  requireThat(c.target !== subject, "forbidden");
  return transaction(pool, async (db) => {
    requireThat((await operator(db, subject)) === "owner", "forbidden");
    await authorize?.(db);
    return once(db, "operator:" + subject, c.op, c, async () => {
      const before = await db.one(
        "SELECT role,enabled,revision FROM operators WHERE subject=$1 FOR UPDATE",
        c.target,
      );
      requireThat(before?.role !== "owner", "forbidden");
      let after;
      const fields = " RETURNING role,enabled,revision";
      if (c.action === "create") {
        requireThat(!before, "stale");
        after = await db.one(
          "INSERT INTO operators(subject,role) VALUES($1,$2) ON CONFLICT DO NOTHING" +
            fields,
          c.target,
          c.role,
        );
      } else {
        requireThat(before && before.revision === c.revision, "stale");
        switch (c.action) {
          case "role":
            requireThat(before.role !== c.role);
            after = await db.one(
              "UPDATE operators SET role=$2 WHERE subject=$1" + fields,
              c.target,
              c.role,
            );
            break;
          case "disable":
          case "enable": {
            const enabled = c.action === "enable";
            requireThat(before.enabled !== enabled);
            after = await db.one(
              "UPDATE operators SET enabled=$2 WHERE subject=$1" + fields,
              c.target,
              enabled,
            );
            break;
          }
          case "openOtp":
            after = await db.one(
              `UPDATE operators SET otp_enroll_until=clock_timestamp()+interval '10 minutes'
 WHERE subject=$1 AND enabled AND (otp_enroll_until IS NULL OR otp_enroll_until<=now())
 AND NOT EXISTS(SELECT 1 FROM panel_factors WHERE subject=$1 AND confirmed_at IS NOT NULL)` +
                fields,
              c.target,
            );
            break;
          case "openKey":
            after = await db.one(
              `UPDATE operators SET enroll_until=clock_timestamp()+interval '5 minutes'
 WHERE subject=$1 AND enabled AND role='manager' AND (enroll_until IS NULL OR enroll_until<=now())
 AND EXISTS(SELECT 1 FROM panel_factors WHERE subject=$1 AND confirmed_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM authenticators WHERE subject=$1)` + fields,
              c.target,
            );
            break;
        }
      }
      requireThat(after, "stale");
      await db.one(
        "INSERT INTO panel_access_log(subject,action,operator_change) VALUES($1,$2,$3)",
        subject,
        "operator_" + c.action,
        { target: c.target, before: before ?? null, after, reason: c.reason },
      );
      return { revision: after.revision };
    });
  });
}
