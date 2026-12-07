"""Package the plugin into com.sweeneyuk.filamentmanager.streamDeckPlugin (a zip of the .sdPlugin folder)."""
import pathlib
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent
NAME = "com.sweeneyuk.filamentmanager"
SOURCE = ROOT / f"{NAME}.sdPlugin"

with zipfile.ZipFile(ROOT / f"{NAME}.streamDeckPlugin", "w", zipfile.ZIP_DEFLATED) as archive:
    for path in sorted(SOURCE.rglob("*")):
        if path.is_file():
            archive.write(path, path.relative_to(ROOT).as_posix())
