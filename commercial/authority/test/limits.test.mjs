import { test } from "node:test";
import assert from "node:assert/strict";
import { budget } from "../src/limits.mjs";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { devices } from "../src/devices.mjs";
test("admission budgets are isolated, bounded and refill over time", () => {
  let now = 0;
  const take = budget({
    burst: 2,
    perMinute: 6,
    maxSubjects: 2,
    clock: () => now,
  });
  take("A");
  take("A");
  assert.throws(() => take("A"), /rate_limited/);
  take("B");
  assert.throws(() => take("C"), /rate_limited/);
  now = 10000;
  take("A");
  assert.throws(() => take("A"), /rate_limited/);
  now = 30001;
  take("C");
});

test("malformed device proofs have a bounded budget independent of challenges", async (t) => {
  t.mock.method(performance, "now", () => 0);
  const api = devices({ secret: randomBytes(32), sign() {}, environment: "test" });
  for (let count = 0; count < 300; count++) {
    await assert.rejects(api.prove({}), (error) => error.message !== "rate_limited");
  }
  await assert.rejects(api.prove({}), { message: "rate_limited" });
  await assert.rejects(api.challenge({}), (error) => error.message !== "rate_limited");
});
