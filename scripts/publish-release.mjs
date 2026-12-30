import { preparedPolicy, signedPolicy } from "./release-policy.mjs";
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  existsSync,
  statSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  rmSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  artifactNames,
  readVersion,
  sha256File,
  supportedPlatforms,
  validateManifest,
  verifyReleasePackage,
  windowsInstaller,
} from "./release-safety.mjs";

export function validateMacUpdater(path, version) {
  const script = fileURLToPath(
    new URL("./verify-macos-updater.py", import.meta.url),
  );
  try {
    execFileSync(
      process.platform === "win32" ? "python" : "python3",
      [script, path, version],
      { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" },
    );
  } catch (error) {
    throw new Error(
      `Paquete de actualización macOS inválido: ${error.stderr?.trim() || error.message}`,
      { cause: error },
    );
  }
}

// Versions up to 1.7.8 only look for updates here. It keeps no packages of its
// own: each release holds the signed manifest that points to the main repository.
export const legacyRepository = "Meth0ds/Nexora-releases";

function findRelease(run, repository, tag) {
  try {
    return JSON.parse(run(["api", `repos/${repository}/releases/tags/${tag}`]));
  } catch (error) {
    if (String(error.stderr ?? "").includes("(HTTP 404)")) return;
    throw new Error(
      "No se ha podido consultar la release anterior. Publicación detenida.",
      { cause: error },
    );
  }
}

function pointLegacy({ run, version, distribution, manifestPath }) {
  const tag = `v${version}`;
  const existing = findRelease(run, legacyRepository, tag);
  if (existing) {
    if (
      existing.draft ||
      !existing.assets?.some(({ name }) => name === "latest.json")
    )
      throw new Error(
        `Revisa ${tag} en ${legacyRepository}: no contiene el manifiesto publicado.`,
      );
    return;
  }
  run([
    "release",
    "create",
    tag,
    manifestPath,
    "--repo",
    legacyRepository,
    "--title",
    `Nexora ${version}`,
    "--notes",
    `Instaladores y novedades: https://github.com/${distribution}/releases/tag/${tag}`,
    "--latest",
  ]);
}

export function publishRelease({
  argv = process.argv.slice(2),
  env = process.env,
  root = process.cwd(),
  run,
  checkMacArchive = validateMacUpdater,
} = {}) {
  const distribution = "Meth0ds/Nexora";
  const packageVersion = readVersion(root);
  const version =
    argv.find((a) => /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(a)) ??
    packageVersion;
  if (version !== packageVersion)
    throw new Error(
      "La versión solicitada no coincide con los manifiestos del código.",
    );
  const tag = `v${version}`;
  // The private draft under test never shares the tag of the public release.
  const candidate = `candidate-${tag}`;
  const githubEnv = { ...process.env };
  for (const name of Object.keys(githubEnv)) {
    if (name.startsWith("TAURI_SIGNING_")) delete githubEnv[name];
  }
  run ??= (args) =>
    execFileSync(env.NEXORA_GH_PATH ?? "gh", args, {
      env: githubEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const policyDirectory = env.NEXORA_PREPARE_POLICY_DIR;
  const complete = argv.includes("--publish") || !!policyDirectory;
  const existing = findRelease(run, distribution, tag);
  if (argv.includes("--legacy")) {
    if (!existing || existing.draft)
      throw new Error("Publica la versión antes de avisar a las anteriores.");
    const directory = mkdtempSync(join(tmpdir(), "nexora-legacy-"));
    try {
      run([
        "release",
        "download",
        tag,
        "--repo",
        distribution,
        "--dir",
        directory,
        "--pattern",
        "latest.json",
      ]);
      const manifestPath = join(directory, "latest.json");
      const manifest = validateManifest(
        JSON.parse(readFileSync(manifestPath, "utf8")),
        version,
        distribution,
      );
      pointLegacy({ run, version, distribution, manifestPath });
      return manifest;
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  if (existing && !existing.draft)
    throw new Error(
      "Una versión publicada es inmutable. Incrementa la versión antes de distribuir cambios.",
    );
  const temporary = mkdtempSync(join(tmpdir(), "nexora-publish-"));
  try {
    const stage = join(temporary, "stage");
    mkdirSync(stage);
    const index = argv.indexOf("--from-dir");
    if (index >= 0 && (!argv[index + 1] || argv[index + 1].startsWith("--")))
      throw new Error("Falta la carpeta después de --from-dir.");
    const input =
      index >= 0 ? resolve(root, argv[index + 1]) : join(temporary, "source");
    if (index < 0) {
      mkdirSync(input);
      run([
        "release",
        "download",
        candidate,
        "--repo",
        distribution,
        "--dir",
        input,
        "--pattern",
        "*.exe",
        "--pattern",
        "*.sig",
        "--pattern",
        "*.tar.gz",
        "--pattern",
        "*.dmg",
        "--pattern",
        "Nexora-Rescate-*.zip",
        "--pattern",
        "policy.json",
      ]);
    }
    const names = artifactNames(version);
    const key = JSON.parse(
      readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"),
    ).plugins.updater.pubkey;
    const platforms = {};
    const uploadNames = new Set();
    const setup = windowsInstaller(version);
    const addManual = (directory) => {
      const signature = readFileSync(
        join(directory, setup + ".sig"),
        "utf8",
      ).trim();
      verifyReleasePackage(join(directory, setup), signature, key, version);
      for (const file of [setup, setup + ".sig"]) {
        copyFileSync(join(directory, file), join(stage, file));
        uploadNames.add(file);
      }
    };
    const addPackage = (platform, directory, filename, expectedSignature) => {
      const signature = readFileSync(
        join(directory, `${filename}.sig`),
        "utf8",
      ).trim();
      if (expectedSignature && signature !== expectedSignature)
        throw new Error(
          `La firma descargada difiere del manifiesto: ${platform}`,
        );
      verifyReleasePackage(join(directory, filename), signature, key, version);
      if (platform === "darwin-aarch64")
        checkMacArchive(join(directory, filename), version);
      const name = names[platform];
      copyFileSync(join(directory, filename), join(stage, name));
      writeFileSync(join(stage, `${name}.sig`), signature);
      uploadNames.add(name);
      uploadNames.add(`${name}.sig`);
      platforms[platform] = {
        signature,
        url: `https://github.com/${distribution}/releases/download/${tag}/${name}`,
      };
    };
    if (existing) {
      const previous = join(temporary, "previous");
      mkdirSync(previous);
      const assets = new Set(
        (existing.assets ?? []).map((asset) => asset.name),
      );
      if (assets.has("latest.json")) {
        run([
          "release",
          "download",
          tag,
          "--repo",
          distribution,
          "--dir",
          previous,
          "--pattern",
          "latest.json",
        ]);
        const manifest = validateManifest(
          JSON.parse(readFileSync(join(previous, "latest.json"), "utf8")),
          version,
          distribution,
        );
        for (const [platform, value] of Object.entries(manifest.platforms)) {
          const filename = basename(new URL(value.url).pathname);
          if (!assets.has(filename) || !assets.has(`${filename}.sig`))
            throw new Error(`Faltan artefactos anteriores: ${platform}`);
          run([
            "release",
            "download",
            tag,
            "--repo",
            distribution,
            "--dir",
            previous,
            "--pattern",
            filename,
            "--pattern",
            `${filename}.sig`,
          ]);
          if (platform === "windows-x86_64") {
            if (filename === setup) {
              // A legacy full installer must never be renamed as the lightweight package.
              if (!existsSync(join(input, names[platform])))
                throw new Error(
                  "El borrador anterior requiere un paquete ligero firmado.",
                );
              if (
                readFileSync(join(previous, setup + ".sig"), "utf8").trim() !==
                value.signature
              )
                throw new Error("Firma anterior incompatible.");
              addManual(previous);
              continue;
            }
            if (!assets.has(setup) || !assets.has(setup + ".sig"))
              throw new Error("Falta el instalador completo anterior.");
            run([
              "release",
              "download",
              tag,
              "--repo",
              distribution,
              "--dir",
              previous,
              "--pattern",
              setup,
              "--pattern",
              setup + ".sig",
            ]);
            addManual(previous);
          }
          addPackage(platform, previous, filename, value.signature);
        }
      } else if (assets.size) {
        throw new Error(
          "El borrador contiene archivos sin manifiesto comprobado. Revisa el borrador antes de continuar.",
        );
      }
    }
    const files = new Set(readdirSync(input));
    if (files.has(setup) && !files.has(names["windows-x86_64"]))
      throw new Error("Falta el paquete ligero de Windows.");
    // Rescue downloads are signed companion assets, never updater targets.
    const companions = [
      "Nexora-Rescate-Windows-x64.exe",
      "Nexora-Rescate-macOS-arm64.zip",
    ];
    const [majorVersion, minorVersion, patchVersion] = version
      .split(".")
      .map(Number);
    const needsRescue =
      majorVersion > 1 ||
      (majorVersion === 1 &&
        (minorVersion > 7 || (minorVersion === 7 && patchVersion >= 4)));
    for (const name of companions) {
      if (
        !files.has(name) &&
        !files.has(name + ".sig") &&
        !(needsRescue && complete)
      )
        continue;
      if (!files.has(name) || !files.has(name + ".sig"))
        throw new Error(`Falta la herramienta de rescate firmada: ${name}`);
      const signature = readFileSync(join(input, name + ".sig"), "utf8").trim();
      verifyReleasePackage(join(input, name), signature, key, version);
      for (const asset of [name, name + ".sig"]) {
        copyFileSync(join(input, asset), join(stage, asset));
        uploadNames.add(asset);
      }
    }
    let added = 0;
    for (const platform of supportedPlatforms) {
      const name = names[platform];
      const filename = files.has(name)
        ? name
        : platform === "darwin-aarch64" && files.has("Nexora.app.tar.gz")
          ? "Nexora.app.tar.gz"
          : null;
      if (!filename) continue;
      addPackage(platform, input, filename);
      if (platform === "windows-x86_64") {
        if (!files.has(setup) || !files.has(setup + ".sig"))
          throw new Error("Falta el instalador completo firmado de Windows.");
        addManual(input);
      }
      ++added;
      if (platform === "darwin-aarch64") {
        const dmg = `Nexora_${version}_aarch64.dmg`;
        if (!files.has(dmg))
          throw new Error(`Falta el instalador manual ${dmg}.`);
        copyFileSync(join(input, dmg), join(stage, dmg));
        uploadNames.add(dmg);
      }
    }
    if (
      platforms["windows-x86_64"] &&
      statSync(join(stage, names["windows-x86_64"])).size >=
        statSync(join(stage, setup)).size
    )
      throw new Error(
        "El paquete ligero debe ser menor que el instalador completo.",
      );
    if (!added)
      throw new Error(
        "No hay paquetes soportados y firmados para esta versión.",
      );
    if (complete && supportedPlatforms.some((platform) => !platforms[platform]))
      throw new Error(
        "La publicación requiere Windows x64 y macOS Apple Silicon en el mismo manifiesto.",
      );
    let notes;
    try {
      notes = readFileSync(join(root, `docs/releases/${version}.md`), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      notes = `Nexora ${version} · Control de cajas y tesorería en efectivo.`;
    }
    const manifest = {
      version,
      notes,
      pub_date: new Date().toISOString(),
      platforms,
    };
    validateManifest(manifest, version, distribution);
    const [major, minor, patch] = version
      .split(".")
      .map((n) => parseInt(n, 10));
    if (
      major > 1 ||
      (major === 1 && (minor > 7 || (minor === 7 && patch >= 3)))
    ) {
      if (policyDirectory) {
        const { policy, policy_signature } = signedPolicy({
          root,
          stage,
          manifest,
          key,
          env,
          temporary,
        });
        mkdirSync(policyDirectory, { recursive: true });
        writeFileSync(join(policyDirectory, "policy.json"), policy);
        writeFileSync(
          join(policyDirectory, "policy.json.sig"),
          policy_signature,
        );
        return;
      }
      const prepared =
        existsSync(join(input, "policy.json")) ||
        existsSync(join(input, "policy.json.sig"));
      Object.assign(
        manifest,
        prepared
          ? preparedPolicy({ input, stage, manifest, key })
          : signedPolicy({ root, stage, manifest, key, env, temporary }),
      );
    }
    const notesPath = join(temporary, "notes.txt");
    writeFileSync(notesPath, notes);
    const manifestPath = join(stage, "latest.json");
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    // All local and previous packages are verified before any remote mutation.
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
        "--verify-tag",
      ]);
    run([
      "release",
      "upload",
      tag,
      ...[...uploadNames].map((name) => join(stage, name)),
      "--repo",
      distribution,
      "--clobber",
    ]);
    const remote = join(temporary, "remote");
    mkdirSync(remote);
    for (const name of uploadNames) {
      run([
        "release",
        "download",
        tag,
        "--repo",
        distribution,
        "--dir",
        remote,
        "--pattern",
        name,
      ]);
      if (sha256File(join(remote, name)) !== sha256File(join(stage, name)))
        throw new Error(`La verificación remota ha fallado: ${name}`);
    }
    for (const platform of Object.keys(platforms))
      verifyReleasePackage(
        join(remote, names[platform]),
        readFileSync(join(remote, `${names[platform]}.sig`), "utf8"),
        key,
        version,
      );
    // latest.json is the final promotion pointer; never upload it with binaries.
    run([
      "release",
      "upload",
      tag,
      manifestPath,
      "--repo",
      distribution,
      "--clobber",
    ]);
    run([
      "release",
      "download",
      tag,
      "--repo",
      distribution,
      "--dir",
      remote,
      "--pattern",
      "latest.json",
    ]);
    if (
      JSON.stringify(
        JSON.parse(readFileSync(join(remote, "latest.json"), "utf8")),
      ) !== JSON.stringify(manifest)
    )
      throw new Error(
        "El manifiesto remoto no coincide. El borrador no se publicará.",
      );
    if (argv.includes("--publish")) {
      run([
        "release",
        "edit",
        tag,
        "--repo",
        distribution,
        "--draft=false",
        "--latest",
      ]);
      try {
        pointLegacy({ run, version, distribution, manifestPath });
      } catch (error) {
        throw new Error(
          `Nexora ${version} está publicada, pero las versiones anteriores a la unión de repositorios aún no la ven. Repite con --legacy.`,
          { cause: error },
        );
      }
    }
    console.log(`https://github.com/${distribution}/releases/tag/${tag}`);
    console.log(
      `Plataformas verificadas: ${Object.keys(platforms).join(", ")}`,
    );
    return manifest;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  publishRelease();
