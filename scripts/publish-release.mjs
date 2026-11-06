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
    "--clobber",
  ]);
const installers = readdirSync(directory).filter((name) =>
  name.endsWith("_x64-setup.exe"),
);
if (installers.length !== 1)
  throw new Error("Debe haber exactamente un instalador x64 en la carpeta.");
const installer = installers[0];
const signature = readFileSync(
  join(directory, `${installer}.sig`),
  "utf8",
).trim();
const manifest = {
  version,
  notes: `Nexora ${version} · Control de cajas y tesorería en efectivo.`,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature,
      url: `https://github.com/${distribution}/releases/download/${tag}/${installer}`,
    },
  },
};
const manifestPath = join(directory, "latest.json");
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
const notesPath = join(directory, "release-notes.txt");
writeFileSync(
  notesPath,
  `Nexora ${version} para Windows x64.\n\nLibro de caja local, recaudaciones agrupadas, gastos, historial, copias y recuperación, informes PDF, Excel y CSV.\n\nEl instalador incluye los recursos necesarios para funcionar sin conexión. Las actualizaciones del programa se verifican mediante firma criptográfica.\n`,
);
let existing;
try {
  existing = JSON.parse(
    run(["release", "view", tag, "--repo", distribution, "--json", "isDraft"]),
  );
} catch {
  /* First publication. */
}
if (existing && !existing.isDraft)
  throw new Error(
    "Esta versión ya está publicada. Utiliza una versión nueva; no se sustituyen versiones públicas.",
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
  join(directory, installer),
  join(directory, `${installer}.sig`),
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
