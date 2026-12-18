import { test } from "node:test";
import assert from "node:assert/strict";
import { temporaryDatabase } from "./database.mjs";
import { monitoring, monitoredSign } from "../src/monitoring.mjs";
import { maintain } from "../src/maintenance.mjs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("service separates renewal failures, pending work, status errors and backup evidence", async (t) => {
  const pool = await temporaryDatabase(t);
  const {
    rows: [{ id: binding }],
  } =
    await pool.query(`WITH l AS (INSERT INTO licenses(customer,seats,offline_hours) VALUES('Demo',1,72) RETURNING id)
 INSERT INTO bindings(license_id,thumbprint,alias,platform,state,held_until) SELECT id,'example','Caja','windows','active',now()+interval '3 hours' FROM l RETURNING id`);
  await pool.query(
    "INSERT INTO operators(subject,role) VALUES('staff','manager')",
  );
  await assert.rejects(monitoring(pool, "staff"), /forbidden/);
  const request = { binding, intent: "renew", version: "1.7.1" };
  const sign = async () => "fake-token";
  const fail = async () => {
    throw new Error("temporary signing problem");
  };
  const attempt = (fn, r = request) => monitoredSign(pool, fn, r, {});
  for (let i = 0; i < 19; i++) await attempt(sign);
  await assert.rejects(attempt(fail));
  await assert.rejects(attempt(fail, { ...request, intent: "status" }));
  const baseline = await monitoring(pool, "admin");
  assert.equal(baseline.service.expiring, 1);
  assert.deepEqual(baseline.alerts, ["backup"]);
  const local = await mkdtemp(join(tmpdir(), "nexora-backup-monitor-"));
  t.after(() => rm(local, { recursive: true, force: true }));
  const stamp = (ms) => new Date(ms).toISOString().replaceAll(":", "") + ".dump.age";
  const start = Date.now() - 60000;
  const file = join(local, stamp(start));
  await writeFile(file, "fixture");
  await writeFile(join(local, stamp(Date.now())), "");
  const monitored = await monitoring(pool, "admin", {}, undefined, local);
  assert.deepEqual(monitored.service.local_backup, { started_at: new Date(start), completed_at: (await stat(file)).mtime, unavailable: false });
  assert.equal(monitored.service.backup_at, null);
  assert.deepEqual(monitored.alerts, ["backup"]);
  const now = Math.floor(Date.now() / 1000);
  for (const [days, flag] of [[15, undefined], [10, "directory_soon"], [-1, "directory_expired"]]) {
    const exp = now + days * 86400;
    const result = await monitoring(pool, "read", {}, { revision: 3, exp });
    assert.deepEqual(result.service.signing_directory, { revision: 3, expires_at: new Date(exp * 1000) });
    assert.deepEqual(result.alerts, flag ? ["backup", flag] : ["backup"]);
  }
  assert.equal(baseline.stats[0].status_failures, 1);
  assert.equal(baseline.stats[0].attempts, 20);
  assert.equal(baseline.stats[0].failures, 1);
  assert.ok(baseline.stats[0].p95 >= 0);
  await assert.rejects(attempt(fail));
  await pool.query(
    "INSERT INTO signing_attempts(binding_id,kind,started_at) VALUES($1,'renew',now()-interval '3 minutes')",
    [binding],
  );
  await pool.query(
    "INSERT INTO backup_receipts(snapshot_at,sha256) VALUES(now()-interval '1 hour',repeat('1',64))",
  );
  const alert = await monitoring(pool, "read", {
    platform: "windows",
    version: "1.7.1",
    cause: "failed",
    minutes: 10,
  });
  assert.deepEqual(alert.alerts, ["renewals", "stalled"]);
  assert.equal(alert.incidents.length, 3);
  assert.ok(!JSON.stringify(alert).includes("fake-token"));
  assert.ok(!JSON.stringify(alert).includes("temporary signing problem"));
  const mac = await monitoring(pool, "admin", { platform: "macos" });
  assert.equal(mac.stats.length, 0);
  assert.equal(mac.incidents.length, 0);
  assert.deepEqual(mac.alerts, alert.alerts);
  await pool.query(
    "UPDATE signing_attempts SET started_at=now()-interval '11 minutes' WHERE result='pending'",
  );
  await maintain(pool);
  const stale = await monitoring(pool, "admin", { cause: "interrupted" });
  assert.equal(stale.incidents.length, 1);
  assert.equal(stale.service.stalled, 0);
  await pool.query(
    "UPDATE signing_attempts SET started_at=now()-interval '31 days'",
  );
  await maintain(pool);
  assert.equal(
    (await pool.query("SELECT id FROM signing_attempts")).rowCount,
    0,
  );
});

test("local backup warnings use dump start even if an old file was copied today", async (t) => {
  const pool = await temporaryDatabase(t);
  const local = await mkdtemp(join(tmpdir(), "nexora-coverage-"));
  t.after(() => rm(local, { recursive: true, force: true }));
  const alerts = async () => (await monitoring(pool, "read", {}, undefined, local)).alerts;
  assert.deepEqual(await alerts(), ["backup", "local_backup_missing"]);
  const save = async (hours) => {
    const stamp = new Date(Date.now() - hours * 3600000).toISOString().replaceAll(":", "");
    await writeFile(join(local, stamp + ".dump.age"), "fixture");
  };
  await save(26);
  assert.deepEqual(await alerts(), ["backup", "local_backup_missing"]);
  await save(2);
  await pool.query(`WITH l AS (INSERT INTO licenses(customer,seats,offline_hours)
    VALUES('Demo',1,72) RETURNING id)
    INSERT INTO events(license_id,actor,action,details,occurred_at)
    SELECT id,'admin','issue','{}',now()-interval '1 hour' FROM l`);
  assert.deepEqual(await alerts(), ["backup", "local_backup_behind"]);
  await save(0.5);
  assert.deepEqual(await alerts(), ["backup"]);
  await save(-2);
  assert.deepEqual(await alerts(), ["backup", "local_backup_missing"]);
});
