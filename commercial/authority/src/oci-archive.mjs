import { createHash } from "node:crypto";
import { requireThat } from "./db.mjs";

export function ociArchive(client, namespaceName, bucketName, environment) {
  requireThat(
    namespaceName && bucketName && ["production", "staging"].includes(environment),
  );
  const prefix = environment + "/audit/v1/";
  const bucket = { namespaceName, bucketName };

  async function digest(objectName) {
    const { opcContentSha256 } = await client.headObject({ ...bucket, objectName });
    requireThat(
      typeof opcContentSha256 === "string" &&
        /^[A-Za-z0-9+/]{43}=$/.test(opcContentSha256),
      "archive_checksum_missing",
    );
    return opcContentSha256;
  }

  return {
    async write(event) {
      const objectName = prefix + String(event.id).padStart(20, "0") + ".json";
      const putObjectBody = Buffer.from(JSON.stringify(event));
      const checksum = createHash("sha256").update(putObjectBody).digest("base64");
      try {
        await client.putObject({
          ...bucket,
          objectName,
          putObjectBody,
          contentLength: putObjectBody.length,
          contentType: "application/json",
          ifNoneMatch: "*",
          opcChecksumAlgorithm: "SHA256",
          opcContentSha256: checksum,
        });
      } catch (error) {
        if (error?.statusCode !== 412) throw error;
      }
      requireThat(
        (await digest(objectName)) === checksum,
        "archive_checksum_mismatch",
      );
    },
    async *index() {
      let start;
      let previous = "";
      do {
        const { listObjects } = await client.listObjects({ ...bucket, prefix, start });
        const objects = listObjects.objects;
        for (let offset = 0; offset < objects.length; offset += 8) {
          const batch = objects.slice(offset, offset + 8);
          for (const { name } of batch) {
            requireThat(
              name.startsWith(prefix) &&
                /^\d{20}\.json$/.test(name.slice(prefix.length)) &&
                name > previous,
              "archive_key",
            );
            previous = name;
          }
          yield* await Promise.all(
            batch.map(async ({ name }) => ({
              id: BigInt(name.slice(prefix.length, prefix.length + 20)).toString(),
              digest: await digest(name),
            })),
          );
        }
        const next = listObjects.nextStartWith;
        if (!next) return;
        requireThat(
          next.startsWith(prefix) && next > previous && (!start || next > start),
          "archive_pagination",
        );
        start = next;
      } while (start);
    },
  };
}
