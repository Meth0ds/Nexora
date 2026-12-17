import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { backupToOci } from "../src/backup-oci.mjs";
import { newestLocalBackup } from "../src/local-backup-status.mjs";
import { temporaryDatabase } from "./database.mjs";

async function backupFixture(t) {
  const pool = await temporaryDatabase(t);
  await pool.query(
    await readFile(new URL("../src/privileges.sql", import.meta.url), "utf8"),
  );
  const dir = await mkdtemp(join(tmpdir(), "nexora-backup-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const identity = join(dir, "identity.age");
  const recipients = join(dir, "recipients.txt");
  const serviceFile = join(dir, "pg_service.conf");
  execFileSync("age-keygen", ["-o", identity], { stdio: "pipe" });
  await writeFile(recipients, execFileSync("age-keygen", ["-y", identity]));
  await writeFile(serviceFile,
    "[backup]\nhost=127.0.0.1\nport=" + pool.options.port +
    "\nuser=postgres\ndbname=postgres\n",
    { mode: 0o600 },
  );
  const env = {
    PATH: process.env.PATH,
    PGSERVICEFILE: serviceFile,
    PGSERVICE: "backup",
    PGPASSWORD: pool.options.password,
    PGOPTIONS: "-c role=nexora_backup",
    BACKUP_RECIPIENTS_FILE: recipients,
  };
  return { pool, dir, identity, env };
}

async function restore({ pool, identity, env }, bytes) {
  assert.ok(bytes.subarray(0, 40).toString().startsWith("age-encryption.org/v1"));
  const dump = execFileSync("age", ["--decrypt", "--identity", identity], { input: bytes });
  await pool.query("CREATE DATABASE restore_encrypted");
  const restoreEnv = { PATH: env.PATH, PGPASSWORD: env.PGPASSWORD };
  const connection = "host=127.0.0.1 port=" + pool.options.port + " user=postgres dbname=restore_encrypted";
  execFileSync("pg_restore", ["--exit-on-error", "--single-transaction", "--dbname", connection], {
    env: restoreEnv,
    input: dump,
  });
  const query = (statement) => execFileSync("psql", ["-At", "-d", connection, "-c", statement], {
    env: restoreEnv, encoding: "utf8",
  }).trim();
  assert.equal(query("SELECT count(*) FROM recovery_gate"), "0");
  return query;
}

test("the OCI backup records only verified ciphertext and restores in quarantine", async (t) => {
  const fixture = await backupFixture(t);
  const { pool } = fixture;
  const env = {
    ...fixture.env,
    LICENSE_ENV: "staging",
    BACKUP_BUCKET: "test-backup",
    OCI_OBJECT_NAMESPACE: "synthetic",
  };
  let bytes, checksum, corrupt = true;
  const client = {
    async putObject(input) {
      assert.equal(input.ifNoneMatch, "*");
      checksum = input.opcContentSha256;
      const chunks = [];
      for await (const chunk of input.putObjectBody) chunks.push(chunk);
      bytes = Buffer.concat(chunks);
      assert.equal(bytes.length, input.contentLength);
    },
    async headObject() {
      return {
        contentLength: bytes.length,
        opcContentSha256: corrupt ? "incorrect" : checksum,
      };
    },
  };
  await assert.rejects(backupToOci(client, env), /backup verification failed/);
  assert.equal((await pool.query("SELECT * FROM backup_receipts")).rowCount, 0);
  corrupt = false;
  const { sha256 } = await backupToOci(client, env);
  assert.equal((await pool.query("SELECT sha256 FROM backup_receipts")).rows[0].sha256, sha256);
  await restore(fixture, bytes);
});

test("the Mac backup leaves only complete private snapshots and retains revoked licenses", async (t) => {
  const fixture = await backupFixture(t);
  const { pool, dir, env } = fixture;
  const destination = join(dir, "backups");
  await mkdir(destination, { mode: 0o700 });
  await pool.query("INSERT INTO licenses(customer,seats,state,offline_hours,manual) VALUES ('Synthetic',1,'revoked',24,true)");
  const script = fileURLToPath(new URL("../src/backup-local.mjs", import.meta.url));
  const run = (recipients) => execFileSync(process.execPath, [script], {
    env: { ...env, BACKUP_DIRECTORY: destination, BACKUP_RECIPIENTS_FILE: recipients },
    stdio: "pipe",
  });
  run(env.BACKUP_RECIPIENTS_FILE);
  const files = await readdir(destination);
  assert.equal(files.length, 1);
  const path = join(destination, files[0]);
  const bytes = await readFile(path);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.ok(await newestLocalBackup(destination));
  const query = await restore(fixture, bytes);
  assert.equal(query("SELECT state FROM licenses WHERE customer='Synthetic'"), "revoked");

  const invalid = join(dir, "invalid-recipients.txt");
  await writeFile(invalid, "invalid-recipient\n");
  assert.throws(() => run(invalid), /Command failed/);
  assert.deepEqual(await readdir(destination), files);
  assert.deepEqual(await readFile(path), bytes);
  assert.equal((await pool.query("SELECT * FROM backup_receipts")).rowCount, 0);
});
