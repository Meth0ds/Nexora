import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { temporaryDatabase } from "./database.mjs";
import { administration } from "../src/admin.mjs";
import { archiveBatch, s3Archive } from "../src/archive.mjs";
test("an uncertain upload retries without replacing evidence", async (t) => {
  const pool = await temporaryDatabase(t);
  const run = administration(pool, randomBytes(32));
  await run("admin", {
    op: randomUUID(),
    reason: "prueba",
    kind: "issue",
    customer: "Demo",
    hours: 72,
    seats: 1,
    end: null,
    manual: true,
  });
  let saved,
    first = true;
  const writer = s3Archive(
    {
      async send({ input }) {
        if (input.Body) {
          assert.equal(input.IfNoneMatch, "*");
          if (saved) throw { $metadata: { httpStatusCode: 412 } };
          saved = input;
          return {};
        }
        assert.equal(input.Key, saved.Key);
        if (first) {
          first = false;
          return { ChecksumSHA256: "wrong" };
        }
        return { ChecksumSHA256: saved.ChecksumSHA256 };
      },
    },
    "synthetic",
    "staging",
  );
  await assert.rejects(archiveBatch(pool, writer), /pending/);
  assert.equal(await archiveBatch(pool, writer), 1);
  assert.equal(await archiveBatch(pool, writer), 0);
});
