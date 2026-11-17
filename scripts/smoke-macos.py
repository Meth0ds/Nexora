"""Verify the packaged Apple Silicon app starts against an isolated book.

Run from the repo root after npm run desktop:build. The sandbox denies access
to the normal Nexora data directory; no test data is written there.
"""
import json
import os
import pathlib
import sqlite3
import subprocess
import tempfile
import time

bundle = pathlib.Path("src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Nexora.app/Contents/MacOS/nexora").resolve()
if not bundle.is_file():
    raise SystemExit("Genera primero el paquete macOS con npm run desktop:build.")
pathlib.Path(".tools/qa/final").mkdir(parents=True, exist_ok=True)
real_data = pathlib.Path.home() / "Library/Application Support/com.nexora.cashbook"
with tempfile.TemporaryDirectory(prefix="nexora-native-smoke-") as directory:
    home = pathlib.Path(directory)
    isolated_data = home / "Library/Application Support/com.nexora.cashbook"
    profile = f'(version 1) (allow default) (deny file-read* file-write* (subpath {json.dumps(str(real_data))}))'
    with open(".tools/qa/final/macos-smoke-process.log", "w") as log:
        process = subprocess.Popen(
            ["/usr/bin/sandbox-exec", "-p", profile, str(bundle)],
            env={**os.environ, "HOME": str(home), "CFFIXED_USER_HOME": str(home)},
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            marker = isolated_data / "startup.log"
            deadline = time.monotonic() + 30
            while not marker.is_file() and time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError(f"Nexora exited before startup: {process.returncode}")
                time.sleep(.2)
            if not marker.is_file():
                raise RuntimeError("No isolated startup log; see process log.")
            with sqlite3.connect(str(isolated_data / "nexora.sqlite")) as db:
                assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
                assert db.execute("SELECT count(*) FROM journal_entries").fetchone() == (0,)
                assert db.execute("SELECT count(*) FROM settings").fetchone() == (0,)
            print(marker.read_text().strip())
            print("Packaged WKWebView invoked Rust; isolated SQLite created and validated.", flush=True)
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
