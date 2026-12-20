import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { sha256File, verifyReleasePackage } from "./release-safety.mjs";

export function preparedPolicy({ input, stage, manifest, key }) {
  const path = join(input, "policy.json");
  const policy = readFileSync(path, "utf8");
  const policy_signature = readFileSync(path + ".sig", "utf8").trim();
  verifyReleasePackage(path, policy_signature, key, manifest.version);
  const parsed = JSON.parse(policy);
  const now = Math.floor(Date.now() / 1000);
  if (
    parsed.product !== "com.nexora.cashbook" ||
    parsed.channel !== "stable" ||
    parsed.version !== manifest.version ||
    parsed.notes !== manifest.notes ||
    parsed.rollout !== 100 ||
    parsed.revoked !== false ||
    !Number.isSafeInteger(parsed.sequence) ||
    parsed.sequence > now ||
    !Number.isSafeInteger(parsed.expires) ||
    parsed.expires <= now ||
    parsed.expires !== parsed.sequence + 90 * 86400 ||
    Object.keys(parsed.packages).length !==
      Object.keys(manifest.platforms).length
  ) {
    throw Error("La política firmada no corresponde a esta publicación.");
  }
  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    const file = join(stage, new URL(entry.url).pathname.split("/").pop());
    const signed = parsed.packages[platform];
    if (
      signed?.url !== entry.url ||
      signed.signature !== entry.signature ||
      signed.size !== statSync(file).size ||
      signed.sha256 !== sha256File(file)
    ) {
      throw Error(
        `La política firmada no coincide con el paquete de ${platform}.`,
      );
    }
  }
  return { policy, policy_signature };
}

export function signedPolicy({ root, stage, manifest, key, env, temporary }) {
  const sequence = Math.floor(Date.now() / 1000);
  const rollout = Number(env.NEXORA_ROLLOUT ?? 100);
  if (!Number.isInteger(rollout) || rollout < 0 || rollout > 100)
    throw Error("El despliegue debe ser un porcentaje entero entre 0 y 100.");
  const packages = {};
  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    const file = join(stage, new URL(entry.url).pathname.split("/").pop());
    packages[platform] = {
      ...entry,
      size: statSync(file).size,
      sha256: sha256File(file),
    };
  }
  const policy = JSON.stringify({
    product: "com.nexora.cashbook",
    channel: "stable",
    version: manifest.version,
    notes: manifest.notes,
    sequence,
    expires: sequence + 90 * 86400,
    rollout,
    revoked: env.NEXORA_REVOKED === "true",
    packages,
  });
  const path = join(temporary, "policy.json");
  writeFileSync(path, policy);
  if (!env.TAURI_SIGNING_PRIVATE_KEY && !env.TAURI_SIGNING_PRIVATE_KEY_PATH)
    throw Error("Falta la clave para firmar los metadatos de publicación.");
  try {
    const signerEnv = Object.fromEntries(
      Object.entries(env).filter(
        ([name]) =>
          [
            "PATH",
            "HOME",
            "TMPDIR",
            "TEMP",
            "TMP",
            "SystemRoot",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
          ].includes(name) || name.startsWith("TAURI_SIGNING_"),
      ),
    );
    execFileSync(
      process.execPath,
      [
        join(root, "node_modules/@tauri-apps/cli/tauri.js"),
        "signer",
        "sign",
        "--app-version",
        manifest.version,
        path,
      ],
      { env: signerEnv, stdio: "ignore", timeout: 60000 },
    );
  } catch {
    throw Error("No se pudieron firmar los metadatos de la actualización.");
  }
  const policy_signature = readFileSync(path + ".sig", "utf8").trim();
  verifyReleasePackage(path, policy_signature, key, manifest.version);
  return { policy, policy_signature };
}
