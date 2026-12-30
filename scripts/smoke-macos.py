"""Verify the packaged Apple Silicon app starts against an isolated book.

Run from the repo root after npm run desktop:build. The sandbox denies access
to the normal Nexora data directory; no test data is written there.
"""
import argparse
import json
import os
import pathlib
import plistlib
import shutil
import sqlite3
import subprocess
import tempfile
import time
import uuid

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--fixture", type=pathlib.Path, help="Copia SQLite ficticia para probar un libro existente")
parser.add_argument("--catalog", action="store_true", help="Abrir la copia desde el segundo libro del catálogo")
parser.add_argument("--bundle", type=pathlib.Path, help="Paquete aislado para validar la reapertura")
parser.add_argument("--upgrade",action="store_true",help="Exigir copia previa y conservación de todas las tablas de la 1.6.4")
parser.add_argument("--from-version", choices=["1.6.4","1.7.1","1.7.2","1.7.3","1.7.4","1.7.5","1.7.6","1.7.7","1.7.8"], default="1.6.4")
parser.add_argument("--handoff", action="store_true", help="Verificar el primer arranque tras el instalador")
options = parser.parse_args()
fixture = options.fixture
if options.upgrade and not fixture:
    parser.error("--upgrade requiere --fixture")
if options.catalog and not fixture:
    parser.error("--catalog requiere --fixture")


def snapshot(path, layout=None):
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        if layout is None:
            tables = db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name <> '_sqlx_migrations'").fetchall()
            layout = {name: [r[1] for r in db.execute("SELECT * FROM pragma_table_info(?)", (name,))] for name, in tables}
        quote = lambda s: '"' + s.replace('"', '""') + '"'
        return layout, {name: db.execute("SELECT " + ",".join(map(quote, fields)) + " FROM " + quote(name) + " ORDER BY rowid").fetchall() for name, fields in layout.items()}


def read_book(path):
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        return (
            db.execute("SELECT * FROM journal_entries ORDER BY id").fetchall(),
            db.execute("SELECT * FROM settings").fetchall(),
        )


bundle = pathlib.Path("src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Nexora.app/Contents/MacOS/nexora").resolve()
if options.bundle:
    bundle=options.bundle.resolve() / "Contents/MacOS/nexora"
if not bundle.is_file():
    raise SystemExit("Genera primero el paquete macOS con npm run desktop:build.")
pathlib.Path(".tools/qa/final").mkdir(parents=True, exist_ok=True)
with (bundle.parents[1] / "Info.plist").open("rb") as info:
    metadata = plistlib.load(info)
    identity = metadata["CFBundleIdentifier"]
if identity not in ("com.nexora.cashbook","com.nexora.cashbook.review.bridge"):
    raise ValueError("Identificador de prueba desconocido")
real_data = pathlib.Path.home() / "Library/Application Support/com.nexora.cashbook"
with tempfile.TemporaryDirectory(prefix="nexora-native-smoke-") as directory:
    home = pathlib.Path(directory)
    isolated_data = home / "Library/Application Support" / identity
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
        if options.upgrade:
            with sqlite3.connect(database) as db:
                db.execute("UPDATE settings SET value=json_set(value, '$.backup_dir', ?) WHERE id=1", (str(home / "Copias"),))
        expected = read_book(database)
        if options.upgrade:
            layout, before = snapshot(database)
            with sqlite3.connect(database) as original:
                schema = {"1.6.4":8, "1.7.1":13, "1.7.2":14,"1.7.3":14,"1.7.4":14,"1.7.5":14,"1.7.6":14,"1.7.7":14,"1.7.8":14}[options.from_version]
                assert original.execute("PRAGMA user_version").fetchone()==(schema,)
        if not expected[0] or len(expected[1]) != 1:
            raise ValueError("La copia de prueba debe contener un libro configurado con movimientos.")
    if options.handoff:
        assert fixture and options.upgrade
        cache = isolated_data / "updater-v1"
        cache.mkdir()
        attempt = {"id":str(uuid.uuid4()), "from": options.from_version,
                   "target":metadata["CFBundleShortVersionString"],"restart":True,
                   "stage":"handoff","started":int(time.time()*1000)}
        (cache / "attempt.json").write_text(json.dumps(attempt))
    # Tauri's single-instance plugin uses a per-app socket in /tmp even when
    # HOME is isolated. Deny connections and writes so this process neither
    # hands off to the installed app nor replaces its socket.
    socket = "/tmp/" + identity.replace(".", "_") + "_si.sock"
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
                    if "Primera consulta:" in startup_log and (not options.handoff or not (cache/"attempt.json").exists()):
                        break
                time.sleep(.2)
            else:
                raise RuntimeError("No successful first query in the isolated app; see process log.")
            if options.handoff:
                latest = json.loads((cache / "history.json").read_text())[0]
                assert latest["id"] == attempt["id"] and latest["phase"] == "installed"
                print("Primer arranque confirmado desde",options.from_version)
            assert read_book(database) == expected
            if options.upgrade:
                _, after = snapshot(database, layout)
                assert before == after, [t for t in layout if before[t] != after[t]]
                with sqlite3.connect(database) as current:
                    after_schema=current.execute("PRAGMA user_version").fetchone()[0]
                    assert after_schema >= max(14,schema)
                snapshots = list((book_dir / "recovery").glob("*"))
                if after_schema > schema:
                    assert len(snapshots)==1
                    assert snapshot(snapshots[0],layout)[1]==before
                print(f"Verificadas {len(layout)} tablas y {len(snapshots)} copias previas.")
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
