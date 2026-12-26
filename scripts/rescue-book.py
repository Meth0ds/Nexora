"""Rescate local de copias de Nexora. Python 3.10+, sin conexión ni escritura sobre el perfil."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile


def inventory(root):
    if not root.is_dir():
        return []
    books = [root]
    catalog = root / "books"
    if catalog.is_dir() and not catalog.is_symlink():
        books.extend(p for p in catalog.iterdir() if p.is_dir() and not p.is_symlink())
    copies = []
    for book in books:
        for folder in (book / "recovery", book / "backups", book / "recent-backups"):
            if not folder.is_dir() or folder.is_symlink():
                continue
            copies.extend(p for p in folder.iterdir() if not p.is_symlink()
                          and p.is_file() and p.suffix in (".sqlite", ".nexora"))
    return sorted(copies, key=lambda p: p.stat().st_mtime, reverse=True)


def inspect(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("Selecciona una copia independiente.")
    for suffix in ("-wal", "-journal", "-shm"):
        if Path(str(path) + suffix).exists():
            raise ValueError("Hay archivos auxiliares de SQLite. Usa una copia terminada.")
    with path.open("rb") as stream:
        if stream.read(8) == b"NXBK\r\n\x1a\n":
            return "Copia cifrada. Falta validar el contenido en Nexora con tu clave."
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        db.execute("PRAGMA trusted_schema=OFF")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute(
                "PRAGMA foreign_key_check").fetchone():
            raise ValueError("El archivo no supera la prueba de integridad.")
        if db.execute("SELECT COUNT(*) FROM settings").fetchone()[0] != 1:
            raise ValueError("No se encontró la configuración del libro.")
        count = db.execute("SELECT COUNT(*) FROM journal_entries").fetchone()[0]
        schema = db.execute("PRAGMA user_version").fetchone()[0]
        return f"SQLite íntegro · esquema {schema} · {count} movimientos"
    finally:
        db.close()


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.digest()


def receipts(source):
    """Comprobantes que una copia reciente comparte con otras. Las copias completas no tienen lista."""
    listing = source.with_suffix(".adjuntos")
    if not listing.is_file():
        return []
    files = []
    for name in json.loads(listing.read_text(encoding="utf-8")):
        path = source.parent / "adjuntos" / name
        if Path(name).name != name or path.is_symlink() or not path.is_file():
            raise ValueError("Faltan comprobantes de esta copia. Elige otra copia.")
        files.append(path)
    return files


def rescue(source, destination):
    status = inspect(source)
    fingerprint = digest(source)
    shared = receipts(source)
    folder = Path(tempfile.mkdtemp(prefix="Rescate-Nexora-", dir=destination))
    try:
        target = folder / ("copia" + source.suffix)
        with source.open("rb") as reader, target.open("xb") as writer:
            shutil.copyfileobj(reader, writer)
            writer.flush()
            os.fsync(writer.fileno())
        if digest(target) != fingerprint or inspect(target) != status:
            raise ValueError("La copia no coincide con el original.")
        if shared:
            folder.joinpath("adjuntos").mkdir()
        for path in shared:
            copy = folder / "adjuntos" / path.name
            shutil.copyfile(path, copy)
            if digest(copy) != digest(path):
                raise ValueError("Un comprobante no coincide con el original.")
        return target
    except BaseException:
        shutil.rmtree(folder)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    default = Path(os.getenv("APPDATA", str(Path.home() / "Library/Application Support")))
    parser.add_argument("--perfil", type=Path, default=default / "com.nexora.cashbook")
    parser.add_argument("--copia", type=Path)
    parser.add_argument("--destino", type=Path, help="Carpeta donde crear un rescate independiente")
    args = parser.parse_args()
    if args.destino and not args.copia:
        parser.error("Indica --copia para crear un rescate.")
    if args.copia:
        print(inspect(args.copia))
        if args.destino:
            print("Copia independiente verificada en", rescue(args.copia, args.destino))
    else:
        for copy in inventory(args.perfil):
            print(copy)
        print("Usa --copia para inspeccionar y --destino para duplicar sin reemplazar el libro.")
        print("Instaladores oficiales: https://github.com/Meth0ds/Nexora-releases/releases/latest")


if __name__ == "__main__":
    try:
        main()
    except (sqlite3.Error, OSError, ValueError) as error:
        sys.exit(f"Rescate detenido. {error}")
