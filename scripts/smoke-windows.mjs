// Run against the NSIS package on a fresh, GitHub-hosted Windows runner.
import { checkUpgrade } from "./check-upgrade.mjs";
import { copyFileSync, mkdirSync, renameSync } from "node:fs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { release } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { readVersion, sha256 } from "./release-safety.mjs";

assert.equal(process.platform, "win32");
assert.equal(process.arch, "x64");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");

const data = join(process.env.APPDATA, "com.nexora.cashbook");
assert.ok(!existsSync(data), `Se esperaba un perfil nuevo: ${data}`);
const bundle = resolve(
  "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis",
);
const version = readVersion();
const installers = readdirSync(bundle).filter((name) =>
  name.endsWith(`_${version}_x64-setup.exe`),
);
assert.equal(
  installers.length,
  1,
  `Se esperaba un instalador de Nexora ${version} x64`,
);
const installer = join(bundle, installers[0]);
const installDir = mkdtempSync(join(process.env.RUNNER_TEMP, "Nexora QA "));
console.log(
  `Windows NT ${release()} · ${process.arch} · ${installers[0]} · SHA-256 ${sha256(readFileSync(installer))}`,
);

// NSIS consumes the rest of the command line after /D=, including spaces.
const result = spawnSync(installer, ["/S", `/D=${installDir}`], {
  windowsVerbatimArguments: true,
  stdio: "inherit",
  timeout: 180_000,
});
if (result.error) throw result.error;
assert.equal(result.status, 0, "Falló la instalación silenciosa NSIS");
assert.ok(
  existsSync(join(installDir, "resources", "pdfium.dll")),
  "Falta PDFium",
);

await launch();
if (process.argv[2]) {
  const original = resolve(process.argv[2]);
  renameSync(data, data + ".empty");
  mkdirSync(data);
  copyFileSync(original, join(data, "nexora.sqlite"));
  await launch(original);
}

async function launch(original) {
  const app = spawn(join(installDir, "nexora.exe"), [], { stdio: "inherit" });
  const exited = once(app, "exit");
  const marker = join(data, "startup.log");
  const deadline = Date.now() + 60_000;
  try {
    let startup = "";
    while (!startup.includes("Primera consulta:")) {
      assert.ok(
        Date.now() < deadline,
        "WebView2 no completó la primera consulta al libro",
      );
      const exit = await Promise.race([exited, delay(250)]);
      assert.equal(
        exit,
        undefined,
        `La aplicación terminó durante el arranque: ${exit}`,
      );
      if (existsSync(marker)) startup = readFileSync(marker, "utf8");
    }

    if (original) return checkUpgrade(original, data);
    const database = new DatabaseSync(join(data, "nexora.sqlite"), {
      readOnly: true,
    });
    try {
      assert.equal(
        database.prepare("PRAGMA integrity_check").get().integrity_check,
        "ok",
      );
      for (const table of ["journal_entries", "settings"]) {
        assert.equal(
          database.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get()
            .total,
          0,
        );
      }
    } finally {
      database.close();
    }
    console.log(startup.trim());
    console.log(
      "Instalación NSIS y arranque WebView2 verificados con un libro SQLite vacío.",
    );
  } finally {
    // The runner is disposable. Stop the app so SQLite and WebView2 release it.
    if (app.pid && app.exitCode === null && app.signalCode === null) {
      app.kill();
      await exited;
    }
  }
}
