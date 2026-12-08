import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readVersion } from "./release-safety.mjs";
import { stableLicenseConfig } from "./configure-stable-license.mjs";
readVersion();
if (!["win32", "darwin"].includes(process.platform))
  throw new Error("Compila en Windows x64 o macOS Apple Silicon.");
if (
  (process.platform === "win32" && process.arch !== "x64") ||
  (process.platform === "darwin" && process.arch !== "arm64")
)
  throw new Error("Esta entrega admite Windows x64 y macOS Apple Silicon.");
const args = process.argv.slice(2);
const stable = args.indexOf("--stable-license");
if (stable !== -1) {
  args.splice(stable, 1);
  if (
    args.some(
      (arg) =>
        arg === "--debug" ||
        arg === "--features" ||
        arg.startsWith("--features="),
    )
  ) {
    throw new Error(
      "La compilación estable con licencia utiliza el perfil release y sus propias características de Rust.",
    );
  }
  args.push(
    "--features",
    "license-stable",
    "--config",
    JSON.stringify(stableLicenseConfig()),
  );
}
if (args.some((arg) => arg === "--target" || arg.startsWith("--target=")))
  throw new Error("El destino se determina por la plataforma soportada.");
const cli = fileURLToPath(
  new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url),
);
const result = spawnSync(
  process.execPath,
  [
    cli,
    "build",
    "--target",
    process.platform === "darwin"
      ? "aarch64-apple-darwin"
      : "x86_64-pc-windows-msvc",
    ...args,
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      ...(process.platform === "darwin"
        ? { MACOSX_DEPLOYMENT_TARGET: "12.0" }
        : {}),
    },
  },
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
