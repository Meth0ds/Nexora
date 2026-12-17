import { link, mkdtemp, open, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { encryptSnapshot } from "./snapshot.mjs";

const {
  BACKUP_DIRECTORY: directory,
  BACKUP_RECIPIENTS_FILE: recipients,
  PGSERVICE: service,
} = process.env;
if (!service || !directory || !recipients ||
    !isAbsolute(directory) || !isAbsolute(recipients))
  throw Error("Configure the local backup directory, recipients and PGSERVICE");

const staging = await mkdtemp(join(directory, ".backup-"));
try {
  const date = new Date().toISOString().replaceAll(":", "");
  const temporary = join(staging, "snapshot.dump.age");
  await encryptSnapshot(temporary, recipients);
  const handle = await open(temporary, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  // Publish only after pg_dump and age both exit successfully.
  const filename = date + ".dump.age";
  await link(temporary, join(directory, filename));
  const directoryHandle = await open(directory, "r");
  try {
    await directoryHandle.sync();
  } finally {
    await directoryHandle.close();
  }
  console.log("Encrypted database snapshot: " + filename);
} finally {
  await rm(staging, { recursive: true, force: true });
}
