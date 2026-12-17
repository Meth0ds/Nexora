import { test } from "node:test";
import assert from "node:assert/strict";
import { budget } from "../src/limits.mjs";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { once } from "node:events";
import { devices } from "../src/devices.mjs";
import { deviceServer } from "../src/http.mjs";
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

test("the tunnel device limit is applied before parsing JSON and is scoped to a client", async (t) => {
  t.mock.method(performance, "now", () => 0);
  const server = deviceServer({}, { cloudflareTunnel: true });
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port + "/v1/prove";
  async function send(ip) {
    const headers = { "content-type": "application/json" };
    if (ip) headers["cf-connecting-ip"] = ip;
    const response = await fetch(url, { method: "POST", headers, body: "{" });
    await response.arrayBuffer();
    return response.status;
  }
  assert.equal(await send(), 403);
  for (let count = 0; count < 60; count++) {
    assert.equal(await send("192.0.2.1"), 400);
  }
  assert.equal(await send("192.0.2.1"), 429);
  assert.equal(await send("192.0.2.2"), 400);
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

test("the public API releases its in-flight slot after a request fails", async (t) => {
  const entered = Promise.withResolvers();
  const work = Promise.withResolvers();
  let handled = 0;
  const server = deviceServer({
    async challenge() {
      if (++handled === 1) {
        entered.resolve();
        await work.promise;
        throw Error("Synthetic dependency failure");
      }
      return { result: true };
    },
  }, { maxInFlight: 1 });
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => {
    work.resolve();
    server.close();
  });
  const send = async () => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    await response.arrayBuffer();
    return response.status;
  };
  const first = send();
  await entered.promise;
  assert.equal(await send(), 429);
  assert.equal(handled, 1);
  work.resolve();
  assert.equal(await first, 503);
  assert.equal(await send(), 200);
});
