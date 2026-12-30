import { test } from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import {
  artifactNames,
  readVersion,
  sha256,
  sha256File,
  validateManifest,
  verifyUpdaterFile,
  verifyUpdaterSignature,
} from "./release-safety.mjs";
import { preparePdfium, verifiedArchive } from "./prepare-pdfium.mjs";
import { legacyRepository, publishRelease } from "./publish-release.mjs";
import { checkCandidate, signedNames } from "./sign-candidate.mjs";

function signed(
  bytes,
  algorithm = "ED",
  pair = generateKeyPairSync("ed25519"),
) {
  const { publicKey, privateKey } = pair;
  const keyBytes = publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-32);
  const id = Buffer.from("0011223344556677", "hex");
  const key = Buffer.from(
    `untrusted comment: test key\n${Buffer.concat([Buffer.from("Ed"), id, keyBytes]).toString("base64")}\n`,
  ).toString("base64");
  const payload =
    algorithm === "ED"
      ? createHash("blake2b512").update(bytes).digest()
      : bytes;
  const signature = sign(null, payload, privateKey);
  const trusted = "timestamp:1234\tversion:1.5.1";
  const global = sign(
    null,
    Buffer.concat([signature, Buffer.from(trusted)]),
    privateKey,
  );
  const encoded = Buffer.from(
    `untrusted comment: test signature\n${Buffer.concat([Buffer.from(algorithm), id, signature]).toString("base64")}\ntrusted comment: ${trusted}\n${global.toString("base64")}\n`,
  ).toString("base64");
  return { key, signature: encoded, privateKey, publicKey, id };
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "nexora-release-test-"));
  const version = "1.5.1";
  mkdirSync(join(root, "src-tauri"));
  mkdirSync(join(root, "input"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
  writeFileSync(
    join(root, "package-lock.json"),
    JSON.stringify({ version, packages: { "": { version } } }),
  );
  writeFileSync(
    join(root, "src-tauri/Cargo.toml"),
    `[package]\nname = "nexora"\nversion = "${version}"\n`,
  );
  writeFileSync(
    join(root, "src-tauri/Cargo.lock"),
    `[[package]]\nname = "nexora"\nversion = "${version}"\n`,
  );
  const bytes = Buffer.from("test installer");
  const result = signed(bytes);
  writeFileSync(
    join(root, "src-tauri/tauri.conf.json"),
    JSON.stringify({ version, plugins: { updater: { pubkey: result.key } } }),
  );
  const name = artifactNames(version)["windows-x86_64"];
  const manual = Buffer.from("larger offline installer with webview");
  const setup = join(root, "input", name.replace("-update.exe", "-setup.exe"));
  writeFileSync(setup, manual);
  writeFileSync(setup + ".sig", signed(manual, "ED", result).signature);
  writeFileSync(join(root, "input", name), bytes);
  writeFileSync(join(root, "input", `${name}.sig`), result.signature);
  return {
    root,
    version,
    name,
    bytes,
    ...result,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("file hashing and updater signatures work across multiple read buffers", () => {
  const f = fixture();
  try {
    const file = join(f.root, "large");
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 1, 0x41);
    bytes[bytes.length - 1] = 0x42;
    writeFileSync(file, bytes);
    assert.equal(sha256File(file), sha256(bytes));
    for (const algorithm of ["Ed", "ED"]) {
      const { key, signature } = signed(bytes, algorithm);
      assert.doesNotThrow(() => verifyUpdaterFile(file, signature, key));
      bytes[bytes.length - 1] ^= 1;
      writeFileSync(file, bytes);
      assert.throws(() => verifyUpdaterFile(file, signature, key));
    }
  } finally {
    f.cleanup();
  }
});

test("updater verifies legacy and prehashed signatures and rejects tampering", () => {
  for (const algorithm of ["Ed", "ED"]) {
    const bytes = Buffer.from("real bytes, not a signature-shaped string");
    const value = signed(bytes, algorithm);
    assert.doesNotThrow(() =>
      verifyUpdaterSignature(bytes, value.signature, value.key),
    );
    assert.throws(() =>
      verifyUpdaterSignature(
        Buffer.from("changed"),
        value.signature,
        value.key,
      ),
    );
    assert.throws(() =>
      verifyUpdaterSignature(bytes, signed(bytes).signature, value.key),
    );
    const text = Buffer.from(value.signature, "base64")
      .toString()
      .replace("timestamp:1234", "timestamp:1235");
    assert.throws(() =>
      verifyUpdaterSignature(
        bytes,
        Buffer.from(text).toString("base64"),
        value.key,
      ),
    );
  }
});
test("version gate checks all manifests and lockfiles", () => {
  const f = fixture();
  try {
    assert.equal(readVersion(f.root), f.version);
    writeFileSync(
      join(f.root, "src-tauri/Cargo.lock"),
      '[[package]]\nname = "nexora"\nversion = "0.0.1"\n',
    );
    assert.throws(() => readVersion(f.root), /versiones/);
  } finally {
    f.cleanup();
  }
});
test("PDFium archive cache rejects any changed bytes", () => {
  const bytes = Buffer.from("pinned archive");
  assert.equal(verifiedArchive(bytes, sha256(bytes)), bytes);
  assert.throws(
    () => verifiedArchive(Buffer.from("stale"), sha256(bytes)),
    /comprobación/,
  );
});
test("manifest rejects wrong version, unknown platforms and foreign artifact URLs", () => {
  const f = fixture();
  try {
    const m = {
      version: f.version,
      platforms: {
        "windows-x86_64": {
          signature: f.signature,
          url: `https://github.com/Meth0ds/Nexora/releases/download/v${f.version}/${f.name}`,
        },
      },
    };
    assert.equal(validateManifest(m, f.version, "Meth0ds/Nexora"), m);
    assert.throws(() =>
      validateManifest({ ...m, version: "0.0.1" }, f.version, "Meth0ds/Nexora"),
    );
    assert.throws(() =>
      validateManifest(
        { ...m, platforms: { "darwin-x86_64": m.platforms["windows-x86_64"] } },
        f.version,
        "Meth0ds/Nexora",
      ),
    );
    assert.throws(() =>
      validateManifest(
        {
          ...m,
          platforms: {
            "windows-x86_64": {
              ...m.platforms["windows-x86_64"],
              url: "https://example.com/other.exe",
            },
          },
        },
        f.version,
        "Meth0ds/Nexora",
      ),
    );
  } finally {
    f.cleanup();
  }
});
test("network failure cannot be treated as first publication and published releases are immutable", () => {
  const f = fixture();
  try {
    let calls = 0;
    assert.throws(
      () =>
        publishRelease({
          root: f.root,
          argv: ["--from-dir", "input"],
          run: () => {
            ++calls;
            throw Object.assign(new Error("offline"), {
              stderr: "DNS failure",
            });
          },
        }),
      /consultar/,
    );
    assert.equal(calls, 1);
    calls = 0;
    assert.throws(
      () =>
        publishRelease({
          root: f.root,
          argv: ["--from-dir", "input"],
          run: () => {
            ++calls;
            return JSON.stringify({ draft: false, assets: [] });
          },
        }),
      /inmutable/,
    );
    assert.equal(calls, 1);
  } finally {
    f.cleanup();
  }
});
test("invalid signature causes no remote mutation", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.root, "input", f.name), "tampered");
    let calls = 0;
    assert.throws(
      () =>
        publishRelease({
          root: f.root,
          argv: ["--from-dir", "input"],
          run: () => {
            ++calls;
            throw Object.assign(new Error("missing"), {
              stderr: "gh: Not Found (HTTP 404)",
            });
          },
        }),
      /firma/,
    );
    assert.equal(calls, 1);
  } finally {
    f.cleanup();
  }
});
test("publisher uploads and verifies binaries before the manifest and requires both systems to publish", () => {
  const f = fixture();
  try {
    const uploads = [];
    const remote = new Map();
    const run = (args) => {
      if (args[0] === "api")
        throw Object.assign(new Error("missing"), {
          stderr: "gh: Not Found (HTTP 404)",
        });
      if (args[1] === "upload") {
        const paths = args.slice(3, args.indexOf("--repo"));
        uploads.push(paths.map((path) => basename(path)));
        for (const p of paths) remote.set(basename(p), readFileSync(p));
      }
      if (args[1] === "download") {
        const dir = args[args.indexOf("--dir") + 1];
        const name = args[args.indexOf("--pattern") + 1];
        writeFileSync(join(dir, name), remote.get(name));
      }
      return "";
    };
    const manifest = publishRelease({
      root: f.root,
      argv: ["--from-dir", "input"],
      run,
    });
    assert.deepEqual(Object.keys(manifest.platforms), ["windows-x86_64"]);
    assert.match(manifest.platforms["windows-x86_64"].url, /-update.exe$/);
    assert.ok(uploads[0].includes(f.name.replace("-update.exe", "-setup.exe")));
    assert.deepEqual(uploads.at(-1), ["latest.json"]);
    assert.ok(!uploads[0].includes("latest.json"));
    assert.throws(
      () =>
        publishRelease({
          root: f.root,
          argv: ["--from-dir", "input", "--publish"],
          run,
        }),
      /requiere Windows/,
    );
  } finally {
    f.cleanup();
  }
});
test("failure reading an existing manifest aborts before any upload", () => {
  const f = fixture();
  try {
    let mutations = 0;
    const run = (args) => {
      if (args[0] === "api")
        return JSON.stringify({
          draft: true,
          assets: [{ name: "latest.json" }],
        });
      if (args[1] === "download") throw new Error("network failed");
      ++mutations;
      return "";
    };
    assert.throws(
      () =>
        publishRelease({ root: f.root, argv: ["--from-dir", "input"], run }),
      /network failed/,
    );
    assert.equal(mutations, 0);
  } finally {
    f.cleanup();
  }
});

