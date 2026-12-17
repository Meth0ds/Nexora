import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import { temporaryDatabase, testRolePool } from "./database.mjs";
import { administration } from "../src/admin.mjs";
import { archiveBatch } from "../src/archive.mjs";
import { maintain } from "../src/maintenance.mjs";
import { requireReady } from "../src/recovery.mjs";

test("runtime and backup roles cannot rewrite the audit trail or release recovery", async (t) => {
  const replicas = [];
  const owner = await temporaryDatabase(t, replicas);
  const sql = await readFile(new URL("../src/privileges.sql", import.meta.url), "utf8");
  await owner.query(sql);
  await owner.query(sql);
  const runtime = testRolePool(owner, "nexora_runtime", replicas);
  const backup = testRolePool(owner, "nexora_backup", replicas);

  await requireReady(runtime);
  const admin = administration(runtime, randomBytes(32));
  await admin("admin", {
    kind: "issue", op: randomUUID(), customer: "Demo", reason: "Prueba",
    seats: 1, hours: 72, manual: true, end: null,
  });
  assert.equal(await archiveBatch(runtime, async () => {}), 1);
  await maintain(runtime);

  await backup.query(
    "INSERT INTO backup_receipts(snapshot_at,sha256) VALUES (now(),$1)",
    [randomBytes(32).toString("hex")],
  );
  assert.equal((await backup.query("SELECT id FROM events")).rowCount, 1);
  for (const [pool, query] of [
    [runtime, "DELETE FROM recovery_gate"],
    [runtime, "UPDATE events SET reason='alterado'"],
    [runtime, "UPDATE panel_access_log SET action='alterado'"],
    [runtime, "DELETE FROM backup_receipts"],
    [runtime, "INSERT INTO backup_receipts(snapshot_at,sha256) VALUES(now(),repeat('0',64))"],
    [backup, "DELETE FROM licenses"],
    [backup, "TRUNCATE recovery_gate"],
  ]) {
    await assert.rejects(pool.query(query), { code: "42501" });
  }
});
