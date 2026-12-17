import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const config = new URL("../src-tauri/tauri.commercial.conf.json", import.meta.url);
const bundleId = "com.nexora.cashbook.commercial";

export function keychainEntitlements(profile, signingIdentity) {
  const team = profile["com.apple.developer.team-identifier"];
  const appId = profile["com.apple.application-identifier"];
  const groups = profile["keychain-access-groups"];
  if (
    typeof team !== "string" ||
    !/^[A-Z0-9]{10}$/.test(team) ||
    appId !== team + "." + bundleId ||
    !signingIdentity.startsWith("Developer ID Application: ") ||
    !signingIdentity.endsWith("(" + team + ")")
  ) throw Error("El perfil y la identidad deben pertenecer al mismo equipo y a Nexora Comercial.");
  if (!Array.isArray(groups) || !groups.some((group) => group === appId || group === team + ".*"))
    throw Error("El perfil no autoriza el grupo de llavero de Nexora Comercial.");
  return {
    "com.apple.developer.team-identifier": team,
    "com.apple.application-identifier": appId,
    "keychain-access-groups": [appId],
  };
}

function command(program, args, input) {
  return execFileSync(program, args, { input, stdio: ["pipe", "pipe", "pipe"] });
}

function build() {
  if (process.platform !== "darwin") throw Error("La firma comercial debe ejecutarse en macOS.");
  const { NEXORA_MAC_PROVISION_PROFILE: profilePath, APPLE_SIGNING_IDENTITY: identity } = process.env;
  if (!profilePath || !identity)
    throw Error("Configura NEXORA_MAC_PROVISION_PROFILE y APPLE_SIGNING_IDENTITY.");
  for (const name of [
    "NEXORA_COMMERCIAL_ORIGIN",
    "NEXORA_COMMERCIAL_ENV",
    "NEXORA_COMMERCIAL_ROOT_KID",
    "NEXORA_COMMERCIAL_ROOT_POINT",
  ]) {
    if (!process.env[name]) throw Error("Falta " + name);
  }

  const profile = resolve(profilePath);
  const decoded = command("/usr/bin/security", ["cms", "-D", "-i", profile]);
  const expires = command(
    "/usr/bin/plutil", ["-extract", "ExpirationDate", "raw", "-o", "-", "-"], decoded,
  ).toString().trim();
  if (!(Date.parse(expires) > Date.now())) throw Error("El perfil de aprovisionamiento ha caducado.");
  const permissions = JSON.parse(command(
    "/usr/bin/plutil", ["-extract", "Entitlements", "json", "-o", "-", "-"], decoded,
  ));
  const entitlements = keychainEntitlements(permissions, identity);
  const installed = command("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]).toString();
  if (!installed.includes('"' + identity + '"'))
    throw Error("La identidad Developer ID Application indicada no está disponible en el llavero.");
  const folder = mkdtempSync(join(tmpdir(), "nexora-commercial-signing-"));
  try {
    const plist = join(folder, "entitlements.plist");
    const extra = join(folder, "tauri.signing.json");
    writeFileSync(plist, command(
      "/usr/bin/plutil",
      ["-convert", "xml1", "-r", "-o", "-", "--", "-"],
      JSON.stringify(entitlements),
    ));
    writeFileSync(extra, JSON.stringify({
      bundle: {
        macOS: {
          entitlements: plist,
          files: { "embedded.provisionprofile": profile },
          signingIdentity: identity,
        },
      },
    }));
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("./desktop-build.mjs", import.meta.url)),
      "--config", fileURLToPath(new URL("../src-tauri/tauri.macos.conf.json", import.meta.url)),
      "--config", fileURLToPath(config),
      "--config", extra,
      "--features", "commercial-licenses",
      "--bundles", "app",
    ], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error("Falló la compilación comercial.");
    const app = fileURLToPath(new URL(
      "../src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Nexora Comercial.app",
      import.meta.url,
    ));
    command("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    if (!readFileSync(join(app, "Contents", "embedded.provisionprofile")).equals(readFileSync(profile)))
      throw Error("El perfil incrustado no coincide con el perfil validado.");
    const signedPlist = command("/usr/bin/codesign", ["-d", "--entitlements", "-", app]);
    const signedGroups = JSON.parse(command(
      "/usr/bin/plutil", ["-extract", "keychain-access-groups", "json", "-o", "-", "-"], signedPlist,
    ));
    if (JSON.stringify(signedGroups) !== JSON.stringify(entitlements["keychain-access-groups"]))
      throw Error("La aplicación firmada no contiene el grupo de llavero previsto.");
    console.log("App comercial firmada y permisos de llavero verificados.");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  build();
