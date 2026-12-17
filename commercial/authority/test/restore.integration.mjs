import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Writable } from "node:stream";

import { temporaryDatabase, testPool } from "./database.mjs";
import { administration } from "../src/admin.mjs";
import { archiveBatch, s3Archive } from "../src/archive.mjs";
import {
  archiveIndex,
  checkRecovery,
  releaseRestore,
  requireReady,
} from "../src/recovery.mjs";
import { generateKeyPairSync, sign } from "node:crypto";
import { devices } from "../src/devices.mjs";
import { kmsSigner } from "../src/signer.mjs";
import { panelOtp } from "../src/otp.mjs";
import { testAuthenticator } from "./authenticator.mjs";
import { snapshot } from "../src/snapshot.mjs";

test("recovery refuses a reactivated row when audit still records a suspension", async (t) => {
  const pool = await temporaryDatabase(t);
  const admin = administration(pool, randomBytes(32));
  const license = await admin("admin", {
    kind: "issue", op: randomUUID(), customer: "Demo", reason: "Prueba",
    seats: 1, hours: 72, manual: true, end: null,
  });
  const suspended = await admin("admin", {
    ...license, kind: "suspend", op: randomUUID(), reason: "Prueba",
  });
  const archive = async () => {
    const { rows } = await pool.query("SELECT * FROM events ORDER BY id");
    return rows.map((row) => ({
      id: row.id,
      digest: createHash("sha256").update(JSON.stringify(row)).digest("base64"),
    }));
  };
  const history = await archive();
  assert.equal((await checkRecovery(pool, history)).verified, 2);
  await pool.query("UPDATE licenses SET state='active' WHERE id=$1", [license.id]);
  await assert.rejects(checkRecovery(pool, history), { message: "license_state_mismatch" });
  await pool.query("UPDATE licenses SET state='suspended' WHERE id=$1", [license.id]);
  await admin("admin", {
    ...suspended, kind: "resume", op: randomUUID(), reason: "Prueba",
  });
  assert.equal((await checkRecovery(pool, await archive())).verified, 3);
});

