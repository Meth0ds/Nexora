import { SignCommand } from "@aws-sdk/client-kms";
import { base64url, compactVerify } from "jose";
import formatter from "ecdsa-sig-formatter";
import { requireThat } from "./db.mjs";

export function kmsSigner(kms, keyId, kid, publicKey) {
  requireThat(keyId && kid && publicKey);
  return async (claims, type = "nexora-grant+jwt") => {
    requireThat(["nexora-grant+jwt", "nexora-status+jwt"].includes(type));
    const header = base64url.encode(
      JSON.stringify({ alg: "ES256", kid, typ: type }),
    );
    const message = header + "." + base64url.encode(JSON.stringify(claims));
    const response = await kms.send(
      new SignCommand({
        KeyId: keyId,
        Message: Buffer.from(message),
        MessageType: "RAW",
        SigningAlgorithm: "ECDSA_SHA_256",
      }),
    );
    const token =
      message +
      "." +
      formatter.derToJose(Buffer.from(response.Signature), "ES256");
    await compactVerify(token, publicKey, { algorithms: ["ES256"] });
    return token;
  };
}
