import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { temporaryDatabase } from "./database.mjs";
import { approvals } from "../src/approval.mjs";

test("initial enrollment closes, backup needs approval and last key is retained", async (t) => {
  const pool = await temporaryDatabase(t);
  const api = approvals(pool, "https://nexora.test");
  const session = randomBytes(32).toString("base64url");
  const digest = createHash("sha256").update(session).digest();
  await pool.query(
    "INSERT INTO panel_factors(subject,sealed,setup_until,confirmed_at) VALUES('admin',$1,now(),now())",
    [randomBytes(64)],
  );
  const restoreSession = () => pool.query(
    "INSERT INTO panel_sessions(digest,subject,expires_at,idle_until) VALUES($1,'admin',now()+interval '10 minutes',now()+interval '5 minutes')",
    [digest],
  );
  await restoreSession();
  const prepare = (kind) => api.prepare("admin", { kind }, session);
  await assert.rejects(prepare("enroll"), /forbidden/);
  await assert.rejects(prepare("enrollBackup"), /forbidden/);
  await assert.rejects(api.keys("read"), /forbidden/);
  await pool.query(
    "UPDATE operators SET enroll_until=now()+interval '1 minute' WHERE subject='admin'",
  );
  const { id } = await prepare("enroll");
  await pool.query("DELETE FROM panel_sessions WHERE subject='admin'");
  await assert.rejects(prepare("enroll"), /otp_required/);
  await assert.rejects(
    api.confirm("admin", { kind: "enroll" }, { id, response: { id: "invalid" } }, session),
    /otp_required/,
  );
  await restoreSession();
  await assert.rejects(
    api.confirm(
      "admin",
      { kind: "enroll" },
      { id, response: { id: "invalid" } },
      session,
    ),
  );
  assert.equal((await pool.query("SELECT id FROM approvals")).rowCount, 0);
  await pool.query(
    "INSERT INTO authenticators(id,subject,public_key,counter) VALUES('demo','admin',$1,0)",
    [Buffer.from("placeholder")],
  );
  await assert.rejects(prepare("enroll"), /forbidden/);
  const [entry] = await api.keys("admin");
  assert.deepEqual(Object.keys(entry).sort(), ["created_at", "ref"]);
  await assert.rejects(
    api.prepare("admin", { kind: "removeKey", ref: entry.ref }, session),
    /key_changed/,
  );
  assert.equal((await api.keys("admin")).length, 1);
});
