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

test("reduction becomes effective as soon as the remaining holds fit", async (t) => {
  const pool = await temporaryDatabase(t);
  const run = administration(pool, randomBytes(32));
  const cmd = (kind, props) =>
    run("admin", { op: randomUUID(), reason: "prueba", kind, ...props });
  const license = await cmd("issue", {
    customer: "Taller",
    seats: 6,
    end: null,
    manual: true,
    hours: 72,
  });
  const { rows } = await pool.query(
    `INSERT INTO bindings(license_id,thumbprint,alias,platform,state,held_until)
 SELECT $1,n::text,n::text,'macos',CASE WHEN n=4 THEN 'active' ELSE 'retiring' END, date_trunc('second',now())+n*interval '1 hour' FROM generate_series(1,4) n RETURNING alias,held_until`,
    [license.id],
  );
  const reduced = await cmd("resize", { ...license, seats: 2 });
  const snapshot = await dashboard(pool, "read");
  assert.equal(
    snapshot.detail.events[0].details.effectiveAt,
    rows.find((r) => r.alias === "2").held_until.toISOString(),
  );
  assert.equal(snapshot.licenses[0].used, 4);
  assert.equal(snapshot.licenses[0].target_seats, 2);
  const {
    rows: [pending],
  } = await pool.query(
    "INSERT INTO bindings(license_id,thumbprint,alias,platform,state) VALUES($1,'new','Nuevo','macos','pending') RETURNING id",
    [license.id],
  );
  await assert.rejects(
    cmd("approve", { ...reduced, binding: pending.id }),
    /capacity/,
  );
  for (const alias of ["1", "2", "3"]) {
    await pool.query(
      "UPDATE bindings SET held_until=now()-interval '1 minute' WHERE alias=$1",
      [alias],
    );
    await maintain(pool);
    const { detail } = await dashboard(pool, "read");
    if (alias === "1") assert.equal(detail.license.target_seats, 2);
    else {
      assert.equal(detail.license.target_seats, null);
      assert.equal(detail.license.seats, 2);
      const approve = cmd("approve", {
        id: license.id,
        revision: detail.license.revision,
        binding: pending.id,
      });
      if (alias === "2") await assert.rejects(approve, /capacity/);
      else await approve;
    }
  }
});
