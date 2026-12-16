import { createHash } from "node:crypto";
import { PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";

// A deterministic object per event lets multiple workers retry the same delivery.
// Enforce retention and deny deletion in the independent bucket's policy.
export function s3Archive(client, bucket, environment) {
  if (!bucket || !["production", "staging"].includes(environment))
    throw Error("Invalid archive");
  return async (event) => {
    const body = Buffer.from(JSON.stringify(event));
    const checksum = createHash("sha256").update(body).digest("base64");
    const object = {
      Bucket: bucket,
      Key:
        environment +
        "/audit/v1/" +
        String(event.id).padStart(20, "0") +
        ".json",
    };
    try {
      await client.send(
        new PutObjectCommand({
          ...object,
          Body: body,
          ContentType: "application/json",
          ChecksumSHA256: checksum,
          IfNoneMatch: "*",
        }),
      );
    } catch (error) {
      if (error?.$metadata?.httpStatusCode !== 412) throw error;
    }
    const result = await client.send(
      new HeadObjectCommand({ ...object, ChecksumMode: "ENABLED" }),
    );
    if (result.ChecksumSHA256 !== checksum)
      throw Error("Archive digest mismatch");
  };
}

export async function archiveBatch(pool, write) {
  const { rows } =
    await pool.query(`SELECT e.* FROM outbox o JOIN events e ON e.id=o.event_id
 WHERE archived_at IS NULL ORDER BY e.id LIMIT 100`);
  // Bound concurrency and leave failed deliveries pending.
  let failures = 0;
  for (let i = 0; i < rows.length; i += 5) {
    const results = await Promise.allSettled(
      rows.slice(i, i + 5).map(async (event) => {
        await write(event);
        await pool.query(
          "UPDATE outbox SET archived_at=clock_timestamp() WHERE event_id=$1 AND archived_at IS NULL",
          [event.id],
        );
      }),
    );
    failures += results.filter((r) => r.status === "rejected").length;
  }
  if (failures) throw Error("Audit delivery pending");
  return rows.length;
}
