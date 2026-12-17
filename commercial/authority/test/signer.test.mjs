import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { checkKmsSigner, kmsSigner } from "../src/signer.mjs";

test("the startup probe verifies the configured KMS key without issuing a token", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const messages = [];
  const kms = {
    async send({ input }) {
      assert.equal(input.MessageType, "RAW");
      assert.equal(input.SigningAlgorithm, "ECDSA_SHA_256");
      messages.push(input.Message);
      return { Signature: sign("sha256", input.Message, privateKey) };
    },
  };
  await checkKmsSigner(kms, "key", publicKey);
  const prefix = Buffer.from("Nexora KMS readiness\0");
  assert.deepEqual(messages[0].subarray(0, prefix.length), prefix);
  const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  await assert.rejects(checkKmsSigner(kms, "key", other.publicKey), {
    message: "kms_key_mismatch",
  });
  const token = await kmsSigner(kms, "key", "issuer", publicKey)({ exp: 42 });
  assert.equal(token.split(".").length, 3);
});
