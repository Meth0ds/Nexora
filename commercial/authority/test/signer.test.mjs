import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { checkKmsSigner, kmsSigner } from "../src/signer.mjs";
import { ociSignMessage, ociSigningClient } from "../src/oci-signing.mjs";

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

test("OCI Vault signs the digest with the pinned key version", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const keyId = "ocid1.key.test";
  const keyVersionId = "ocid1.keyversion.test";
  const message = Buffer.from("Nexora signing request");
  const client = {
    async sign({ signDataDetails }) {
      assert.deepEqual(signDataDetails, {
        keyId,
        keyVersionId,
        signingAlgorithm: "ECDSA_SHA_256",
        messageType: "DIGEST",
        message: createHash("sha256").update(message).digest("base64"),
      });
      return {
        signedData: {
          keyId,
          keyVersionId,
          signingAlgorithm: "ECDSA_SHA_256",
          signature: sign("sha256", message, {
            key: privateKey,
            dsaEncoding: "ieee-p1363",
          }).toString("base64"),
        },
      };
    },
  };
  const der = await ociSignMessage(client, keyId, keyVersionId, publicKey)(message);
  assert.ok(verify("sha256", message, publicKey, der));
  const wrongVersion = {
    async sign(request) {
      const response = await client.sign(request);
      response.signedData.keyVersionId = "ocid1.keyversion.other";
      return response;
    },
  };
  await assert.rejects(
    ociSignMessage(wrongVersion, keyId, keyVersionId, publicKey)(message),
    { message: "invalid_oci_signature" },
  );
  await assert.rejects(ociSigningClient("https://example.com"), {
    message: "invalid_oci_kms_endpoint",
  });
});
