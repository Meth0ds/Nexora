import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const target = new URL("../src-tauri/resources/", import.meta.url);
const pinned = JSON.parse(
  readFileSync(new URL("pdfium-version.json", target), "utf8"),
);
const platform = pinned.platforms?.[process.platform];
if (!platform || platform.download === false) {
  console.log(
    `PDFium no se descarga en ${process.platform}: ${
      platform?.engine ?? "este motor no lo necesita"
    }.`,
  );
  process.exit(0);
}

mkdirSync(target, { recursive: true });
if (existsSync(new URL("pdfium.dll", target))) process.exit(0);
const data = await fetch(platform.url);
if (!data.ok) throw new Error("No se ha descargado PDFium");
mkdirSync(new URL("../.tools/pdfium/", import.meta.url), { recursive: true });
const { fileURLToPath } = await import("node:url");
const archive = fileURLToPath(new URL("../.tools/pdfium.tgz", import.meta.url));
const archiveBytes = Buffer.from(await data.arrayBuffer());
if (
  `sha256:${createHash("sha256").update(archiveBytes).digest("hex")}` !==
  platform.digest
)
  throw new Error("La suma de comprobación de PDFium no coincide.");
writeFileSync(archive, archiveBytes);
const extracted = fileURLToPath(new URL("../.tools/pdfium/", import.meta.url));
if (
  spawnSync("tar", ["-xzf", archive, "-C", extracted], { stdio: "inherit" })
    .status !== 0
)
  throw new Error("Error extrayendo PDFium");
writeFileSync(
  new URL("pdfium.dll", target),
  readFileSync(new URL("../.tools/pdfium/bin/pdfium.dll", import.meta.url)),
);
const license = readFileSync(
  new URL("../.tools/pdfium/LICENSE", import.meta.url),
);
writeFileSync(new URL("pdfium-license.txt", target), license);
console.log(`PDFium ${platform.release} preparado y verificado.`);
