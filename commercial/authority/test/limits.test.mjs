import { test } from "node:test";
import assert from "node:assert/strict";
import { budget } from "../src/limits.mjs";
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