test("staging Windows preserves and re-verifies an existing macOS platform", () => {
  const f = fixture();
  try {
    const macBytes = Buffer.from("previous signed Mac package");
    const mac = signed(macBytes, "ED", f);
    const legacy = "Nexora.app.tar.gz";
    const previous = {
      version: f.version,
      platforms: {
        "darwin-aarch64": {
          signature: mac.signature,
          url: `https://github.com/Meth0ds/Nexora/releases/download/v${f.version}/${legacy}`,
        },
      },
    };
    const remote = new Map([
      ["latest.json", Buffer.from(JSON.stringify(previous))],
      [legacy, macBytes],
      [legacy + ".sig", Buffer.from(mac.signature)],
    ]);
    let published = false;
    let pointed = false;
    const run = (args) => {
      if (args[0] === "api" && args[1].includes("/Nexora-releases/"))
        throw Object.assign(new Error("missing"), {
          stderr: "gh: Not Found (HTTP 404)",
        });
      if (args[0] === "api")
        return JSON.stringify({
          draft: true,
          assets: [...remote.keys()].map((name) => ({ name })),
        });
      if (args[1] === "create") {
        // Installed versions only know the old repository: it points here last.
        assert.equal(published, true);
        assert.equal(args[args.indexOf("--repo") + 1], legacyRepository);
        assert.deepEqual(readFileSync(args[3]), remote.get("latest.json"));
        pointed = true;
      }
      if (args[1] === "upload")
        for (const path of args.slice(3, args.indexOf("--repo")))
          remote.set(basename(path), readFileSync(path));
      if (args[1] === "download") {
        const dir = args[args.indexOf("--dir") + 1];
        for (let i = 0; i < args.length; i++)
          if (args[i] === "--pattern") {
            const name = args[++i];
            assert.ok(remote.has(name));
            writeFileSync(join(dir, name), remote.get(name));
          }
      }
      if (args[1] === "edit") published = true;
      return "";
    };
    const manifest = publishRelease({
      root: f.root,
      argv: ["--from-dir", "input", "--publish"],
      checkMacArchive: (path, version) => {
        assert.equal(version, f.version);
        assert.deepEqual(readFileSync(path), macBytes);
      },
      run,
    });
    assert.deepEqual(Object.keys(manifest.platforms).sort(), [
      "darwin-aarch64",
      "windows-x86_64",
    ]);
    assert.match(
      manifest.platforms["darwin-aarch64"].url,
      /Nexora_1\.5\.1_aarch64\.app\.tar\.gz$/,
    );
    assert.equal(published, true);
    assert.equal(pointed, true);
  } finally {
    f.cleanup();
  }
});
test("remote byte mismatch leaves the manifest unpromoted", () => {
  const f = fixture();
  try {
    let manifestUploaded = false;
    const remote = new Map();
    const run = (args) => {
      if (args[0] === "api")
        throw Object.assign(new Error("missing"), {
          stderr: "gh: Not Found (HTTP 404)",
        });
      if (args[1] === "upload")
        for (const path of args.slice(3, args.indexOf("--repo"))) {
          const name = basename(path);
          if (name === "latest.json") manifestUploaded = true;
          remote.set(name, readFileSync(path));
        }
      if (args[1] === "download") {
        const name = args[args.indexOf("--pattern") + 1];
        writeFileSync(
          join(args[args.indexOf("--dir") + 1], name),
          Buffer.from("changed remotely"),
        );
      }
      return "";
    };
    assert.throws(
      () =>
        publishRelease({ root: f.root, argv: ["--from-dir", "input"], run }),
      /verificación remota/,
    );
    assert.equal(manifestUploaded, false);
  } finally {
    f.cleanup();
  }
});

