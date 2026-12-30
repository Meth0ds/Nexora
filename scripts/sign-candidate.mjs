// Signs a candidate that was built elsewhere. It only accepts the exact files
// whose digest list was given when the job was started.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  artifactNames,
  readVersion,
  sha256File,
  verifyReleasePackage,
  windowsInstaller,
} from "./release-safety.mjs";

export const signedNames = (version) => [
  artifactNames(version)["windows-x86_64"],
  windowsInstaller(version),
  "Nexora.app.tar.gz",
  "Nexora-Rescate-Windows-x64.exe",
  "Nexora-Rescate-macOS-arm64.zip",
];

export function checkCandidate(directory, version, digest) {
  const list = join(directory, "SHA256SUMS");
  if (
    !/^[0-9a-f]{64}$/.test(digest ?? "") ||
    sha256File(list) !== `sha256:${digest}`
  )
    throw new Error("La lista de huellas no es la que se compiló.");
  const expected = new Map(
    readFileSync(list, "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const match = /^([0-9a-f]{64}) {2}([\w.-]+)$/.exec(line);
        if (!match) throw new Error("La lista de huellas no es válida.");
        return [match[2], match[1]];
      }),
  );
  const names = signedNames(version);
  for (const name of [...names, `Nexora_${version}_aarch64.dmg`])
    if (!expected.has(name)) throw new Error(`Falta la huella de ${name}.`);
  for (const [name, hash] of expected) {
    const path = join(directory, name);
    if (!existsSync(path) || sha256File(path) !== `sha256:${hash}`)
      throw new Error(`El archivo no es el que se compiló: ${name}`);
  }
  // A file outside the list would travel with the verified ones.
  for (const name of readdirSync(directory))
    if (
      name !== "SHA256SUMS" &&
      !name.endsWith(".sig") &&
      name !== "policy.json" &&
      !expected.has(name)
    )
      throw new Error(`Archivo inesperado en el borrador: ${name}`);
  return names;
}

export function signCandidate({
  directory,
  digest,
  root = process.cwd(),
  sign = (path, version) =>
    execFileSync(
      process.execPath,
      [
        join(root, "node_modules/@tauri-apps/cli/tauri.js"),
        "signer",
        "sign",
        "--app-version",
        version,
        path,
      ],
      { stdio: "ignore", timeout: 60000 },
    ),
}) {
  const version = readVersion(root);
  const key = JSON.parse(
    readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"),
  ).plugins.updater.pubkey;
  for (const name of checkCandidate(directory, version, digest)) {
    const path = join(directory, name);
    sign(path, version);
    verifyReleasePackage(
      path,
      readFileSync(`${path}.sig`, "utf8").trim(),
      key,
      version,
    );
    console.log(`Firma válida: ${name}`);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  signCandidate({
    directory: resolve(process.argv[2]),
    digest: process.argv[3],
  });
