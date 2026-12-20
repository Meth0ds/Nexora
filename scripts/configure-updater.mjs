import { existsSync, writeFileSync } from "node:fs";
const publicKey = process.env.NEXORA_UPDATER_PUBLIC_KEY;
const endpoint = process.env.NEXORA_UPDATER_ENDPOINT;
if (!publicKey || !endpoint)
  throw new Error(
    "Configura NEXORA_UPDATER_PUBLIC_KEY y NEXORA_UPDATER_ENDPOINT antes de publicar.",
  );
if (new URL(endpoint).protocol !== "https:")
  throw new Error("El canal de actualizaciones debe usar HTTPS.");
const override = {
  bundle: { createUpdaterArtifacts: true },
  plugins: {
    updater: {
      pubkey: publicKey,
      endpoints: [endpoint],
      requireSignedVersion: true,
      windows: { installMode: "quiet" },
    },
  },
};
const rescue =
  process.platform === "win32"
    ? "rescue/Nexora-Rescate-Windows-x64.exe"
    : "rescue/Nexora-Rescate-macOS-arm64.zip";
if (existsSync("src-tauri/" + rescue)) {
  override.bundle.resources = ["resources/*", rescue];
}
writeFileSync(
  "src-tauri/tauri.release.conf.json",
  JSON.stringify(override, null, 2),
);
console.log(
  "Canal de actualizaciones configurado. La clave privada permanece fuera del proyecto.",
);
