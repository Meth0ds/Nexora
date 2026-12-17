import { readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export async function newestLocalBackup(directory) {
  if (!isAbsolute(directory)) throw Error("Set an absolute local backup directory");
  try {
    const files = await readdir(directory, { withFileTypes: true });
    const names = files
      .filter((entry) => entry.isFile() && /^\d{4}-\d{2}-\d{2}T\d{6}\.\d{3}Z\.dump\.age$/.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse();
    for (const name of names) {
      try {
        const info = await stat(join(directory, name));
        if (info.isFile() && info.size > 0) return info.mtime;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    return null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
