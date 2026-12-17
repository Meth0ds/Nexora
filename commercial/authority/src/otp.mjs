import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
} from "node:crypto";
import { TOTP, Secret } from "otpauth";
import QRCode from "qrcode";
import { transaction, requireThat } from "./db.mjs";
const digest = (token) => createHash("sha256").update(token).digest();
const validSession = (token) => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
const currentSession = "s.subject=$1 AND s.digest=$2 AND s.expires_at>clock_timestamp() AND s.idle_until>clock_timestamp()";

// Invoke after checking and locking the operator. Hold the session for the
// transaction so logout and session replacement serialize with the change.
export async function requirePanelSession(db, subject, token) {
  requireThat(validSession(token), "otp_required");
  const session = await db.one(
    "SELECT 1 FROM panel_sessions s WHERE " + currentSession + " FOR SHARE",
    subject,
    digest(token),
  );
  requireThat(session, "otp_required");
}

const event = (db, subject, action) =>
  db.one(
    "INSERT INTO panel_access_log(subject,action) VALUES($1,$2)",
    subject,
    action,
  );
function encrypt(key, subject, data) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(subject));
  return Buffer.concat([
    iv,
    cipher.update(data),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}
function decrypt(key, subject, bytes) {
  const dec = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  dec.setAAD(Buffer.from(subject));
  dec.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([dec.update(bytes.subarray(12, -16)), dec.final()]);
}
function totp(subject, bytes) {
  return new TOTP({
    issuer: "Nexora",
    label: "Panel " + digest(subject).toString("hex").slice(0, 8),
    digits: 6,
    period: 30,
    algorithm: "SHA1",
    secret: Secret.fromBase32(bytes.toString("ascii")),
  });
}
export function panelOtp(pool, key) {
  requireThat(Buffer.isBuffer(key) && key.length === 32, "invalid_otp_key");
  async function subjectLock(db, subject) {
    const operator = await db.one(
      "SELECT otp_enroll_until>clock_timestamp() AS allowed FROM operators WHERE subject=$1 AND enabled FOR UPDATE",
      subject,
    );
    requireThat(operator, "forbidden");
    return operator;
  }
  async function start(subject) {
    return transaction(pool, async (db) => {
      const op = await subjectLock(db, subject);
      requireThat(op.allowed, "enrollment_closed");
      const factor = await db.one(
        "SELECT confirmed_at,locked_until>clock_timestamp() AS locked,setup_until>clock_timestamp() AS pending FROM panel_factors WHERE subject=$1",
        subject,
      );
      requireThat(!factor?.confirmed_at, "enrollment_closed");
      requireThat(!factor?.locked, "otp_locked");
      requireThat(!factor?.pending, "setup_pending");
      const bytes = Buffer.from(new Secret({ size: 20 }).base32);
      await db.one(
        `INSERT INTO panel_factors(subject,sealed,setup_until)
 VALUES($1,$2,clock_timestamp()+interval '5 minutes')
 ON CONFLICT(subject) DO UPDATE SET sealed=excluded.sealed,setup_until=excluded.setup_until`,
        subject,
        encrypt(key, subject, bytes),
      );
      await event(db, subject, "setup_started");
      // Only the enrollment response receives the pairing image. No external QR service.
      return {
        image: await QRCode.toDataURL(totp(subject, bytes).toString(), {
          width: 280,
          margin: 4,
        }),
      };
    });
  }
  async function verify(subject, code) {
    const result = await transaction(pool, async (db) => {
      const op = await subjectLock(db, subject);
      const f = await db.one(
        `SELECT *,setup_until>clock_timestamp() AS pending,locked_until>clock_timestamp() AS locked,
 floor(extract(epoch from clock_timestamp())*1000)::bigint AS ms FROM panel_factors WHERE subject=$1 FOR UPDATE`,
        subject,
      );
      requireThat(
        f && (f.confirmed_at || (f.pending && op.allowed)),
        "enrollment_closed",
      );
      requireThat(!f.locked, "otp_locked");
      const time = Number(f.ms);
      const delta =
        typeof code === "string" && /^\d{6}$/.test(code)
          ? totp(subject, decrypt(key, subject, f.sealed)).validate({
              token: code,
              timestamp: time,
              window: 1,
            })
          : null;
      const step = Math.floor(time / 30000) + (delta ?? 0);
      if (delta === null || step <= Number(f.last_step)) {
        // Commit failed attempts independently of the HTTP rejection.
        const locked = f.failures >= 4;
        await db.one(
          "UPDATE panel_factors SET failures=$2,locked_until=CASE WHEN $3 THEN clock_timestamp()+interval '15 minutes' ELSE NULL END WHERE subject=$1",
          subject,
          locked ? 0 : f.failures + 1,
          locked,
        );
        await event(db, subject, locked ? "locked" : "rejected");
        return { error: locked ? "otp_locked" : "otp_invalid" };
      }
      if (!f.confirmed_at) {
        await db.one(
          "UPDATE operators SET otp_enroll_until=NULL WHERE subject=$1",
          subject,
        );
        await event(db, subject, "enrolled");
      }
      await db.one(
        "UPDATE panel_factors SET confirmed_at=coalesce(confirmed_at,clock_timestamp()),last_step=$2,failures=0,locked_until=NULL WHERE subject=$1",
        subject,
        step,
      );
      const token = randomBytes(32).toString("base64url");
      await db.one(
        `INSERT INTO panel_sessions(digest,subject,expires_at,idle_until)
 VALUES($1,$2,clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '10 minutes')
 ON CONFLICT(subject) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at,idle_until=excluded.idle_until`,
        digest(token),
        subject,
      );
      await event(db, subject, "login");
      return { token };
    });
    requireThat(!result.error, result.error);
    return result;
  }
  async function session(subject, token, touch = true) {
    if (!validSession(token)) return false;
    const predicate =
      currentSession + " AND EXISTS(SELECT 1 FROM operators o WHERE o.subject=s.subject AND o.enabled)";
    const sql = touch
      ? "UPDATE panel_sessions s SET idle_until=clock_timestamp()+interval '10 minutes' WHERE " +
        predicate +
        " RETURNING 1"
      : "SELECT 1 FROM panel_sessions s WHERE " + predicate;
    return (await pool.query(sql, [subject, digest(token)])).rowCount === 1;
  }
  async function state(subject, token) {
    const {
      rows: [op],
    } = await pool.query(
      "SELECT o.otp_enroll_until>clock_timestamp() AS allowed,f.confirmed_at FROM operators o LEFT JOIN panel_factors f ON o.subject=f.subject WHERE o.subject=$1 AND o.enabled",
      [subject],
    );
    requireThat(op, "forbidden");
    return {
      authenticated: await session(subject, token, false),
      enrolled: !!op.confirmed_at,
      canEnroll: !!op.allowed && !op.confirmed_at,
    };
  }
  async function logout(subject, token) {
    await transaction(pool, async (db) => {
      if (
        token &&
        (await db.one(
          "DELETE FROM panel_sessions WHERE subject=$1 AND digest=$2 RETURNING 1",
          subject,
          digest(token),
        ))
      )
        await event(db, subject, "logout");
    });
    return { authenticated: false };
  }
  return { start, verify, session, state, logout };
}
