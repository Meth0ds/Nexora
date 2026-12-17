import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupToOci } from "../src/backup-oci.mjs";
import { temporaryDatabase } from "./database.mjs";

test("the OCI backup records only verified ciphertext and restores in quarantine", async (t) => {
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
    LICENSE_ENV: "staging",
    BACKUP_RECIPIENTS_FILE: recipients,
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
  assert.ok(bytes.subarray(0, 40).toString().startsWith("age-encryption.org/v1"));
  const dump = execFileSync("age", ["--decrypt", "--identity", identity], { input: bytes });
  await pool.query("CREATE DATABASE restore_encrypted");
  const restoreEnv = { PATH: env.PATH, PGPASSWORD: env.PGPASSWORD };
  const connection = "host=127.0.0.1 port=" + pool.options.port + " user=postgres dbname=restore_encrypted";
  execFileSync("pg_restore", ["--exit-on-error", "--single-transaction", "--dbname", connection], {
    env: restoreEnv,
    input: dump,
  });
  const result = execFileSync("psql", ["-At", "-d", connection, "-c", "SELECT count(*) FROM recovery_gate"], {
    env: restoreEnv, encoding: "utf8",
  });
  assert.equal(result.trim(), "0");
});
