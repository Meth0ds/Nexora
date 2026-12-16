import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { temporaryDatabase } from "./database.mjs";
import { panelOtp } from "../src/otp.mjs";
import { testAuthenticator } from "./authenticator.mjs";

test("OTP enrollment, replay, throttling, session expiry and revocation", async (t) => {
  const pool = await temporaryDatabase(t);
  const otp = panelOtp(pool, randomBytes(32));
  const user = "admin";
  await assert.rejects(otp.start(user), /enrollment_closed/);
  await pool.query(
    "UPDATE operators SET otp_enroll_until=now()+interval '10 minutes' WHERE subject='admin'",
  );
  const { image } = await otp.start(user);
  const auth = testAuthenticator(image);
  await assert.rejects(otp.start(user), /setup_pending/);
  assert.equal(auth.digits, 6);
  assert.equal(auth.period, 30);
  assert.equal((await otp.state(user)).authenticated, false);
  const code = auth.generate();
  const concurrent = await Promise.allSettled([
    otp.verify(user, code),
    otp.verify(user, code),
  ]);
  assert.equal(concurrent.filter((x) => x.status === "fulfilled").length, 1);
  const { token } = concurrent.find((x) => x.status === "fulfilled").value;
  assert.equal(await otp.session(user, token), true);
  assert.equal(await otp.session("read", token), false);
  await assert.rejects(otp.start(user), /enrollment_closed/);
  await pool.query(
    "UPDATE panel_sessions SET idle_until=clock_timestamp()-interval '1 second'",
  );
  assert.equal(await otp.session(user, token), false);
  for (let i = 0; i < 3; i++)
    await assert.rejects(otp.verify(user, "invalid"), /otp_invalid/);
  await assert.rejects(otp.verify(user, "invalid"), /otp_locked/);
  const next = auth.generate({ timestamp: Date.now() + 30000 });
  await assert.rejects(otp.verify(user, next), /otp_locked/);
  await pool.query(
    "UPDATE panel_factors SET locked_until=now()-interval '1 second'",
  );
  const newer = await otp.verify(user, next);
  assert.equal(await otp.session(user, newer.token), true);
  await pool.query("UPDATE operators SET enabled=false WHERE subject='admin'");
  await pool.query("UPDATE operators SET enabled=true WHERE subject='admin'");
  assert.equal(await otp.session(user, newer.token), false);
  const logs = await pool.query("SELECT action FROM panel_access_log");
  assert.ok(logs.rows.some((x) => x.action === "locked"));
  assert.equal(logs.rows.filter((x) => x.action === "login").length, 2);
});

test("enrollment expires, sessions rotate and role changes close access", async (t) => {
  const pool = await temporaryDatabase(t);
  const otp = panelOtp(pool, randomBytes(32));
  const user = "admin";
  await pool.query(
    "UPDATE operators SET otp_enroll_until=now()+interval '10 minutes' WHERE subject='admin'",
  );
  const first = await otp.start(user);
  await pool.query(
    "UPDATE panel_factors SET setup_until=now()-interval '1 second'",
  );
  await assert.rejects(
    otp.verify(user, testAuthenticator(first.image).generate()),
    /enrollment_closed/,
  );
  const app = testAuthenticator((await otp.start(user)).image);
  const clock = Date.now();
  const earlier = await otp.verify(
    user,
    app.generate({ timestamp: clock - 30000 }),
  );
  assert.equal(await otp.session(user, earlier.token), true);
  const active = await otp.verify(user, app.generate({ timestamp: clock }));
  assert.equal(await otp.session(user, earlier.token), false);
  assert.equal(await otp.session(user, active.token), true);
  await pool.query(
    "UPDATE panel_sessions SET expires_at=now()-interval '1 second'",
  );
  assert.equal(await otp.session(user, active.token), false);
  const replacement = await otp.verify(
    user,
    app.generate({ timestamp: clock + 30000 }),
  );
  await pool.query("UPDATE operators SET role='auditor' WHERE subject='admin'");
  assert.equal(await otp.session(user, replacement.token), false);
});

test("access history limits visibility, filters alerts and paginates by id", async (t) => {
  const { accessHistory } = await import("../src/dashboard.mjs");
  const pool = await temporaryDatabase(t);
  await pool.query(
    "INSERT INTO operators(subject,role) VALUES ('staff','manager')",
  );
  await pool.query(`INSERT INTO panel_access_log(subject,action) SELECT 'admin','login' FROM generate_series(1,30);
 INSERT INTO panel_access_log(subject,action) VALUES ('staff','locked'),('admin','rejected')`);
  const first = await accessHistory(pool, "admin");
  assert.equal(first.more, true);
  assert.equal(first.events.length, 25);
  const next = await accessHistory(pool, "admin", {
    before: first.events.at(-1).id,
  });
  assert.equal(next.events.length, 7);
  assert.equal(next.more, false);
  assert.equal(
    (await accessHistory(pool, "read", { alerts: true })).events.length,
    2,
  );
  const staff = await accessHistory(pool, "staff");
  assert.equal(staff.all, false);
  assert.deepEqual(
    staff.events.map((e) => e.action),
    ["locked"],
  );
  assert.throws(() => accessHistory(pool, "staff", { all: true }), /invalid/);
});
