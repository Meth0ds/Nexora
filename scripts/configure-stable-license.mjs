import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function stableLicenseConfig(
  env = process.env,
  platform = process.platform,
) {
  const endpoint = URL.parse(env.NEXORA_LICENSE_URL ?? "");
  if (
    !endpoint ||
    endpoint.protocol !== "https:" ||
    !endpoint.hostname ||
    endpoint.username ||
    endpoint.password ||
    endpoint.href !== `${endpoint.origin}/`
  ) {
    throw new Error(
      "NEXORA_LICENSE_URL debe ser el origen HTTPS del servicio de activación.",
    );
  }
  const keys = new Set();
  for (const pair of (env.NEXORA_LICENSE_PUBLIC_KEYS ?? "").split(",")) {
    const match = /^([a-zA-Z0-9_-]{1,32}):([a-zA-Z0-9_-]{43})$/.exec(pair);
    if (
      !match ||
      keys.has(match[1]) ||
      Buffer.from(match[2], "base64url").toString("base64url") !== match[2]
    ) {
      throw new Error(
        "NEXORA_LICENSE_PUBLIC_KEYS debe incluir claves públicas Ed25519 válidas con identificadores únicos.",
      );
    }
    keys.add(match[1]);
  }

  const bundle = { createUpdaterArtifacts: true };
  if (platform !== "darwin") return { bundle };

  bundle.macOS = { signingIdentity: "-", hardenedRuntime: true };
  return { bundle };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const directory = resolve(".tools/stable-license");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const config = stableLicenseConfig();
  writeFileSync(
    resolve(directory, "tauri.stable.conf.json"),
    `${JSON.stringify(config, null, 2)}\n`,
    { mode: 0o600 },
  );
}
