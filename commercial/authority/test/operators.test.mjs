import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { temporaryDatabase } from "./database.mjs";
import { changeOperator, listOperators } from "../src/operators.mjs";
import { accessHistory } from "../src/dashboard.mjs";
import { panelOtp } from "../src/otp.mjs";
import { testAuthenticator } from "./authenticator.mjs";
import { openOwnerKey } from "../src/open-owner-key.mjs";

test("the owner bootstrap requires confirmed OTP, audits the opening and preserves existing keys", async (t) => {
  const pool = await temporaryDatabase(t);
  const subject = "cf:lab:owner";
  await pool.query(
    "INSERT INTO operators(subject,role) VALUES($1,'owner')",
    [subject],
  );
  await assert.rejects(openOwnerKey(pool, subject), /owner_key_enrollment_unavailable/);
  await pool.query(
    "INSERT INTO panel_factors(subject,sealed,setup_until,confirmed_at) VALUES($1,$2,now(),now())",
    [subject, Buffer.alloc(32)],
  );
  const opened = await Promise.allSettled([openOwnerKey(pool, subject), openOwnerKey(pool, subject)]);
  assert.equal(opened.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal((await pool.query(
    "SELECT 1 FROM panel_access_log WHERE subject=$1 AND action='operator_openKey'", [subject],
  )).rowCount, 1);
  await pool.query("UPDATE operators SET enroll_until=NULL WHERE subject=$1", [subject]);
  await pool.query(
    "INSERT INTO authenticators(id,subject,public_key,counter) VALUES('fixture',$1,$2,0)",
    [subject, Buffer.alloc(32)],
  );
  await assert.rejects(openOwnerKey(pool, subject), /owner_key_enrollment_unavailable/);
});

test("delegation keeps owners separate and invalidates access on role changes", async (t) => {
  const pool = await temporaryDatabase(t);
  const otp = panelOtp(pool, randomBytes(32));
  const list = () => listOperators(pool, "admin", { q: "staff" });
  const row = async () => (await list()).items[0];
  const request = (action, fields) => ({
    kind: "operator",
    op: randomUUID(),
    target: "staff",
    reason: "Cambio de funciones",
    action,
    ...fields,
  });
  const execute = (c) => changeOperator(pool, "admin", c);
  const create = request("create", { role: "manager" });
  await assert.rejects(listOperators(pool, "read", {}), /forbidden/);
  await assert.rejects(changeOperator(pool, "read", create), /forbidden/);
  assert.throws(() => execute({ ...create, role: "owner" }), /invalid/);
  assert.throws(() => execute({ ...create, target: "admin" }), /forbidden/);
  await pool.query(
    "INSERT INTO operators(subject,role) VALUES ('owner2','owner')",
  );
  await assert.rejects(
    execute(request("disable", { target: "owner2", revision: 1 })),
    /forbidden/,
  );
  const created = await execute(create);
  assert.deepEqual(await execute(create), created);
  await assert.rejects(otp.start("staff"), /enrollment_closed/);
  await assert.rejects(execute(request("openKey", created)), /stale/);
  const opened = await execute(request("openOtp", created));
  await assert.rejects(execute(request("disable", created)), /stale/);
  await otp.start("staff");
  const disabled = await execute(request("disable", opened));
  assert.equal(
    (await pool.query("SELECT * FROM panel_factors WHERE subject='staff'"))
      .rowCount,
    0,
  );
  const enabled = await execute(request("enable", disabled));
  await execute(request("openOtp", enabled));
  const { image } = await otp.start("staff");
  const { token } = await otp.verify(
    "staff",
    testAuthenticator(image).generate(),
  );
  assert.equal(await otp.session("staff", token), true);
  assert.equal((await row()).enrolled, true);
  const confirmed = { revision: (await row()).revision };
  await assert.rejects(execute(request("openOtp", confirmed)), /stale/);
  const window = await execute(request("openKey", confirmed));
  assert.ok((await row()).key_until);
  await pool.query(
    "INSERT INTO approvals(subject,command,challenge,expires_at) VALUES ('staff','demo','demo',now()+interval '1 minute')",
  );
  const results = await Promise.allSettled(
    ["support", "auditor"].map((role) =>
      execute(request("role", { ...window, role })),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    results.find((r) => r.status === "rejected").reason.message,
    "stale",
  );
  assert.equal(await otp.session("staff", token), false);
  assert.equal(
    (await pool.query("SELECT id FROM approvals WHERE subject='staff'"))
      .rowCount,
    0,
  );
  assert.equal((await row()).key_until, null);
  const history = await accessHistory(pool, "read");
  const entry = history.events.find((e) => e.action === "operator_role");
  assert.equal(entry.subject, "admin");
  assert.equal(entry.operator_change.before.role, "manager");
  assert.equal(entry.operator_change.after.role, (await row()).role);
  assert.equal(entry.operator_change.reason, create.reason);
  assert.equal(
    (await accessHistory(pool, "staff")).events.some((e) => e.operator_change),
    false,
  );
});

test("support sees license events without private reasons or actor identifiers", async (t) => {
  const pool = await temporaryDatabase(t);
  const { administration } = await import("../src/admin.mjs");
  const { dashboard } = await import("../src/dashboard.mjs");
  await pool.query(
    "INSERT INTO operators(subject,role) VALUES('help','support')",
  );
  const { id } = await administration(pool, randomBytes(32))("admin", {
    op: randomUUID(),
    reason: "Contrato interno",
    customer: "Taller",
    seats: 2,
    hours: 24,
    manual: true,
    kind: "issue",
    end: null,
  });
  const visible = (await dashboard(pool, "help", { id })).detail.events[0];
  assert.equal(visible.actor, "operator");
  assert.equal(visible.reason, null);
  assert.equal(visible.details.seats, 2);
  assert.equal(visible.details.customer, undefined);
  const full = (await dashboard(pool, "read", { id })).detail.events[0];
  assert.equal(full.reason, "Contrato interno");
  assert.equal(full.actor, "operator:admin");
});