test("existing PDFium DLL and corrupt archive cache are repaired from pinned bytes", async () => {
  const root = mkdtempSync(join(tmpdir(), "nexora-pdfium-test-"));
  try {
    const source = join(root, "source");
    const target = join(root, "resources");
    const cache = join(root, "cache");
    for (const dir of [join(source, "bin"), target, cache])
      mkdirSync(dir, { recursive: true });
    const expected = Buffer.from("verified DLL bytes");
    writeFileSync(join(source, "bin/pdfium.dll"), expected);
    writeFileSync(join(source, "LICENSE"), "license");
    const archive = join(root, "archive.tgz");
    const result = spawnSync("tar", [
      "-czf",
      archive,
      "-C",
      source,
      "bin/pdfium.dll",
      "LICENSE",
    ]);
    assert.equal(result.status, 0);
    const bytes = readFileSync(archive);
    const digest = sha256(bytes);
    const cached = join(cache, digest.replace("sha256:", "") + ".tgz");
    writeFileSync(cached, bytes);
    writeFileSync(
      join(target, "pdfium-version.json"),
      JSON.stringify({
        platforms: {
          win32: {
            release: "test",
            url: "https://example.invalid/pinned.tgz",
            digest,
          },
        },
      }),
    );
    writeFileSync(join(target, "pdfium.dll"), "old DLL");
    let downloads = 0;
    const options = {
      platformName: "win32",
      arch: "x64",
      target,
      cache,
      fetchArchive: async () => {
        ++downloads;
        return { ok: true, arrayBuffer: async () => bytes };
      },
    };
    await preparePdfium(options);
    assert.deepEqual(readFileSync(join(target, "pdfium.dll")), expected);
    assert.equal(downloads, 0);
    writeFileSync(cached, "corrupt cache");
    writeFileSync(join(target, "pdfium.dll"), "incomplete");
    await preparePdfium(options);
    assert.deepEqual(readFileSync(join(target, "pdfium.dll")), expected);
    assert.equal(downloads, 1);
    assert.equal(
      readFileSync(join(target, "pdfium-license.txt"), "utf8"),
      "license",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a signed macOS archive containing AppleDouble is rejected before upload", () => {
  const f = fixture();
  try {
    const name = artifactNames(f.version)["darwin-aarch64"];
    const path = join(f.root, "input", name);
    const tar = spawnSync(
      process.platform === "win32" ? "python" : "python3",
      [
        "-c",
        "import tarfile,sys; t=tarfile.open(sys.argv[1],'w:gz'); t.addfile(tarfile.TarInfo('._Nexora.app')); t.close()",
        path,
      ],
      { encoding: "utf8" },
    );
    assert.equal(tar.status, 0, tar.stderr);
    const { signature } = signed(readFileSync(path), "ED", f);
    writeFileSync(path + ".sig", signature);
    assert.throws(
      () =>
        publishRelease({
          root: f.root,
          argv: ["--from-dir", "input", "--publish"],
          run: (args) => {
            assert.equal(args[0], "api", "no debe mutar el remoto");
            throw Object.assign(new Error("missing release"), {
              stderr: "(HTTP 404)",
            });
          },
        }),
      /Paquete de actualización macOS inválido: .*\._Nexora\.app/,
    );
  } finally {
    f.cleanup();
  }
});

test("historical Windows manifests still resolve to their offline installer", () => {
  const f = fixture();
  try {
    const url = `https://github.com/Meth0ds/Nexora/releases/download/v${f.version}/${f.name.replace("-update.exe", "-setup.exe")}`;
    const manifest = {
      version: f.version,
      platforms: { "windows-x86_64": { signature: f.signature, url } },
    };
    assert.equal(
      validateManifest(manifest, f.version, "Meth0ds/Nexora"),
      manifest,
    );
  } finally {
    f.cleanup();
  }
});
for (const swapped of [false, true])
  test(
    swapped
      ? "reject swapped Windows signatures"
      : "stop before promotion if offline installer is missing",
    () => {
      const f = fixture();
      try {
        const setup = join(
          f.root,
          "input",
          f.name.replace("-update.exe", "-setup.exe"),
        );
        if (swapped) writeFileSync(setup + ".sig", f.signature);
        else rmSync(setup);
        assert.throws(
          () =>
            publishRelease({
              root: f.root,
              argv: ["--from-dir", "input"],
              run: (args) => {
                assert.equal(args[0], "api");
                throw Object.assign(Error("missing"), { stderr: "(HTTP 404)" });
              },
            }),
          swapped ? /firma/ : /instalador completo/,
        );
      } finally {
        f.cleanup();
      }
    },
  );

test("la política autenticada vincula canal, notas y bytes del paquete", async () => {
  const { signedPolicy } = await import("./release-policy.mjs");
  const { execFileSync } = await import("node:child_process");
  const { verifyUpdaterSignature } = await import("./release-safety.mjs");
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const root = process.cwd();
  const temporary = mkdtempSync(join(tmpdir(), "nexora-test-policy-"));
  try {
    const testKey = join(temporary, "test.key");
    execFileSync(
      process.execPath,
      [
        join(root, "node_modules/@tauri-apps/cli/tauri.js"),
        "signer",
        "generate",
        "--ci",
        "-p",
        "nexora-unit",
        "-w",
        testKey,
      ],
      { stdio: "ignore" },
    );
    const key = readFileSync(testKey + ".pub", "utf8");
    writeFileSync(join(temporary, "sample.exe"), "prueba");
    const manifest = {
      version: "1.7.3",
      notes: "Prueba",
      platforms: {
        "windows-x86_64": {
          url: "https://example.org/sample.exe",
          signature: "sample",
        },
      },
    };
    const args = {
      root,
      temporary,
      stage: temporary,
      manifest,
      key,
      env: {
        ...process.env,
        TAURI_SIGNING_PRIVATE_KEY_PATH: testKey,
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "nexora-unit",
        NEXORA_ROLLOUT: "25",
        NEXORA_REVOKED: "false",
      },
    };
    delete args.env.TAURI_SIGNING_PRIVATE_KEY;
    const { policy, policy_signature } = signedPolicy(args);
    const parsed = JSON.parse(policy);
    assert.equal(parsed.rollout, 25);
    assert.equal(parsed.packages["windows-x86_64"].size, 6);
    verifyUpdaterSignature(Buffer.from(policy), policy_signature, key);
    assert.throws(() =>
      verifyUpdaterSignature(
        Buffer.from(policy.replace("stable", "other")),
        policy_signature,
        key,
      ),
    );
    assert.throws(() =>
      signedPolicy({ ...args, env: { NEXORA_ROLLOUT: "101" } }),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("una herramienta de rescate sin firma o alterada no llega al borrador", () => {
  const f = fixture();
  try {
    const file = join(f.root, "input", "Nexora-Rescate-Windows-x64.exe");
    const actions = [];
    const publish = () =>
      publishRelease({
        root: f.root,
        argv: ["--from-dir", "input"],
        run(args) {
          if (args[0] === "api")
            throw Object.assign(new Error(), { stderr: "(HTTP 404)" });
          actions.push(args);
        },
      });
    writeFileSync(file, "alterado");
    assert.throws(publish, /rescate firmada/);
    writeFileSync(file + ".sig", f.signature);
    assert.throws(publish, /firma/i);
    assert.deepEqual(actions, []);
  } finally {
    f.cleanup();
  }
});

test("un aviso fallido en el repositorio anterior se repite sin volver a publicar", () => {
  const f = fixture();
  try {
    const manifest = {
      version: f.version,
      notes: "Notas",
      platforms: {
        "windows-x86_64": {
          signature: "firma",
          url: `https://github.com/Meth0ds/Nexora/releases/download/v${f.version}/${f.name}`,
        },
      },
    };
    const mutations = [];
    let pointed = false;
    const run = (args) => {
      if (args[0] === "api") {
        if (args[1].includes("/Nexora-releases/") && !pointed)
          throw Object.assign(new Error("missing"), {
            stderr: "gh: Not Found (HTTP 404)",
          });
        return JSON.stringify({
          draft: false,
          assets: [{ name: "latest.json" }],
        });
      }
      if (args[1] === "download") {
        assert.equal(args[args.indexOf("--repo") + 1], "Meth0ds/Nexora");
        writeFileSync(
          join(args[args.indexOf("--dir") + 1], "latest.json"),
          JSON.stringify(manifest),
        );
        return "";
      }
      mutations.push(args);
      pointed = true;
      return "";
    };
    const again = () =>
      publishRelease({ root: f.root, argv: ["--legacy"], run });
    again();
    again();
    assert.equal(mutations.length, 1);
    assert.deepEqual(mutations[0].slice(0, 3), [
      "release",
      "create",
      `v${f.version}`,
    ]);
    manifest.platforms["windows-x86_64"].url = "https://example.com/otro.exe";
    pointed = false;
    assert.throws(again, /URL de paquete/);
    assert.equal(mutations.length, 1);
  } finally {
    f.cleanup();
  }
});
test("la aplicación busca y el publicador distribuye en el mismo repositorio", () => {
  const config = JSON.parse(
    readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url)),
  );
  assert.deepEqual(config.plugins.updater.endpoints, [
    "https://github.com/Meth0ds/Nexora/releases/latest/download/latest.json",
  ]);
});

test("solo se firman los archivos exactos que se compilaron", () => {
  const directory = mkdtempSync(join(tmpdir(), "nexora-sign-"));
  const version = "9.8.7";
  const list = join(directory, "SHA256SUMS");
  const hex = (path) => sha256File(path).slice(7);
  try {
    const names = [...signedNames(version), `Nexora_${version}_aarch64.dmg`];
    for (const name of names) writeFileSync(join(directory, name), name);
    const lines = names.map((name) => `${hex(join(directory, name))}  ${name}`);
    writeFileSync(list, lines.join("\n") + "\n");
    const digest = hex(list);
    assert.deepEqual(
      checkCandidate(directory, version, digest),
      signedNames(version),
    );
    assert.throws(
      () => checkCandidate(directory, version, "0".repeat(64)),
      /no es la que se compiló/,
    );
    assert.throws(() => checkCandidate(directory, version, ""), /lista/);
    writeFileSync(join(directory, "extra.exe"), "extra");
    assert.throws(
      () => checkCandidate(directory, version, digest),
      /Archivo inesperado/,
    );
    rmSync(join(directory, "extra.exe"));
    writeFileSync(join(directory, names[0]), "cambiado");
    assert.throws(
      () => checkCandidate(directory, version, digest),
      /El archivo no es el que se compiló/,
    );
    writeFileSync(list, lines.slice(1).join("\n"));
    assert.throws(
      () => checkCandidate(directory, version, hex(list)),
      /Falta la huella/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
