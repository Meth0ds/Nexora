import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const checksum = (data) => createHash("sha256").update(data).digest("base64");

export async function localArchive(root, environment) {
  if (!root || !isAbsolute(root)) throw Error("Set an absolute AUDIT_DIRECTORY");
  const directory = join(root, environment);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return {
    async write(event) {
      const name = String(event.id).padStart(20, "0") + ".json";
      if (!/^\d{20}\.json$/.test(name)) throw Error("Invalid audit event ID");
      const path = join(directory, name);
      const data = Buffer.from(JSON.stringify(event));
      const work = await mkdtemp(join(directory, ".pending-"));
      try {
        const temporary = join(work, name);
        await writeFile(temporary, data, { mode: 0o600, flag: "wx", flush: true });
        await link(temporary, path).catch((error) => {
          if (error.code !== "EEXIST") throw error;
        });
        if (checksum(await readFile(path)) !== checksum(data))
          throw Error("Archive digest mismatch");
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },
    async *index() {
      for (const name of (await readdir(directory)).sort()) {
        if (name.startsWith(".pending-")) continue;
        if (!/^\d{20}\.json$/.test(name)) throw Error("Invalid audit object name");
        yield {
          id: BigInt(name.slice(0, 20)).toString(),
          digest: checksum(await readFile(join(directory, name))),
        };
      }
    },
    close() {},
  };
}
