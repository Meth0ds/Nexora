import { S3Client } from "@aws-sdk/client-s3";
import { s3Archive } from "./archive.mjs";
import { ociArchive } from "./oci-archive.mjs";
import { archiveIndex } from "./recovery.mjs";

export async function archiveStorage(env = process.env) {
  const { AUDIT_BUCKET: bucket, LICENSE_ENV: environment } = env;
  if (!bucket || !["production", "staging"].includes(environment))
    throw Error("Invalid archive configuration");
  switch (env.AUDIT_PROVIDER ?? "aws") {
    case "aws": {
      const client = new S3Client({});
      return {
        write: s3Archive(client, bucket, environment),
        index: () => archiveIndex(client, bucket, environment),
        close: () => client.destroy(),
      };
    }
    case "oci": {
      const namespace = env.OCI_OBJECT_NAMESPACE;
      if (!namespace) throw Error("Missing OCI_OBJECT_NAMESPACE");
      const [{ default: common }, { default: storage }] = await Promise.all([
        import("oci-common"),
        import("oci-objectstorage"),
      ]);
      const authenticationDetailsProvider =
        await new common.InstancePrincipalsAuthenticationDetailsProviderBuilder().build();
      const client = new storage.ObjectStorageClient({ authenticationDetailsProvider });
      if (env.OCI_OBJECT_REGION) client.regionId = env.OCI_OBJECT_REGION;
      return {
        ...ociArchive(client, namespace, bucket, environment),
        close: () => client.close(),
      };
    }
    default:
      throw Error("Invalid audit provider");
  }
}
