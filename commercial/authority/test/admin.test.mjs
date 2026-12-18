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

test("policy revisions preserve pending devices and existing offline reservations", async (t) => {
  const pool = await temporaryDatabase(t);
  await pool.query(
    "INSERT INTO operators(subject,role) VALUES ('staff','manager')",
  );
  const run = administration(pool, randomBytes(32));
  const command = (kind, values) => ({
    op: randomUUID(),
    reason: "Contrato actualizado",
    kind,
    ...values,
  });
  const issue = command("issue", {
    customer: "Taller",
    seats: 2,
    hours: 72,
    manual: true,
    end: null,
  });
  await assert.rejects(run("staff", issue), /forbidden/);
  const l = await run("admin", issue);
  const { revision } = await run("admin", command("invite", l));
  await pool.query(
    `INSERT INTO bindings(license_id,thumbprint,alias,platform,state,held_until) VALUES
 ($1,'a','Uno','macos','active',now()+interval '60 hours'),
 ($1,'b','Dos','macos','pending',NULL)`,
    [l.id],
  );
  const change = command("policy", {
    ...l,
    revision,
    hours: 24,
    manual: false,
  });
  await assert.rejects(run("staff", change), /forbidden/);
  const next = await run("admin", change);
  assert.deepEqual(await run("admin", change), next);
  await assert.rejects(run("admin", { ...change, op: randomUUID() }), /stale/);
  assert.equal((await pool.query("SELECT * FROM invitations")).rowCount, 0);
  assert.equal(
    (
      await pool.query(
        "SELECT * FROM bindings WHERE state='pending' OR (state='active' AND held_until>now()+interval '59 hours')",
      )
    ).rowCount,
    2,
  );
  assert.deepEqual(
    (await pool.query("SELECT generation,manual,offline_hours FROM licenses"))
      .rows,
    [{ generation: 2, manual: false, offline_hours: 24 }],
  );
  const { details } = (
    await pool.query("SELECT details FROM events WHERE action='policy'")
  ).rows[0];
  assert.equal(details.before.hours, 72);
  assert.equal(details.before.manual, true);
  assert.equal(details.cancelled, 1);
  const renewed = await run(
    "admin",
    command("renew", {
      ...next,
      end: new Date(Date.now() + 3600000).toISOString(),
    }),
  );
  await assert.rejects(
    run("staff", command("renew", { ...renewed, end: null })),
    /forbidden/,
  );
  assert.equal(
    (await pool.query("SELECT generation FROM licenses")).rows[0].generation,
    3,
  );
});

test("device history retains earlier pages and scopes direct events", async (t) => {
  const { dashboard } = await import("../src/dashboard.mjs");
  const pool = await temporaryDatabase(t);
  const { id } = await administration(pool, randomBytes(32))("admin", {
    kind: "issue",
    op: randomUUID(),
    reason: "alta",
    customer: "test",
    hours: 24,
    manual: true,
    end: null,
    seats: 1,
  });
  const binding = randomUUID();
  await pool.query(
    `INSERT INTO events(license_id,actor,action,details)
 SELECT $1,'system','issued',jsonb_build_object('binding',$2::text) FROM generate_series(1,127)`,
    [id, binding],
  );
  for (const [action, details] of [
    ["register", { id: binding }],
    ["released", { bindings: [binding] }],
    ["resize", { retire: [binding] }],
    ["release", { id: binding }],
    ["issued", { binding: randomUUID() }],
  ]) {
    await pool.query(
      "INSERT INTO events(license_id,actor,action,details) VALUES($1,'system',$2,$3)",
      [id, action, details],
    );
  }
  const { detail: first } = await dashboard(pool, "read", { id, binding });
  assert.equal(first.more, true);
  assert.deepEqual(
    first.events.slice(0, 4).map((e) => e.action),
    ["release", "resize", "released", "register"],
  );
  const events = [...first.events];
  let page = first;
  while (page.more) {
    assert.equal(page.events.length, 25);
    assert.ok(events.length <= 125);
    page = (
      await dashboard(pool, "read", {
        id,
        binding,
        before: page.events.at(-1).id,
      })
    ).detail;
    events.push(...page.events);
  }
  assert.equal(page.events.length, 6);
  assert.equal(events.length, 131);
  assert.equal(new Set(events.map((e) => e.id)).size, 131);
});

test("commercial receipts are scoped, omit invitation secrets and distinguish pending results", async (t) => {
  const { operationHistory, dashboard } = await import("../src/dashboard.mjs");
  const pool = await temporaryDatabase(t);
  const admin = administration(pool,randomBytes(32));
  const license = await admin("admin", {
    kind:"issue", op:randomUUID(), reason:"Alta de prueba", customer:"Prueba",
    seats:2, hours:72, end:null, manual:true
  });
  const op=randomUUID();
  const result=await admin("admin",{...license,kind:"invite",reason:"Invitar",op});
  const {items}=await operationHistory(pool,"admin",{op});
  assert.equal(items.length,1);
  assert.equal(items[0].id,license.id);
  assert.equal(items[0].revision,result.revision);
  assert.ok(!JSON.stringify(items).includes(result.invitation));
  assert.deepEqual((await operationHistory(pool,"admin",{op:randomUUID()})).items,[]);
  await pool.query("INSERT INTO operators(subject,role) VALUES ('other','manager')");
  assert.deepEqual((await operationHistory(pool,"other",{op})).items,[]);
  await assert.rejects(operationHistory(pool,"read",{op}),/forbidden/);
  assert.throws(()=>operationHistory(pool,"admin",{op,actor:"other"}),/invalid/);
  const filtered=await dashboard(pool,"admin",{id:license.id,event:"invite"});
  assert.deepEqual(filtered.detail.events.map(e=>e.action),["invite"]);
  const future=await dashboard(pool,"admin",{id:license.id,since:"2099-01-01T00:00:00.000Z"});
  assert.deepEqual(future.detail.events,[]);
});
