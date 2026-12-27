"""Shared upload validation helpers."""
from __future__ import annotations

import glob
import os
import shutil
import tempfile
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException, UploadFile
from PIL import Image

MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024

_EXT_BY_TYPE = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}


def image_extension(content_type: str | None) -> str:
    ext = _EXT_BY_TYPE.get((content_type or "").lower())
    if ext is None:
        raise HTTPException(
            status_code=400, detail="Nur Bilddateien (JPG, PNG, WEBP, GIF)."
        )
    return ext


def _looks_like_image(header: bytes, ext: str) -> bool:
    if ext == ".jpg":
        return header.startswith(b"\xff\xd8\xff")
    if ext == ".png":
        return header.startswith(b"\x89PNG\r\n\x1a\n")
    if ext == ".webp":
        return len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP"
    if ext == ".gif":
        return header.startswith((b"GIF87a", b"GIF89a"))
    return False


@contextmanager
def preserve_uploads(directory: str, stem: str) -> Iterator[None]:
    """Keep the original files until the caller's DB transaction commits."""
    with ExitStack() as cleanup, ExitStack() as restore:
        backup_dir = None
        for current in Path(directory).glob(f"{glob.escape(stem)}.*"):
            if not current.is_file():
                continue  # remove_uploads reports any non-file in its error list
            if backup_dir is None:
                backup_dir = Path(cleanup.enter_context(
                    tempfile.TemporaryDirectory(prefix=".undo-", dir=directory)
                ))
            backup = backup_dir / current.name
            shutil.copy2(current, backup)
            restore.callback(os.replace, backup, current)
        yield
        restore.pop_all()


@dataclass(frozen=True)
class StagedImage:
    path: Path
    version: str

    @contextmanager
    def install(self, stem: str) -> Iterator[None]:
        """Install under the caller's DB write lock. Restore on failed commit."""
        directory = self.path.parent.parent
        target = directory / f"{stem}{self.path.suffix}"
        with preserve_uploads(str(directory), stem), ExitStack() as rollback:
            if not target.exists():
                rollback.callback(target.unlink, missing_ok=True)
            os.replace(self.path, target)
            remove_uploads(str(directory), stem, keep_path=str(target))
            yield
            rollback.pop_all()


@contextmanager
def stage_image_upload(file: UploadFile, directory: str) -> Iterator[StagedImage]:
    """Validate a private temporary copy before taking a DB write lock."""
    with file.file as source:
        ext = image_extension(file.content_type)
        os.makedirs(directory, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".upload-", dir=directory) as tmp:
            path = Path(tmp, "image" + ext)
            total = 0
            with path.open("wb") as out:
                while chunk := source.read(64 * 1024):
                    total += len(chunk)
                    if total > MAX_IMAGE_UPLOAD_BYTES:
                        raise HTTPException(
                            status_code=413, detail="Bilddatei ist zu groß (maximal 5 MB)."
                        )
                    out.write(chunk)
            # Read separately so filesystem failures don't become invalid-upload
            # errors. A matching prefix alone does not establish a valid image.
            data = path.read_bytes()
            fmt = {".jpg": "JPEG", ".png": "PNG", ".webp": "WEBP", ".gif": "GIF"}[ext]
            try:
                with Image.open(BytesIO(data), formats=[fmt]) as image:
                    image.verify()
                with Image.open(BytesIO(data), formats=[fmt]) as image:
                    image.load()
            except (OSError, SyntaxError, ValueError, Image.DecompressionBombError) as exc:
                raise HTTPException(
                    status_code=400, detail="Bilddatei ist beschädigt oder hat das falsche Format."
                ) from exc
            yield StagedImage(path=path, version=uuid4().hex)


def remove_uploads(directory: str, stem: str, keep_path: str | None = None) -> None:
    """Delete every stored ``<stem>.<ext>`` in ``directory`` except ``keep_path``.

    A file that is already gone is fine. Any other failure is raised after all
    files were tried: ids are reused, so a leftover image would show up on
    somebody else's profile or playlist.
    """
    failures: list[OSError] = []
    for path in glob.glob(os.path.join(glob.escape(directory), f"{glob.escape(stem)}.*")):
        if keep_path is not None and os.path.abspath(path) == os.path.abspath(keep_path):
            continue
        try:
            os.remove(path)
        except FileNotFoundError:
            continue
        except OSError as exc:
            failures.append(exc)
    if failures:
        raise RuntimeError(
            "Could not delete uploaded images: " + "; ".join(str(exc) for exc in failures)
        ) from failures[0]
