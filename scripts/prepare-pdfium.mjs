import {
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { sha256 } from "./release-safety.mjs";

export function verifiedArchive(bytes, digest) {
  if (sha256(bytes) !== digest)
    throw new Error("La suma de comprobación de PDFium no coincide.");
  return bytes;
}
export async function preparePdfium({
  platformName = process.platform,
  arch = process.arch,
  target = fileURLToPath(new URL("../src-tauri/resources/", import.meta.url)),
  cache = fileURLToPath(new URL("../.tools/pdfium/", import.meta.url)),
  fetchArchive = fetch,
} = {}) {
  const pinned = JSON.parse(
    readFileSync(join(target, "pdfium-version.json"), "utf8"),
  );
  const platform = pinned.platforms?.[platformName];
  if (!platform || platform.download === false) {
    console.log(
      `PDFium no se descarga en ${platformName}: ${platform?.engine ?? "este motor no lo necesita"}.`,
    );
    return;
  }
  if (arch !== "x64") throw new Error("PDFium está fijado para Windows x64.");
  mkdirSync(target, { recursive: true });
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, `${platform.digest.replace("sha256:", "")}.tgz`);
  let bytes;
  if (existsSync(archive)) {
    try {
      bytes = verifiedArchive(readFileSync(archive), platform.digest);
    } catch {
      rmSync(archive);
    }
  }
  if (!bytes) {
    const response = await fetchArchive(platform.url, {
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok)
      throw new Error(`No se ha descargado PDFium: HTTP ${response.status}`);
    bytes = verifiedArchive(
      Buffer.from(await response.arrayBuffer()),
      platform.digest,
    );
    const staged = `${archive}.${randomUUID()}.tmp`;
    try {
      writeFileSync(staged, bytes);
      renameSync(staged, archive);
    } finally {
      rmSync(staged, { force: true });
    }
  }
  // An existing DLL is never trusted by existence or by a mutable stamp. Compare
  // it with a fresh extraction of the pinned, verified archive on every build.
  const extracted = mkdtempSync(join(cache, "extract-"));
  try {
    const result = spawnSync("tar", ["-xzf", archive, "-C", extracted], {
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error("Error extrayendo PDFium");
    for (const [source, name] of [
      ["bin/pdfium.dll", "pdfium.dll"],
      ["LICENSE", "pdfium-license.txt"],
    ]) {
      const expected = readFileSync(join(extracted, source));
      const output = join(target, name);
      if (
        existsSync(output) &&
        sha256(readFileSync(output)) === sha256(expected)
      )
        continue;
      const staged = `${output}.${randomUUID()}.tmp`;
      try {
        writeFileSync(staged, expected);
        renameSync(staged, output);
      } finally {
        rmSync(staged, { force: true });
      }
    }
  } finally {
    rmSync(extracted, { recursive: true, force: true });
  }
  console.log(`PDFium ${platform.release}: archivo fijado y DLL comprobados.`);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await preparePdfium();
