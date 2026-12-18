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
        if (!info.isFile() || !info.size) continue;
        // The filename records the start of the dump. Copying an old file
        // changes its mtime without covering any newer transactions.
        const iso = name.slice(0, -9).replace(/T(\d{2})(\d{2})/, "T$1:$2:");
        const startedAt = new Date(iso);
        if (!Number.isFinite(startedAt.getTime()) || startedAt.toISOString() !== iso)
          continue;
        return { startedAt, completedAt: info.mtime };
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