test("pg_dump and pg_restore quarantine stale copies and retain revocations and held seats", async (t) => {
  const replicas = [];
  const pool = await temporaryDatabase(t, replicas);
  const credentials = {
    PATH: process.env.PATH,
    PGHOST: "127.0.0.1",
    PGPORT: String(pool.options.port),
    PGUSER: "postgres",
    PGPASSWORD: pool.options.password,
    PGDATABASE: "postgres",
  };
  async function copy() {
    const chunks = [];
    const sink = new Writable({
      write(chunk, encoding, cb) {
        chunks.push(chunk);
        cb();
      },
    });
    await snapshot(sink, credentials);
    return Buffer.concat(chunks);
  }
  async function restore(name, backup) {
    assert.match(name, /^restore_[a-z]+$/);
    await pool.query("CREATE DATABASE " + name);
    execFileSync(
      "pg_restore",
      [
        "--exit-on-error",
        "--single-transaction",
        "--no-password",
        "--no-owner",
        "--dbname",
        name,
      ],
      { input: backup, env: credentials },
    );
    const replica = testPool({
      host: "127.0.0.1",
      port: pool.options.port,
      user: "postgres",
      password: pool.options.password,
      database: name,
    });
    replicas.push(replica);
    await assert.rejects(requireReady(replica), /recovery_required/);
    return replica;
  }
  const objects = new Map();
  const client = {
    async send({ input }) {
      if (input.Body) {
        objects.set(input.Key, input.ChecksumSHA256);
        return {};
      }
      if (input.Key) return { ChecksumSHA256: objects.get(input.Key) };
      const keys = [...objects.keys()].sort();
      const i = Number(input.ContinuationToken ?? 0);
      return {
        Contents: keys.slice(i, i + 1).map((Key) => ({ Key })),
        IsTruncated: i + 1 < keys.length,
        NextContinuationToken: String(i + 1),
      };
    },
  };
  const read = () => archiveIndex(client, "synthetic", "staging");
  const write = s3Archive(client, "synthetic", "staging");
  const secret = randomBytes(32);
  const run = administration(pool, secret);
  const issue = await run("admin", {
    op: randomUUID(),
    reason: "prueba",
    kind: "issue",
    customer: "Prueba",
    hours: 72,
    seats: 1,
    end: null,
    manual: false,
  });
  const { invitation, revision } = await run("admin", {
    ...issue,
    op: randomUUID(),
    reason: "prueba",
    kind: "invite",
  });
  const generate = () =>
    generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const issuer = generate(),
    device = generate();
  const signer = kmsSigner(
    {
      async send({ input }) {
        return { Signature: sign("sha256", input.Message, issuer.privateKey) };
      },
    },
    "temporary",
    "test-1",
    issuer.publicKey,
  );
  async function prove(database, fields) {
    const api = devices({
      pool: database,
      secret,
      sign: signer,
      environment: "test",
    });
    const request = {
      op: randomUUID(),
      key: device.publicKey.export({ format: "jwk" }),
      ...fields,
    };
    const { message, challenge } = await api.challenge(request);
    const signature = sign("sha256", Buffer.from(message), {
      key: device.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    return api.prove({ request, challenge, signature });
  }
  const { binding } = await prove(pool, {
    intent: "register",
    code: invitation,
    alias: "Caja",
    platform: "macos",
  });
  const { token } = await prove(pool, { intent: "renew", binding });
  await archiveBatch(pool, write);
  const old = await copy();
  await run("admin", {
    ...issue,
    revision: revision + 1,
    op: randomUUID(),
    reason: "prueba",
    kind: "revoke",
  });
  await archiveBatch(pool, write);
  const otpKey = randomBytes(32);
  const otp = panelOtp(pool, otpKey);
  await pool.query(
    "UPDATE operators SET otp_enroll_until=now()+interval '10 minutes' WHERE subject='admin'",
  );
  const { image } = await otp.start("admin");
  const { token: session } = await otp.verify(
    "admin",
    testAuthenticator(image).generate(),
  );
  assert.equal(await otp.session("admin", session), true);
  await pool.query(
    "UPDATE operators SET otp_enroll_until=now()+interval '10 minutes' WHERE subject='read'",
  );
  await otp.start("read");
  const newest = await copy();
  const outdated = await restore("restore_old", old);
  await assert.rejects(releaseRestore(outdated, read()), /archive_divergence/);
  await assert.rejects(requireReady(outdated), /recovery_required/);
  const fresh = await restore("restore_current", newest);
  const first = [...objects.keys()][0];
  const checksum = objects.get(first);
  objects.set(first, "mismatched");
  await assert.rejects(
    releaseRestore(fresh, read()),
    /archive_checksum_mismatch/,
  );
  await assert.rejects(requireReady(fresh), /recovery_required/);
  objects.set(first, checksum);
  const stats = await releaseRestore(fresh, read());
  assert.equal(stats.pausedOperators, 1);
  assert.equal(
    (await fresh.query("SELECT enabled FROM operators WHERE subject='read'"))
      .rows[0].enabled,
    false,
  );
  assert.equal(
    (
      await fresh.query(
        "SELECT subject FROM panel_access_log WHERE action='recovery_hold'",
      )
    ).rows[0].subject,
    "read",
  );
  assert.equal(
    (
      await fresh.query(
        "SELECT subject FROM panel_factors WHERE subject='read'",
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (await pool.query("SELECT enabled FROM operators WHERE subject='read'"))
      .rows[0].enabled,
    true,
  );
  assert.equal(stats.revoked, 1);
  assert.equal(stats.occupied, 1);
  assert.equal(stats.verified, 5);
  assert.equal(
    (await fresh.query("SELECT token FROM grants WHERE state='issued'")).rows[0]
      .token,
    token,
  );
  await assert.rejects(
    prove(fresh, { intent: "renew", binding }),
    /unavailable/,
  );
  await requireReady(fresh);
  const restored = panelOtp(fresh, otpKey);
  assert.equal(await restored.session("admin", session), false);
  assert.equal((await restored.state("admin")).enrolled, true);
  assert.equal(await otp.session("admin", session), true);
  await assert.rejects(releaseRestore(fresh, read()), /not_quarantined/);
  await requireReady(pool);
});
