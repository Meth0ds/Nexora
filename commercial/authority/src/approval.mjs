import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { createHash } from "node:crypto";
import { requireThat, transaction } from "./db.mjs";
import { operator } from "./admin.mjs";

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
  async function prepare(subject, command) {
    return transaction(pool, async (db) => {
      const role = await operator(db, subject);
      requireThat(["owner", "manager"].includes(role), "forbidden");
      const enrolling = command.kind === "enroll";
      const keys = await db.rows(
        "SELECT id FROM authenticators WHERE subject=$1",
        subject,
      );
      let options;
      if (enrolling) {
        requireThat(
          await db.one(
            "SELECT subject FROM operators WHERE subject=$1 AND enroll_until>clock_timestamp()",
            subject,
          ),
          "forbidden",
        );
        options = await generateRegistrationOptions({
          rpName: "Nexora",
          rpID,
          userID: Buffer.from(fingerprint(subject), "hex"),
          userName: subject,
          authenticatorSelection: { userVerification: "required" },
          excludeCredentials: keys,
        });
      } else {
        requireThat(keys.length > 0, "enrollment_required");
        options = await generateAuthenticationOptions({
          rpID,
          userVerification: "required",
          allowCredentials: keys,
        });
      }
      const { id } = await db.one(
        "INSERT INTO approvals(subject,command,challenge,expires_at) VALUES($1,$2,$3,now()+interval '2 minutes') RETURNING id",
        subject,
        fingerprint(command),
        options.challenge,
      );
      return { id, options };
    });
  }
  async function confirm(subject, command, proof) {
    requireThat(proof?.id && proof?.response?.id, "forbidden");
    const {
      rows: [item],
    } = await pool.query(
      "DELETE FROM approvals WHERE id=$1 AND subject=$2 AND command=$3 AND expires_at>clock_timestamp() RETURNING challenge",
      [proof.id, subject, fingerprint(command)],
    );
    requireThat(item, "forbidden");
    const args = {
      ...policy,
      response: proof.response,
      expectedChallenge: item.challenge,
    };
    return transaction(pool, async (db) => {
      if (command.kind === "enroll") {
        const result = await verifyRegistrationResponse(args);
        requireThat(result.verified, "forbidden");
        const { credential } = result.registrationInfo;
        requireThat(
          await db.one(
            "UPDATE operators SET enroll_until=NULL WHERE subject=$1 AND enabled AND enroll_until>clock_timestamp() RETURNING subject",
            subject,
          ),
          "forbidden",
        );
        await db.one(
          "INSERT INTO authenticators(id,subject,public_key,counter) VALUES($1,$2,$3,$4)",
          credential.id,
          subject,
          Buffer.from(credential.publicKey),
          credential.counter,
        );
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
      }
      return true;
    });
  }
  return { prepare, confirm };
}
