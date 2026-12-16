import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { temporaryDatabase } from "./database.mjs";
import { administration } from "../src/admin.mjs";
test("concurrent approvals, stale edits, revocation and roles", async (t) => {
  const pool = await temporaryDatabase(t);
  const run = administration(pool, randomBytes(32));
  const cmd = (kind, props) => ({
    op: randomUUID(),
    reason: "prueba",
    kind,
    ...props,
  });
  const issue = cmd("issue", {
    customer: "Demo",
    hours: 72,
    seats: 1,
    end: null,
    manual: true,
  });
  await assert.rejects(run("read", issue), /forbidden/);
  const l = await run("admin", issue);
  assert.deepEqual(await run("admin", issue), l);
  await assert.rejects(
    run("admin", { ...issue, seats: 3 }),
    /operation_conflict/,
  );
  const invite = cmd("invite", l);
  const { invitation, revision } = await run("admin", invite);
  assert.ok(invitation);
  assert.equal((await run("admin", invite)).invitation, undefined);
  const devices = await pool.query(
    "INSERT INTO bindings(license_id,thumbprint,alias,platform,state) SELECT $1,n::text,n::text,'macos','pending' FROM generate_series(1,2) n RETURNING id",
    [l.id],
  );
  const results = await Promise.allSettled(
    devices.rows.map((b) =>
      run("admin", cmd("approve", { ...l, revision, binding: b.id })),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const loser = results.findIndex((r) => r.status === "rejected");
  assert.equal(results[loser].reason.message, "stale");
  await assert.rejects(
    run(
      "admin",
      cmd("approve", { ...l, revision: 3, binding: devices.rows[loser].id }),
    ),
    /capacity/,
  );
  const revoked = await run("admin", cmd("revoke", { ...l, revision: 3 }));
  await assert.rejects(run("admin", cmd("resume", revoked)), /revoked/);
  const events = await pool.query(
    "SELECT * FROM events JOIN outbox ON events.id=event_id",
  );
  assert.equal(events.rows.length, 4);
  assert.ok(!JSON.stringify(events.rows).includes(invitation));
});
