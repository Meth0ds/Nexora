import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { createHash } from "node:crypto";
import { requireThat, transaction } from "./db.mjs";
import { operator } from "./admin.mjs";
import { requirePanelSession } from "./otp.mjs";

const fingerprint = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Each ceremony is bound to the exact command and the authenticated Site user.
export function approvals(pool, origin) {
  const rpID = new URL(origin).hostname;
  requireThat(
    origin.startsWith("https://") && new URL(origin).origin === origin,
  );
  const policy = {
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
  };
  async function lock(db, subject) {
    const row = await db.one(
      "SELECT role,enroll_until>clock_timestamp() AS allowed FROM operators WHERE subject=$1 AND enabled FOR UPDATE",
      subject,
    );
    requireThat(["owner", "manager"].includes(row?.role), "forbidden");
    return row;
  }
  async function list(db, subject) {
    return db.rows(
      "SELECT id,created_at FROM authenticators WHERE subject=$1 ORDER BY created_at,id",
      subject,
    );
  }
  async function keys(subject) {
    return transaction(pool, async (db) => {
      requireThat(
        ["owner", "manager"].includes(await operator(db, subject)),
        "forbidden",
      );
      const rows = await list(db, subject);
      return rows.map((k) => ({
        ref: fingerprint(k.id),
        created_at: k.created_at,
      }));
    });
  }
  async function challenge(db, subject, command, session, options) {
    const { id } = await db.one(
      "INSERT INTO approvals(subject,command,challenge,expires_at) VALUES($1,$2,$3,now()+interval '2 minutes') RETURNING id",
      subject,
      fingerprint([session, command]),
      options.challenge,
    );
    return { id, options };
  }
  function register(db, subject, kind, session, rows) {
    return generateRegistrationOptions({
      rpName: "Nexora",
      rpID,
      userID: Buffer.from(fingerprint(subject), "hex"),
      userName: subject,
      authenticatorSelection: { userVerification: "required" },
      excludeCredentials: rows.map(({ id }) => ({ id })),
    }).then((options) => challenge(db, subject, { kind }, session, options));
  }
  async function prepare(subject, command, session) {
    requireThat(
      session && command?.kind && command.kind !== "enrollBackup",
      "forbidden",
    );
    return transaction(pool, async (db) => {
      const op = await lock(db, subject);
      await requirePanelSession(db, subject, session);
      const rows = await list(db, subject);
      if (command.kind === "operator")
        requireThat(op.role === "owner", "forbidden");
      if (command.kind === "enroll") {
        requireThat(op.allowed && !rows.length, "forbidden");
        return register(db, subject, "enroll", session, rows);
      }
      requireThat(rows.length, "enrollment_required");
      if (command.kind === "backup") requireThat(rows.length < 5, "key_limit");
      const allowed =
        command.kind === "removeKey"
          ? rows.filter((k) => fingerprint(k.id) !== command.ref)
          : rows;
      if (command.kind === "removeKey")
        requireThat(
          allowed.length && allowed.length === rows.length - 1,
          "key_changed",
        );
      return challenge(
        db,
        subject,
        command,
        session,
        await generateAuthenticationOptions({
          rpID,
          userVerification: "required",
          allowCredentials: allowed.map(({ id }) => ({ id })),
        }),
      );
    });
  }
  async function confirm(subject, command, proof, session) {
    requireThat(session && proof?.id && proof?.response?.id, "forbidden");
    const result = await transaction(pool, async (db) => {
      const op = await lock(db, subject);
      await requirePanelSession(db, subject, session);
      const item = await db.one(
        "DELETE FROM approvals WHERE id=$1 AND subject=$2 AND command=$3 AND expires_at>clock_timestamp() RETURNING challenge",
        proof.id,
        subject,
        fingerprint([session, command]),
      );
      requireThat(item, "forbidden");
      await db.one("SAVEPOINT verify_key");
      try {
        return await verifyKey(db, op, item, subject, command, proof, session);
      } catch (error) {
        // Consume a matched challenge even if verification fails. Roll back any key changes.
        await db.one("ROLLBACK TO SAVEPOINT verify_key");
        return { error };
      }
    });
    if (result.error) throw result.error;
    return result;
  }
  async function verifyKey(db, op, item, subject, command, proof, session) {
    const args = {
      ...policy,
      response: proof.response,
      expectedChallenge: item.challenge,
    };
    const rows = await list(db, subject);
    let action;
    if (["enroll", "enrollBackup"].includes(command.kind)) {
      const initial = command.kind === "enroll";
      requireThat(
        initial
          ? op.allowed && !rows.length
          : rows.length > 0 && rows.length < 5,
        "key_changed",
      );
      const result = await verifyRegistrationResponse(args);
      requireThat(result.verified, "forbidden");
      const { credential } = result.registrationInfo;
      await db.one(
        "UPDATE operators SET enroll_until=NULL WHERE subject=$1",
        subject,
      );
      await db.one(
        "INSERT INTO authenticators(id,subject,public_key,counter) VALUES($1,$2,$3,$4)",
        credential.id,
        subject,
        Buffer.from(credential.publicKey),
        credential.counter,
      );
      action = initial ? "key_enrolled" : "backup_enrolled";
    } else {
      const key = await db.one(
        "SELECT * FROM authenticators WHERE subject=$1 AND id=$2 FOR UPDATE",
        subject,
        proof.response.id,
      );
      requireThat(key, "forbidden");
      const result = await verifyAuthenticationResponse({
        ...args,
        credential: {
          id: key.id,
          publicKey: new Uint8Array(key.public_key),
          counter: Number(key.counter),
        },
      });
      requireThat(result.verified, "forbidden");
      await db.one(
        "UPDATE authenticators SET counter=$2 WHERE id=$1",
        key.id,
        result.authenticationInfo.newCounter,
      );

      if (command.kind === "backup") {
        requireThat(rows.length < 5, "key_limit");
        return {
          registration: await register(
            db,
            subject,
            "enrollBackup",
            session,
            rows,
          ),
        };
      }
      if (command.kind !== "removeKey") return true;
      const target = rows.find((k) => fingerprint(k.id) === command.ref);
      requireThat(
        target && target.id !== key.id && rows.length > 1,
        "key_changed",
      );
      await db.one(
        "DELETE FROM authenticators WHERE subject=$1 AND id=$2",
        subject,
        target.id,
      );
      action = "key_removed";
    }
    await db.one("DELETE FROM approvals WHERE subject=$1", subject);
    await db.one(
      "INSERT INTO panel_access_log(subject,action) VALUES($1,$2)",
      subject,
      action,
    );
    return true;
  }
  return { prepare, confirm, keys };
}
