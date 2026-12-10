"""Verify the packaged Apple Silicon app starts against an isolated book.

Run from the repo root after npm run desktop:build. The sandbox denies access
to the normal Nexora data directory; no test data is written there.
"""
import argparse
import json
import os
import pathlib
import shutil
import sqlite3
import subprocess
import tempfile
import time

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--fixture", type=pathlib.Path, help="Copia SQLite ficticia para probar un libro existente")
parser.add_argument("--catalog", action="store_true", help="Abrir la copia desde el segundo libro del catálogo")
options = parser.parse_args()
fixture = options.fixture
if options.catalog and not fixture:
    parser.error("--catalog requiere --fixture")


def read_book(path):
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        return (
            db.execute("SELECT * FROM journal_entries ORDER BY id").fetchall(),
            db.execute("SELECT * FROM settings").fetchall(),
        )


bundle = pathlib.Path("src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Nexora.app/Contents/MacOS/nexora").resolve()
if not bundle.is_file():
    raise SystemExit("Genera primero el paquete macOS con npm run desktop:build.")
pathlib.Path(".tools/qa/final").mkdir(parents=True, exist_ok=True)
real_data = pathlib.Path.home() / "Library/Application Support/com.nexora.cashbook"
with tempfile.TemporaryDirectory(prefix="nexora-native-smoke-") as directory:
    home = pathlib.Path(directory)
    isolated_data = home / "Library/Application Support/com.nexora.cashbook"
    book_dir = isolated_data
    if options.catalog:
        primary = "00000000-0000-0000-0000-000000000000"
        selected = "80bc2566-3537-46be-8f78-89bfd7c7d41b"
        book_dir = isolated_data / "books" / selected
        book_dir.mkdir(parents=True)
        catalog = {
            "active": selected,
            "books": [{"id": primary, "alias": "Libro principal"}, {"id": selected, "alias": "Prueba de catálogo"}],
        }
        (isolated_data / "book-catalog.json").write_text(json.dumps(catalog), encoding="utf-8")
    database = book_dir / "nexora.sqlite"
    expected = ([], [])
    if fixture:
        book_dir.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(fixture, database)
        expected = read_book(database)
        if not expected[0] or len(expected[1]) != 1:
            raise ValueError("La copia de prueba debe contener un libro configurado con movimientos.")
    # Tauri's single-instance plugin uses a per-app socket in /tmp even when
    # HOME is isolated. Deny connections and writes so this process neither
    # hands off to the installed app nor replaces its socket.
    socket = "/tmp/com_nexora_cashbook_si.sock"
    resolved_socket = str(pathlib.Path(socket).resolve())
    profile = f"""(version 1)
    (allow default)
    (deny file-read* file-write* (subpath {json.dumps(str(real_data))}))
    (deny network-outbound
      (remote unix-socket (path {json.dumps(socket)}))
      (remote unix-socket (path {json.dumps(resolved_socket)})))
    (deny file-write* (literal {json.dumps(resolved_socket)}))
    """
    with open(".tools/qa/final/macos-smoke-process.log", "w") as log:
        process = subprocess.Popen(
            ["/usr/bin/sandbox-exec", "-p", profile, str(bundle)],
            env={**os.environ, "HOME": str(home), "CFFIXED_USER_HOME": str(home)},
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            marker = book_dir / "startup.log"
            deadline = time.monotonic() + 30
            startup_log = ""
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError(f"Nexora exited before startup: {process.returncode}")
                if marker.is_file():
                    startup_log = marker.read_text()
                    if "Primera consulta:" in startup_log:
                        break
                time.sleep(.2)
            else:
                raise RuntimeError("No successful first query in the isolated app; see process log.")
            assert read_book(database) == expected
            if options.catalog:
                assert not (isolated_data / "nexora.sqlite").exists()
            print(startup_log.strip())
            print(f"WKWebView consultó SQLite correctamente. Movimientos verificados: {len(expected[0])}.", flush=True)
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
