"""Validate the archive independently of macOS tar, which hides AppleDouble."""
import pathlib
import plistlib
import shutil
import subprocess
import sys
import tarfile
import tempfile


def verify(archive_path, version):
    with tempfile.TemporaryDirectory(prefix="nexora-updater-") as directory:
        bundle = pathlib.Path(directory) / "Nexora.app"
        bundle.mkdir()
        entries = set()
        executable = ("Nexora.app", "Contents", "MacOS", "nexora")
        executable_verified = False
        with tarfile.open(archive_path, "r:gz") as archive:
            for entry in archive:
                parts = pathlib.PurePosixPath(entry.name).parts
                if (
                    not parts
                    or parts[0] != bundle.name
                    or any(part == ".." or part.startswith("._") for part in parts)
                    or any(character in entry.name for character in "\\:")
                    or parts in entries
                    or not (entry.isdir() or (entry.isfile() and len(parts) > 1))
                ):
                    raise ValueError(f"Entrada inesperada en el actualizador: {entry.name}")
                entries.add(parts)
                if parts == executable:
                    executable_verified = entry.isfile() and bool(entry.mode & 0o100)
                # Tauri removes the first path component when extracting.
                target = bundle.joinpath(*parts[1:])
                if entry.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with archive.extractfile(entry) as source, target.open("xb") as output:
                        shutil.copyfileobj(source, output)
                    target.chmod(entry.mode & 0o777)
        with (bundle / "Contents/Info.plist").open("rb") as info:
            metadata = plistlib.load(info)
            if metadata.get("CFBundleIdentifier") != "com.nexora.cashbook" or metadata.get("CFBundleExecutable") != "nexora":
                raise ValueError("Identidad de aplicación macOS inesperada.")
            if metadata["CFBundleShortVersionString"] != version:
                raise ValueError("La aplicación del actualizador tiene otra versión.")
        if not executable_verified:
            raise ValueError("Falta el ejecutable de Nexora en el actualizador.")
        with bundle.joinpath(*executable[1:]).open("rb") as binary:
            if binary.read(8) != bytes.fromhex("cffaedfe0c000001"):
                raise ValueError("Se esperaba un ejecutable Mach-O Apple Silicon.")
        if sys.platform == "darwin":
            subprocess.run(
                ["/usr/bin/codesign", "--verify", "--deep", "--strict", str(bundle)],
                check=True,
            )


if __name__ == "__main__":
    try:
        verify(*sys.argv[1:])
    except EOFError:
        raise SystemExit("El paquete de actualización de macOS está incompleto.")
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
