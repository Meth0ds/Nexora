import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ociArchive } from "../src/oci-archive.mjs";

test("OCI archive retries immutable uploads and checks every page", async () => {
  const saved = new Map();
  const client = {
    async putObject(input) {
      assert.equal(input.ifNoneMatch, "*");
      assert.equal(input.opcChecksumAlgorithm, "SHA256");
      assert.equal(input.opcContentSha256, createHash("sha256").update(input.putObjectBody).digest("base64"));
      if (saved.has(input.objectName)) throw { statusCode: 412 };
      saved.set(input.objectName, input.opcContentSha256);
    },
    async headObject({ objectName }) {
      return { opcContentSha256: saved.get(objectName) };
    },
    async listObjects({ prefix, start }) {
      const [name, nextStartWith] = [...saved.keys()]
        .sort()
        .filter((name) => name.startsWith(prefix) && (!start || name >= start));
      return { listObjects: { objects: name ? [{ name }] : [], nextStartWith } };
    },
  };
  const { write, index } = ociArchive(client, "test-namespace", "test-bucket", "staging");
  await write({ id: "5", action: "revoke" });
  await write({ id: "1", action: "issue" });
  await write({ id: "1", action: "issue" });
  await assert.rejects(write({ id: "1", action: "revoke" }), { message: "archive_checksum_mismatch" });
  const entries = await Array.fromAsync(index());
  assert.deepEqual(entries.map(({ id }) => id), ["1", "5"]);
  const [name] = saved.keys();
  saved.set(name, undefined);
  await assert.rejects(Array.fromAsync(index()), { message: "archive_checksum_missing" });
});
