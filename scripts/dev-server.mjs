import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ng = fileURLToPath(
  new URL("../node_modules/@angular/cli/bin/ng.js", import.meta.url),
);
const child = spawn(process.execPath, [ng, "serve", "--port", "1420"], {
  stdio: "inherit",
  env: { ...process.env, PORT: "1420" },
});
process.on("SIGTERM", () => child.kill());
process.on("SIGINT", () => child.kill());
child.on("exit", (code) => process.exit(code ?? 1));
