import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
const source = "Meth0ds/Nexora";
const distribution = "Meth0ds/Nexora-releases";
const version =
  process.argv.find((a) => /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(a)) ??
  JSON.parse(readFileSync("package.json", "utf8")).version;
const tag = `v${version}`;
const gh = process.env.NEXORA_GH_PATH ?? "gh";
function run(args) {
  return execFileSync(gh, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
const index = process.argv.indexOf("--from-dir");
const directory =
  index >= 0
    ? resolve(process.argv[index + 1])
    : resolve(".tools", "publish", tag);
mkdirSync(directory, { recursive: true });
if (index < 0)
  run([
    "release",
    "download",
    tag,
    "--repo",
    source,
    "--dir",
    directory,
    "--pattern",
    "*.exe",
    "--pattern",
    "*.sig",
    "--pattern",
    "*.tar.gz",
    "--pattern",
    "*.dmg",
    "--clobber",
  ]);
const files = new Set(readdirSync(directory));
const baseUrl = `https://github.com/${distribution}/releases/download/${tag}`;
const platforms = {};
const uploads = [];
const windowsInstaller = `Nexora_${version}_x64-setup.exe`;
if (files.has(windowsInstaller)) {
  if (!files.has(`${windowsInstaller}.sig`))
    throw new Error(`Falta la firma ${windowsInstaller}.sig de Windows.`);
  platforms["windows-x86_64"] = {
    signature: readFileSync(
      join(directory, `${windowsInstaller}.sig`),
      "utf8",
    ).trim(),
    url: `${baseUrl}/${windowsInstaller}`,
  };
  uploads.push(
    join(directory, windowsInstaller),
    join(directory, `${windowsInstaller}.sig`),
  );
}
const macArchive = "Nexora.app.tar.gz";
if (files.has(macArchive)) {
  if (!files.has(`${macArchive}.sig`))
    throw new Error(`Falta la firma ${macArchive}.sig de macOS.`);
  platforms["darwin-aarch64"] = {
    signature: readFileSync(join(directory, `${macArchive}.sig`), "utf8").trim(),
    url: `${baseUrl}/${macArchive}`,
  };
  uploads.push(
    join(directory, macArchive),
    join(directory, `${macArchive}.sig`),
  );
  const diskImage = `Nexora_${version}_aarch64.dmg`;
  if (files.has(diskImage)) uploads.push(join(directory, diskImage));
}
if (Object.keys(platforms).length === 0)
  throw new Error(
    "No hay artefactos que publicar: se esperaba un instalador de Windows o un paquete .app.tar.gz de macOS.",
  );
const previousDirectory = join(directory, "previous");
let previous = {};
try {
  mkdirSync(previousDirectory, { recursive: true });
  run([
    "release",
    "download",
    tag,
    "--repo",
    distribution,
    "--dir",
    previousDirectory,
    "--pattern",
    "latest.json",
    "--clobber",
  ]);
  previous = JSON.parse(
    readFileSync(join(previousDirectory, "latest.json"), "utf8"),
  );
} catch {
  /* Primera publicación de esta versión. */
}
let releaseNotes;
try {
  releaseNotes = readFileSync(`docs/releases/${version}.md`, "utf8");
} catch {
  releaseNotes = `Nexora ${version} · Control de cajas y tesorería en efectivo.`;
}
const manifest = {
  version,
  notes: releaseNotes,
  pub_date: new Date().toISOString(),
  platforms: { ...(previous.platforms ?? {}), ...platforms },
};
const manifestPath = join(directory, "latest.json");
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
const notesPath = join(directory, "release-notes.txt");
writeFileSync(notesPath, releaseNotes);
let existing;
try {
  existing = JSON.parse(
    run(["release", "view", tag, "--repo", distribution, "--json", "isDraft"]),
  );
} catch {
  /* First publication. */
}
if (existing && !existing.isDraft)
  console.log(
    `La versión ${version} ya está publicada: se actualizan los artefactos sin sustituir versiones anteriores.`,
  );
if (!existing)
  run([
    "release",
    "create",
    tag,
    "--repo",
    distribution,
    "--title",
    `Nexora ${version}`,
    "--notes-file",
    notesPath,
    "--draft",
  ]);
run([
  "release",
  "upload",
  tag,
  ...uploads,
  manifestPath,
  "--repo",
  distribution,
  "--clobber",
]);
if (process.argv.includes("--publish"))
  run([
    "release",
    "edit",
    tag,
    "--repo",
    distribution,
    "--draft=false",
    "--latest",
  ]);
console.log(`https://github.com/${distribution}/releases/tag/${tag}`);
console.log(`Plataformas en latest.json: ${Object.keys(manifest.platforms).join(", ")}`);
