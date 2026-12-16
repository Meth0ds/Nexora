import { createHash, createPublicKey, verify } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";

export const supportedPlatforms = ["windows-x86_64", "darwin-aarch64"];
export const windowsInstaller = (version) => `Nexora_${version}_x64-setup.exe`;
export function artifactNames(version) {
  return {
    "windows-x86_64": `Nexora_${version}_x64-update.exe`,
    "darwin-aarch64": `Nexora_${version}_aarch64.app.tar.gz`,
  };
}
export function sha256(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}
function digestFile(path, algorithm) {
  const hash = createHash(algorithm);
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const file = openSync(path, "r");
  try {
    let read;
    while ((read = readSync(file, buffer)) > 0)
      hash.update(buffer.subarray(0, read));
    return hash.digest();
  } finally {
    closeSync(file);
  }
}

export function sha256File(path) {
  return `sha256:${digestFile(path, "sha256").toString("hex")}`;
}

export function verifyUpdaterSignature(
  bytes,
  encodedSignature,
  encodedPublicKey,
) {
  verifySignedPayload(encodedSignature, encodedPublicKey, (algorithm) =>
    algorithm === "ED"
      ? createHash("blake2b512").update(bytes).digest()
      : bytes,
  );
}

export function verifyUpdaterFile(path, encodedSignature, encodedPublicKey) {
  return verifySignedPayload(encodedSignature, encodedPublicKey, (algorithm) =>
    algorithm === "ED" ? digestFile(path, "blake2b512") : readFileSync(path),
  );
}

function verifySignedPayload(encodedSignature, encodedPublicKey, payloadFor) {
  const keyLines = Buffer.from(encodedPublicKey.trim(), "base64")
    .toString("utf8")
    .trim()
    .split(/\r?\n/);
  const lines = Buffer.from(encodedSignature.trim(), "base64")
    .toString("utf8")
    .trim()
    .split(/\r?\n/);
  if (
    keyLines.length !== 2 ||
    lines.length !== 4 ||
    !lines[2].startsWith("trusted comment: ")
  )
    throw new Error("Formato de firma o clave del actualizador inválido.");
  const key = Buffer.from(keyLines[1], "base64");
  const signature = Buffer.from(lines[1], "base64");
  if (
    key.length !== 42 ||
    signature.length !== 74 ||
    !key.subarray(2, 10).equals(signature.subarray(2, 10))
  )
    throw new Error(
      "La firma no pertenece a la clave pública del actualizador.",
    );
  const algorithm = signature.subarray(0, 2).toString("ascii");
  if (
    !["Ed", "ED"].includes(algorithm) ||
    key.subarray(0, 2).toString("ascii") !== "Ed"
  )
    throw new Error("Algoritmo de firma no compatible.");
  const publicKey = createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      key.subarray(10),
    ]),
    format: "der",
    type: "spki",
  });
  const payload = payloadFor(algorithm);
  const rawSignature = signature.subarray(10);
  const trustedComment = lines[2].slice("trusted comment: ".length);
  if (
    !verify(null, payload, publicKey, rawSignature) ||
    !verify(
      null,
      Buffer.concat([rawSignature, Buffer.from(trustedComment)]),
      publicKey,
      Buffer.from(lines[3], "base64"),
    )
  )
    throw new Error("La firma del paquete o su comentario no es válida.");
  return trustedComment;
}

export function verifyReleasePackage(path, signature, key, version) {
  const comment = verifyUpdaterFile(path, signature, key);
  const versions = comment
    .split(/\s+/)
    .filter((item) => item.startsWith("version:"));
  if (versions.length !== 1 || versions[0] !== `version:${version}`)
    throw new Error("La firma no corresponde a la versión publicada.");
}

export function validateManifest(manifest, version, distribution) {
  if (
    !manifest ||
    manifest.version !== version ||
    !manifest.platforms ||
    typeof manifest.platforms !== "object" ||
    Array.isArray(manifest.platforms)
  )
    throw new Error("El manifiesto anterior no corresponde a esta versión.");
  const names = artifactNames(version);
  for (const [platform, value] of Object.entries(manifest.platforms)) {
    if (
      !supportedPlatforms.includes(platform) ||
      !value ||
      typeof value.signature !== "string"
    )
      throw new Error(`Plataforma o firma inválida: ${platform}`);
    const expected = `https://github.com/${distribution}/releases/download/v${version}/${names[platform]}`;
    // Older drafts used the unversioned Tauri macOS archive name. Normalize only
    // after the old package has been downloaded and verified by the publisher.
    const legacy = `https://github.com/${distribution}/releases/download/v${version}/Nexora.app.tar.gz`;
    if (
      value.url !== expected &&
      !(
        platform === "windows-x86_64" &&
        value.url ===
          `https://github.com/${distribution}/releases/download/v${version}/${windowsInstaller(version)}`
      ) &&
      !(platform === "darwin-aarch64" && value.url === legacy)
    )
      throw new Error(`URL de paquete inesperada: ${platform}`);
  }
  return manifest;
}
export function readVersion(root = ".") {
  const pkg = JSON.parse(readFileSync(`${root}/package.json`, "utf8"));
  const lock = JSON.parse(readFileSync(`${root}/package-lock.json`, "utf8"));
  const config = JSON.parse(
    readFileSync(`${root}/src-tauri/tauri.conf.json`, "utf8"),
  );
  const cargo = readFileSync(`${root}/src-tauri/Cargo.toml`, "utf8").match(
    /\[package\][\s\S]*?\nversion\s*=\s*"([^"]+)"/,
  );
  const cargoLock = readFileSync(`${root}/src-tauri/Cargo.lock`, "utf8").match(
    /\[\[package\]\]\nname = "nexora"\nversion = "([^"]+)"/,
  );
  if (
    !cargo ||
    !cargoLock ||
    [
      lock.version,
      lock.packages[""].version,
      config.version,
      cargo[1],
      cargoLock[1],
    ].some((v) => v !== pkg.version)
  )
    throw new Error(
      "Las versiones de npm, sus lockfiles, Cargo y Tauri no coinciden.",
    );
  return pkg.version;
}
