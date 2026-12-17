import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { temporaryDatabase } from "./database.mjs";
import { administration } from "../src/admin.mjs";
import { archiveBatch, s3Archive } from "../src/archive.mjs";
import { localArchive } from "../src/local-archive.mjs";

test("the local archive acknowledges identical concurrent writes without replacing the event", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "nexora-audit-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const archive = await localArchive(path, "staging");
  const event = { id: "12", action: "revoke" };
  await Promise.all([archive.write(event), archive.write(event)]);
  await assert.rejects(archive.write({ ...event, action: "issue" }), /Archive digest mismatch/);
  const reopened = await localArchive(path, "staging");
  assert.deepEqual(await Array.fromAsync(reopened.index()), [{
    id: event.id,
    digest: createHash("sha256").update(JSON.stringify(event)).digest("base64"),
  }]);
});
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
