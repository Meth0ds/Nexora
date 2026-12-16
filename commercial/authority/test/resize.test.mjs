import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { temporaryDatabase } from "./database.mjs";
import { administration } from "../src/admin.mjs";
import { maintain } from "../src/maintenance.mjs";
import { dashboard } from "../src/dashboard.mjs";

test("scheduled seat reductions wait for the last offline grant", async (t) => {
  const pool = await temporaryDatabase(t);
  const run = administration(pool, randomBytes(32));
  const cmd = (kind, props) =>
    run("admin", { op: randomUUID(), reason: "prueba", kind, ...props });
  const l = await cmd("issue", {
    customer: "Demo",
    hours: 72,
    seats: 2,
    end: null,
    manual: true,
  });
  const { rows } = await pool.query(
    "INSERT INTO bindings(license_id,thumbprint,alias,platform,state,held_until) SELECT $1,n::text,n::text,'macos','active',now()+interval '1 hour' FROM generate_series(1,2) n RETURNING id",
    [l.id],
  );
  await assert.rejects(cmd("resize", { ...l, seats: 1 }), /select_devices/);
  await cmd("resize", { ...l, seats: 1, retire: [rows[0].id] });
  const before = await dashboard(pool, "read");
  assert.equal(before.licenses[0].used, 2);
  assert.equal(before.licenses[0].target_seats, 1);
  await pool.query(
    "UPDATE bindings SET held_until=now()-interval '1 second' WHERE id=$1",
    [rows[0].id],
  );
  await maintain(pool);
  const after = await dashboard(pool, "read");
  assert.equal(after.licenses[0].used, 1);
  assert.equal(after.licenses[0].target_seats, null);
  assert.equal(after.licenses[0].seats, 1);
  assert.equal(after.detail.events[0].action, "resize_applied");
});
