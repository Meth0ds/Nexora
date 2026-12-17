import { SignCommand } from "@aws-sdk/client-kms";
import { randomBytes, verify } from "node:crypto";
import { base64url, compactVerify } from "jose";
import formatter from "ecdsa-sig-formatter";
import { requireThat } from "./db.mjs";

export async function checkKmsSigner(kms, keyId, publicKey) {
  // This binary message cannot be interpreted as a Nexora JWS.
  const message = Buffer.concat([
    Buffer.from("Nexora KMS readiness\0"),
    randomBytes(32),
  ]);
  const signature = await signMessage(kms, keyId, message);
  requireThat(verify("sha256", message, publicKey, signature), "kms_key_mismatch");
}

async function signMessage(kms, keyId, message) {
  const { Signature } = await kms.send(
    new SignCommand({
      KeyId: keyId,
      Message: message,
      MessageType: "RAW",
      SigningAlgorithm: "ECDSA_SHA_256",
    }),
    { abortSignal: AbortSignal.timeout(10000) },
  );
  return Buffer.from(Signature);
}

export function kmsSigner(kms, keyId, kid, publicKey) {
  requireThat(keyId && kid && publicKey);
  return async (claims, type = "nexora-grant+jwt") => {
    requireThat(["nexora-grant+jwt", "nexora-status+jwt"].includes(type));
    const header = base64url.encode(
      JSON.stringify({ alg: "ES256", kid, typ: type }),
    );
    const message = header + "." + base64url.encode(JSON.stringify(claims));
    const signature = await signMessage(kms, keyId, Buffer.from(message));
    const token =
      message +
      "." +
      formatter.derToJose(signature, "ES256");
    await compactVerify(token, publicKey, { algorithms: ["ES256"] });
    return token;
  };
}
