import { createHash, verify } from "node:crypto";
import formatter from "ecdsa-sig-formatter";
import { requireThat } from "./db.mjs";

const algorithm = "ECDSA_SHA_256";

export function ociSignMessage(client, keyId, keyVersionId, publicKey) {
  requireThat(
    keyId.startsWith("ocid1.key.") &&
      keyVersionId.startsWith("ocid1.keyversion."),
    "invalid_oci_key",
  );
  return async (message) => {
    const { signedData } = await client.sign({
      signDataDetails: {
        keyId,
        keyVersionId,
        signingAlgorithm: algorithm,
        messageType: "DIGEST",
        message: createHash("sha256").update(message).digest("base64"),
      },
    });
    requireThat(
      signedData?.keyId === keyId &&
        signedData.keyVersionId === keyVersionId &&
        signedData.signingAlgorithm === algorithm &&
        typeof signedData.signature === "string" &&
        signedData.signature.length <= 100,
      "invalid_oci_signature",
    );
    const signature = Buffer.from(signedData.signature, "base64");
    if (verify("sha256", message, publicKey, signature)) return signature;
    requireThat(
      signature.length === 64 &&
        verify(
          "sha256",
          message,
          { key: publicKey, dsaEncoding: "ieee-p1363" },
          signature,
        ),
      "invalid_oci_signature",
    );
    return formatter.joseToDer(signature, "ES256");
  };
}

export async function ociSigningClient(endpoint) {
  const url = new URL(endpoint);
  requireThat(
    url.origin === endpoint.replace(/\/$/, "") &&
      url.protocol === "https:" &&
      url.port === "" &&
      /(?:^|[.-])crypto\.kms\.[a-z0-9-]+\.oraclecloud\.com$/.test(url.hostname),
    "invalid_oci_kms_endpoint",
  );
  const [{ default: common }, { default: keyManagement }] = await Promise.all([
    import("oci-common"),
    import("oci-keymanagement"),
  ]);
  const authenticationDetailsProvider =
    await new common.InstancePrincipalsAuthenticationDetailsProviderBuilder().build();
  const client = new keyManagement.KmsCryptoClient(
    { authenticationDetailsProvider },
    {
      circuitBreaker: new common.CircuitBreaker({ timeout: 10000, enabled: true }),
    },
  );
  client.endpoint = url.origin;
  return client;
}
