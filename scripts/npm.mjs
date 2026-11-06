import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const local = fileURLToPath(
  new URL("../.tools/package/bin/npm-cli.js", import.meta.url),
);
const result = existsSync(local)
  ? spawnSync(process.execPath, [local, ...process.argv.slice(2)], {
      stdio: "inherit",
    })
  : spawnSync("npm", process.argv.slice(2), {
      stdio: "inherit",
      shell: process.platform === "win32",
    });
process.exit(result.status ?? 1);
