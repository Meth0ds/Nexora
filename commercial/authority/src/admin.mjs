import { randomBytes, createHmac } from "node:crypto";
import { z } from "zod";
import {
  transaction,
  once,
  requireThat,
  lockLicense,
  effectiveAt,
  audit,
  usable,
  space,
} from "./db.mjs";
const seats = z.int().min(1).max(10000);
const end = z.iso.datetime().nullable();
const policy = {
  hours: z.union([z.literal(24), z.literal(72), z.literal(168)]),
  manual: z.boolean(),
};
const base = { op: z.uuid(), reason: z.string().trim().min(3).max(240) };
const change = { ...base, id: z.uuid(), revision: z.int().positive() };
const action = (kind, fields = {}) =>
  z.strictObject({ ...change, kind: z.literal(kind), ...fields });
const schema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base,
    kind: z.literal("issue"),
    customer: z.string().trim().min(1).max(100),
    seats,
    end,
    ...policy,
  }),
  action("policy", policy),
  action("invite"),
  action("cancelInvites"),
  action("suspend"),
  action("resume"),
  action("revoke"),
  action("renew", { end }),
  action("resize", { seats, retire: z.array(z.uuid()).max(10000).default([]) }),
  ...["approve", "retire", "reject"].map((name) =>
    action(name, { binding: z.uuid() }),
  ),
]);
export function digest(secret, code) {
  return createHmac("sha256", secret).update(code).digest();
}
export async function operator(db, subject) {
  const user = await db.one(
    "SELECT role FROM operators WHERE subject=$1 AND enabled FOR SHARE",
    subject,
  );
  requireThat(user, "forbidden");
  return user.role;
}
export async function retire(db, license, id) {
  const b = await db.one(
    `UPDATE bindings SET state=CASE WHEN held_until>clock_timestamp() THEN 'retiring' ELSE 'retired' END
 WHERE license_id=$1 AND id=$2 AND state='active' RETURNING id,state,held_until`,
    license,
    id,
  );
  requireThat(b, "binding_changed");
  return b;
}
export function administration(pool, secret) {
  requireThat(Buffer.isBuffer(secret) && secret.length >= 32);
  return async (subject, input, authorize) => {
    const parsed = schema.safeParse(input);
    requireThat(parsed.success);
    const c = parsed.data;
    const actor = "operator:" + subject;
    let invitation;
    const result = await transaction(pool, async (db) => {
      const role = await operator(db, subject);
      await authorize?.(db);
      requireThat(
        role === "owner" ||
          (role === "manager" &&
            [
              "issue",
              "invite",
              "cancelInvites",
              "approve",
              "reject",
              "renew",
              "resize",
            ].includes(c.kind) &&
            (c.seats ?? 0) <= 25 &&
            c.hours !== 168 &&
            c.end !== null),
        "forbidden",
      );
      return once(db, actor, c.op, c, async () => {
        const { reason, op, ...details } = c;
        if (c.kind === "issue") {
          const row = await db.one(
            `INSERT INTO licenses(customer,seats,expires_at,offline_hours,manual)
 VALUES($1,$2,$3,$4,$5) RETURNING *`,
            c.customer,
            c.seats,
            c.end,
            c.hours,
            c.manual,
          );
          await usable(db, row);
          await audit(db, row.id, actor, c.kind, details, reason);
          return { id: row.id, revision: row.revision };
        }
        const l = await lockLicense(db, c.id);
        requireThat(l.revision === c.revision, "stale");
        requireThat(l.state !== "revoked", "revoked");
        requireThat(
          role === "owner" || (l.seats <= 25 && l.offline_hours !== 168),
          "forbidden",
        );
        details.before = {
          state: l.state,
          seats: l.seats,
          end: l.expires_at,
          target: l.target_seats,
          hours: l.offline_hours,
          manual: l.manual,
        };
        if (
          ![
            "revoke",
            "resume",
            "suspend",
            "retire",
            "reject",
            "renew",
            "cancelInvites",
          ].includes(c.kind)
        )
          await usable(db, l);
        switch (c.kind) {
          case "policy": {
            requireThat(c.manual !== l.manual || c.hours !== l.offline_hours);
            if (l.manual && !c.manual) {
              const { count } = await db.one(
                `WITH cancelled AS (
                DELETE FROM invitations WHERE license_id=$1 AND consumed_at IS NULL
                RETURNING expires_at
              ) SELECT count(*)::int AS count FROM cancelled WHERE expires_at>now()`,
                l.id,
              );
              details.cancelled = count;
            }
            if (c.hours !== l.offline_hours) l.generation++;
            l.offline_hours = c.hours;
            l.manual = c.manual;
            break;
          }
          case "invite": {
            const code = randomBytes(20).toString("base64url");
            await db.one(
              "INSERT INTO invitations VALUES($1,$2,clock_timestamp()+interval '24 hours',NULL)",
              digest(secret, code),
              l.id,
            );
            invitation = code;
            break;
          }
          case "cancelInvites":
            await db.one(
              "DELETE FROM invitations WHERE license_id=$1 AND consumed_at IS NULL",
              l.id,
            );
            break;
          case "approve":
            space(l);
            requireThat(
              await db.one(
                "UPDATE bindings SET state='active' WHERE license_id=$1 AND id=$2 AND state='pending' RETURNING id",
                l.id,
                c.binding,
              ),
              "binding_changed",
            );
            break;
          case "reject":
            requireThat(
              await db.one(
                "UPDATE bindings SET state='retired' WHERE license_id=$1 AND id=$2 AND state='pending' RETURNING id",
                l.id,
                c.binding,
              ),
              "binding_changed",
            );
            break;
          case "retire":
            details.retirement = await retire(db, l.id, c.binding);
            break;
          case "resize": {
            requireThat(
              role === "owner" || (c.seats >= l.seats && !l.target_seats),
              "forbidden",
            );
            const { active } = await db.one(
              "SELECT count(*)::int AS active FROM bindings WHERE license_id=$1 AND state='active'",
              l.id,
            );
            requireThat(
              c.retire.length === Math.max(0, active - c.seats),
              "select_devices",
            );
            details.retirements = [];
            for (const id of c.retire)
              details.retirements.push(await retire(db, l.id, id));
            const { used } = await db.one(
              "SELECT count(*)::int AS used FROM bindings WHERE license_id=$1 AND state IN ('active','retiring')",
              l.id,
            );
            if (used > c.seats) {
              l.target_seats = c.seats;
              details.effectiveAt = await effectiveAt(db, l.id, c.seats);
            } else {
              l.seats = c.seats;
              l.target_seats = null;
            }
            break;
          }
          case "renew":
            requireThat(c.end === null || Date.parse(c.end) > Date.now());
            requireThat(
              role === "owner" ||
                (l.expires_at &&
                  (!c.end || Date.parse(c.end) > l.expires_at.getTime())),
              "forbidden",
            );
            const previous = l.expires_at?.getTime() ?? Infinity;
            const next = c.end ? Date.parse(c.end) : Infinity;
            requireThat(previous !== next);
            if (next < previous) l.generation++;
            l.expires_at = c.end;
            break;
          case "resume":
            requireThat(l.state === "suspended");
            l.state = "active";
            break;
          case "revoke":
          case "suspend":
            requireThat(l.state === "active" || c.kind === "revoke");
            l.state = c.kind === "revoke" ? "revoked" : "suspended";
            l.generation++;
            await db.one(
              "DELETE FROM invitations WHERE license_id=$1 AND consumed_at IS NULL",
              l.id,
            );
            await db.one(
              "UPDATE bindings SET state='retired' WHERE license_id=$1 AND state='pending'",
              l.id,
            );
            if (c.kind === "revoke")
              await db.one(
                "UPDATE bindings SET state=CASE WHEN held_until>clock_timestamp() THEN 'retiring' ELSE 'retired' END WHERE license_id=$1 AND state='active'",
                l.id,
              );
            break;
        }
        const row = await db.one(
          `UPDATE licenses SET revision=revision+1,state=$2,seats=$3,target_seats=$4,generation=$5,expires_at=$6,offline_hours=$7,manual=$8 WHERE id=$1 RETURNING id,revision`,
          l.id,
          l.state,
          l.seats,
          l.target_seats,
          l.generation,
          l.expires_at,
          l.offline_hours,
          l.manual,
        );
        await audit(
          db,
          l.id,
          actor,
          c.kind,
          { ...details, revision: row.revision },
          reason,
        );
        return row;
      });
    });
    return invitation ? { ...result, invitation } : result;
  };
}
