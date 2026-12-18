import { test } from "node:test";
import assert from "node:assert/strict";
import { control } from "../../panel/app/transport.ts";
test("an ambiguous change is never replayed", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("unavailable", { status: 503 }),
  );
  await assert.rejects(control("change", { command: { op: "test" } }, {}), {
    uncertain: true,
  });
  assert.equal(fetch.mock.callCount(), 1);
});
test("reads recover once after a transient outage", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ authenticated: true }),
  );
  fetch.mock.mockImplementationOnce(async () =>
    Response.json({}, { status: 502 }),
  );
  assert.deepEqual(await control("state", {}, {}), { authenticated: true });
  assert.equal(fetch.mock.callCount(), 2);
});
test("an Access sign-in page is not accepted as a dashboard", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("<html></html>", {
        headers: { "content-type": "text/html" },
      }),
  );
  await assert.rejects(control("dashboard", {}, {}), { code: "access" });
  assert.equal(fetch.mock.callCount(), 1);
});
test("rate limits block further reads without trapping the user in a session", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({}),
  );
  fetch.mock.mockImplementationOnce(async () =>
    Response.json({}, { status: 429, headers: { "retry-after": "60" } }),
  );
  for (let i = 0; i < 2; i++)
    await assert.rejects(control("state", {}, {}), { code: "rate_limited" });
  assert.equal(fetch.mock.callCount(), 1);
  await control("logout", {}, {});
  assert.equal(fetch.mock.callCount(), 2);
});
