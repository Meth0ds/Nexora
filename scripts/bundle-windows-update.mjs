// Repackage the exact binary used for the offline installer. Keep both signed pairs.
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import {
  readFileSync,
  statSync,
  renameSync,
  mkdirSync,
  existsSync,
  rmSync,
} from "node:fs";
import {
  artifactNames,
  windowsInstaller,
  readVersion,
  verifyReleasePackage,
} from "./release-safety.mjs";

if (process.platform !== "win32" || process.arch !== "x64")
  throw Error("Se requiere Windows x64.");
const version = readVersion();
const target = "x86_64-pc-windows-msvc";
const nsis = resolve("src-tauri/target", target, "release/bundle/nsis");
const staging = resolve(nsis, "../windows-update");
const setup = join(nsis, windowsInstaller(version));
const update = join(staging, artifactNames(version)["windows-x86_64"]);
const key = JSON.parse(
  readFileSync("src-tauri/tauri.release.conf.json", "utf8"),
).plugins.updater.pubkey;
const verify = (path) =>
  verifyReleasePackage(path, readFileSync(path + ".sig", "utf8"), key, version);
verify(setup);
mkdirSync(staging, { recursive: true });
const saved = join(staging, windowsInstaller(version));
if (existsSync(saved) || existsSync(saved + ".sig"))
  throw Error("Revisa el instalador anterior pendiente en windows-update.");
renameSync(setup, saved);
try {
  renameSync(setup + ".sig", saved + ".sig");
  const result = spawnSync(
    process.execPath,
    [
      "node_modules/@tauri-apps/cli/tauri.js",
      "bundle",
      "--ci",
      "--target",
      target,
      "--bundles",
      "nsis",
      "--config",
      "src-tauri/tauri.release.conf.json",
      "--config",
      "src-tauri/tauri.windows-update.conf.json",
    ],
    { stdio: "inherit" },
  );
  if (result.status !== 0)
    throw result.error ?? Error("No se pudo crear el paquete ligero.");
  verify(setup);
  const bytes = statSync(setup).size;
  const full = statSync(saved).size;
  console.log(
    JSON.stringify({ version, bytes, full, reduction: 1 - bytes / full }),
  );
  if (bytes >= full) throw Error("La actualización no reduce el tamaño.");
  if (bytes > full * 0.3)
    console.warn("::warning::Reducción inferior al objetivo del 70 %.");
  renameSync(setup, update);
  renameSync(setup + ".sig", update + ".sig");
} finally {
  for (const suffix of ["", ".sig"])
    if (existsSync(saved + suffix)) {
      rmSync(setup + suffix, { force: true });
      renameSync(saved + suffix, setup + suffix);
    }
}
verify(update);
verify(setup);
