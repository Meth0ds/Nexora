// Disposable Windows runner only. Never point this script at a user profile.
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import {
  readVersion,
  sha256File,
  verifyReleasePackage,
} from "./release-safety.mjs";
import { checkUpgrade, snapshot } from "./check-upgrade.mjs";

assert.equal(process.platform, "win32");
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
assert.equal(process.env.GITHUB_ACTIONS, "true");
const current = readVersion(),
  previous = process.env.PREVIOUS;
assert.match(previous, /^\d+\.\d+\.\d+$/);
const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const home = join(process.env.APPDATA, config.identifier);
const cache = join(process.env.LOCALAPPDATA, config.identifier, "updater-v1");
const dir = join(process.env.RUNNER_TEMP, "NexoraQA");
const exe = join(dir, "nexora.exe");
const fixture = resolve("candidate/synthetic.sqlite");
const book = join(home, "nexora.sqlite");
assert(!existsSync(home) && !existsSync(cache) && !existsSync(dir));
function install(version, kind) {
  const file = resolve("candidate", `Nexora_${version}_x64-${kind}.exe`);
  verifyReleasePackage(
    file,
    readFileSync(file + ".sig", "utf8").trim(),
    config.plugins.updater.pubkey,
    version,
  );
  console.log(version, kind, sha256File(file));
  const result = spawnSync(file, ["/S", "/D=" + dir], {
    windowsVerbatimArguments: true,
    timeout: 180000,
    stdio: "inherit",
  });
  assert.equal(result.status, 0, String(result.error));
  assert(existsSync(join(dir, "resources", "pdfium.dll")));
  if (version === current) {
    const installed = join(dir, "rescue", "Nexora-Rescate-Windows-x64.exe");
    const portable = resolve("candidate/Nexora-Rescate-Windows-x64.exe");
    verifyReleasePackage(
      portable,
      readFileSync(portable + ".sig", "utf8").trim(),
      config.plugins.updater.pubkey,
      version,
    );
    assert.equal(sha256File(installed), sha256File(portable));
  }
  const v = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "(Get-Item -LiteralPath $env:QA_EXE).VersionInfo.FileVersion",
    ],
    { encoding: "utf8", env: { ...process.env, QA_EXE: exe } },
  );
  assert.equal(v.stdout.trim().split(".").slice(0, 3).join("."), version);
}
async function launch(attempt) {
  const marker = join(home, "startup.log");
  rmSync(marker, { force: true });
  const app = spawn(exe, [], { stdio: "inherit" });
  const exit = once(app, "exit");
  try {
    for (let i = 0; i < 240; i++) {
      assert.equal(app.exitCode, null);
      if (
        existsSync(marker) &&
        readFileSync(marker, "utf8").includes("Primera consulta:") &&
        (!attempt || !existsSync(join(cache, "attempt.json")))
      ) {
        if (attempt) {
          const [event] = JSON.parse(
            readFileSync(join(cache, "history.json"), "utf8"),
          );
          assert.equal(event.id, attempt.id);
          assert.equal(event.phase, "installed");
        }
        return;
      }
      await sleep(250);
    }
    assert.fail("Sin primera consulta o verificación del libro");
  } finally {
    if (app.exitCode === null) {
      app.kill();
      await exit;
    }
  }
}
install(previous, "setup");
mkdirSync(home, { recursive: true });
copyFileSync(fixture, book);
const db = new DatabaseSync(book);
db.prepare(
  "UPDATE settings SET value=json_set(value, '$.backup_dir', ?) WHERE id=1",
).run(join(process.env.RUNNER_TEMP, "Copias"));
db.close();
copyFileSync(book, fixture);
await launch();
checkUpgrade(fixture, home);
const before = snapshot(book);
const attempt = {
  id: randomUUID(),
  stage: "handoff",
  from: previous,
  target: current,
  restart: false,
  started: Date.now(),
};
mkdirSync(cache, { recursive: true });
writeFileSync(join(cache, "attempt.json"), JSON.stringify(attempt));
install(current, "update");
const hash = sha256File(exe);
await launch(attempt);
assert.deepEqual(snapshot(book, before.layout).rows, before.rows);
console.log("Conservadas", before.layout.length, "tablas desde", previous);
renameSync(home, home + ".upgraded");
install(current, "setup");
assert.equal(sha256File(exe), hash);
await launch();
assert.equal(snapshot(book).rows.get('"journal_entries"').length, 0);
renameSync(home, home + ".empty");
mkdirSync(home);
copyFileSync(fixture, book);
await launch();
checkUpgrade(fixture, home);

// Run the independent executable with the main app stopped.
const rescue = spawn(resolve("candidate/Nexora-Rescate-Windows-x64.exe"), [], {
  stdio: "inherit",
});
const done = once(rescue, "exit");
try {
  assert(Number.isInteger(rescue.pid));
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `$app = Get-Process -Id ${rescue.pid}; for ($i=0; $i -lt 60; $i++) {
      $app.Refresh()
      if ($app.HasExited) { exit 1 }
      if ($app.MainWindowTitle -eq "Nexora Rescate" -and $app.Responding) {
        Write-Output $app.MainWindowTitle
        exit 0
      }
      Start-Sleep -Milliseconds 500
    }; exit 2`,
    ],
    { encoding: "utf8", timeout: 45000 },
  );
  assert.equal(result.status, 0, String(result.stderr));
  await sleep(2500);
  assert.equal(rescue.exitCode, null);
  console.log("Ventana de Rescate abierta en Windows");
} finally {
  if (rescue.exitCode === null) rescue.kill();
  await done;
}
checkUpgrade(fixture, home);
