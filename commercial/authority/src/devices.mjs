import { createHash, randomUUID, createPublicKey, verify } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { monitoredSign, version } from "./monitoring.mjs";
import { budget } from "./limits.mjs";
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
import { digest, retire } from "./admin.mjs";

const point = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const key = z.strictObject({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: point,
  y: point,
});
const request = z.discriminatedUnion("intent", [
  z.strictObject({
    intent: z.literal("register"),
    op: z.uuid(),
    key,
    code: z.string().regex(/^[\w-]{27}$/),
    alias: z.string().trim().min(1).max(64),
    platform: z.enum(["macos", "windows"]),
  }),
  ...["status", "renew", "release"].map((intent) =>
    z.strictObject({
      intent: z.literal(intent),
      version: version.optional(),
      op: z.uuid(),
      key,
      binding: z.uuid(),
    }),
  ),
]);
const proof = z.strictObject({
  challenge: z.uuid(),
  signature: z.string().regex(/^[\w-]{86}$/),
  request,
});
function parse(schema, data) {
  const result = schema.safeParse(data);
  requireThat(result.success);
  return result.data;
}
function canonicalKey(jwk) {
  try {
    const key = createPublicKey({ format: "jwk", key: jwk });
    const canonical = key.export({ format: "jwk" });
    requireThat(canonical.x === jwk.x && canonical.y === jwk.y);
    return key;
  } catch {
    requireThat(false);
  }
}
export function devices({
  pool, secret, sign, environment, directory, directoryExpiresAt = Infinity,
}) {
  requireThat(
    ["test", "staging", "production"].includes(environment) &&
      secret?.length >= 32 &&
      typeof sign === "function",
  );
  const ingress = budget({ burst: 300, perMinute: 6000, maxSubjects: 2 });
  const registration = budget({ burst: 12, perMinute: 10, maxSubjects: 20000 });
  const issuance = budget({ burst: 10, perMinute: 4, maxSubjects: 20000 });
  const audience = "nexora.cashbook." + environment;
  function requireCurrentDirectory(intent) {
    if (intent !== "release" && Date.now() >= directoryExpiresAt * 1000)
      throw Error("Signing directory expired");
  }
  function message(id, target) {
    return "nexora-device-v1." + audience + "." + id + "." + target;
  }
  const hash = (r) =>
    createHash("sha256")
      .update(
        JSON.stringify(r, [...Object.keys(r), ...Object.keys(r.key)].sort()),
      )
      .digest("base64url");
  async function challenge(input) {
    ingress("challenge");
    const r = parse(request, input);
    requireCurrentDirectory(r.intent);
    canonicalKey(r.key);
    const target = hash(r);
    const thumb = await calculateJwkThumbprint(r.key);
    if (r.intent === "register") registration(thumb);
    const {
      rows: [row],
    } = await pool.query(
      `INSERT INTO challenges(thumbprint,intent,target,expires_at)
 VALUES($1,$2,$3,clock_timestamp()+interval '2 minutes') RETURNING id`,
      [thumb, r.intent, target],
    );
    return { challenge: row.id, message: message(row.id, target) };
  }
  async function prove(input) {
    ingress("prove");
    const { challenge: id, request: r, signature } = parse(proof, input);
    requireCurrentDirectory(r.intent);
    const thumb = await calculateJwkThumbprint(r.key);
    const target = hash(r);
    const actor = "device:" + thumb;
    requireThat(
      verify(
        "sha256",
        Buffer.from(message(id, target)),
        { key: canonicalKey(r.key), dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
      ),
      "unavailable",
    );
    // A valid proof is one-use even when the subsequent business operation fails.
    await transaction(pool, async (db) => {
      requireThat(
        await db.one(
          "DELETE FROM challenges WHERE id=$1 AND thumbprint=$2 AND target=$3 AND expires_at>clock_timestamp() RETURNING id",
          id,
          thumb,
          target,
        ),
        "unavailable",
      );
    });
    if (r.intent === "renew" || r.intent === "status") issuance(thumb);
    const result = await transaction(pool, async (db) => {
      return once(db, actor, r.op, { target }, async () => {
        if (r.intent === "register") {
          const h = digest(secret, r.code);
          const invite = await db.one(
            "SELECT license_id FROM invitations WHERE digest=$1",
            h,
          );
          requireThat(invite, "unavailable");
          const l = await lockLicense(db, invite.license_id);
          await usable(db, l);
          requireThat(
            await db.one(
              "UPDATE invitations SET consumed_at=clock_timestamp() WHERE digest=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING digest",
              h,
            ),
            "unavailable",
          );
          if (!l.manual) space(l);
          const b = await db.one(
            `INSERT INTO bindings(license_id,thumbprint,alias,platform,state,last_seen)
 VALUES($1,$2,$3,$4,$5,clock_timestamp()) ON CONFLICT DO NOTHING RETURNING id,state`,
            l.id,
            thumb,
            r.alias,
            r.platform,
            l.manual ? "pending" : "active",
          );
          requireThat(b, "unavailable");
          await db.one(
            "UPDATE licenses SET revision=revision+1 WHERE id=$1",
            l.id,
          );
          await audit(db, l.id, actor, "register", b);
          return { binding: b.id, state: b.state, licenseId: l.id };
        }
        const found = await db.one(
          "SELECT license_id FROM bindings WHERE id=$1 AND thumbprint=$2",
          r.binding,
          thumb,
        );
        requireThat(found, "unavailable");
        const l = await lockLicense(db, found.license_id);
        const b = await db.one(
          "UPDATE bindings SET last_seen=clock_timestamp() WHERE id=$1 AND thumbprint=$2 RETURNING *",
          r.binding,
          thumb,
        );
        requireThat(b, "unavailable");
        if (r.intent === "release") {
          const retired = await retire(db, l.id, r.binding);
          await db.one(
            "UPDATE licenses SET revision=revision+1 WHERE id=$1",
            l.id,
          );
          await audit(db, l.id, actor, "release", retired);
          return {
            ...retired,
            reservedUntil:
              retired.state === "retiring"
                ? Math.ceil(retired.held_until.getTime() / 1000)
                : null,
          };
        }
        const { now } = await db.one(
          "SELECT floor(extract(epoch from clock_timestamp()))::bigint::text AS now",
        );
        const iat = Number(now);
        const licenseExpiresAt = l.expires_at
          ? Math.floor(l.expires_at.getTime() / 1000)
          : Infinity;
        if (r.intent === "status")
          return {
            binding: b.id,
            iss: "nexora-authority",
            aud: audience,
            sub: l.id,
            operation: r.op,
            thumbprint: thumb,
            seats: l.seats,
            used: l.used,
            targetSeats: l.target_seats,
            reductionAt: l.target_seats
              ? Math.ceil(
                  (await effectiveAt(db, l.id, l.target_seats))?.getTime() /
                    1000,
                ) || null
              : null,
            reservedUntil:
              b.state === "retiring"
                ? Math.ceil(b.held_until.getTime() / 1000)
                : null,
            ends: l.expires_at ? licenseExpiresAt : null,
            license: l.state,
            device: b.state,
            generation: l.generation,
            expired: licenseExpiresAt <= iat,
            serverTime: iat,
          };
        await usable(db, l);
        const exp = Math.min(iat + l.offline_hours * 3600, licenseExpiresAt, directoryExpiresAt);
        requireThat(b.state === "active" && exp > iat, "unavailable");
        const claims = {
          iss: "nexora-authority",
          aud: audience,
          sub: l.id,
          device: b.id,
          cnf: { jkt: thumb },
          generation: l.generation,
          jti: randomUUID(),
          v: 1,
          rights: ["edit"],
          iat,
          nbf: iat,
          exp,
          refresh: Math.min(
            exp,
            iat + (l.offline_hours === 24 ? 4 : 12) * 3600,
          ),
        };
        await db.one(
          "INSERT INTO grants(id,binding_id,generation,claims,expires_at) VALUES($1,$2,$3,$4,to_timestamp($5))",
          claims.jti,
          b.id,
          l.generation,
          claims,
          exp,
        );
        return { grant: claims.jti, license: l.id };
      });
    });
    if (r.intent === "status")
      return {
        status: await monitoredSign(pool, sign, r, result, "nexora-status+jwt"),
        directory,
      };
    if (!result.grant) return result;
    // Signing is external. No database lock is held during the KMS call.
    const {
      rows: [reservation],
    } = await pool.query("SELECT claims,token,state FROM grants WHERE id=$1", [
      result.grant,
    ]);
    requireThat(
      reservation && reservation.state !== "cancelled",
      "unavailable",
    );
    const token =
      reservation.token ??
      (await monitoredSign(pool, sign, r, reservation.claims));
    const delivered = await transaction(pool, async (db) => {
      const l = await lockLicense(db, result.license);
      const g = await db.one(
        `SELECT g.*,b.state AS device_state FROM grants g JOIN bindings b ON b.id=g.binding_id
 WHERE g.id=$1 AND b.thumbprint=$2 AND g.expires_at>clock_timestamp() FOR UPDATE OF g`,
        result.grant,
        thumb,
      );
      if (
        !g ||
        l.state !== "active" ||
        g.generation !== l.generation ||
        g.device_state !== "active" ||
        g.state === "cancelled" ||
        (l.expires_at && g.expires_at > l.expires_at) ||
        g.expires_at.getTime() / 1000 > directoryExpiresAt
      ) {
        await db.one(
          "UPDATE grants SET state='cancelled' WHERE id=$1 AND state='reserved'",
          result.grant,
        );
        return null;
      }
      if (g.token) return g.token;
      await db.one(
        "UPDATE grants SET state='issued',token=$2 WHERE id=$1",
        result.grant,
        token,
      );
      await db.one(
        "UPDATE bindings SET held_until=greatest(held_until,$2) WHERE id=$1",
        g.binding_id,
        g.expires_at,
      );
      await audit(db, l.id, actor, "issued", {
        grant: g.id,
        binding: g.binding_id,
        expires: g.expires_at,
      });
      return token;
    });
    requireThat(delivered, "unavailable");
    return { token: delivered };
  }
  return { challenge, prove };
}
