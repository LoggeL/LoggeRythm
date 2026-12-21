"""Shared upload validation helpers."""
from __future__ import annotations

import contextlib
import glob
import os
import tempfile

from fastapi import HTTPException, UploadFile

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


def save_image_upload(file: UploadFile, destination: str, ext: str) -> None:
    """Stream an uploaded image to disk after size and magic-byte checks."""
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".upload-", suffix=ext, dir=os.path.dirname(destination))
    total = 0
    header = b""
    try:
        with os.fdopen(fd, "wb") as out:
            while True:
                chunk = file.file.read(64 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_IMAGE_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail="Bilddatei ist zu groß (maximal 5 MB).",
                    )
                if len(header) < 16:
                    header = (header + chunk)[:16]
                out.write(chunk)
        if total == 0 or not _looks_like_image(header, ext):
            raise HTTPException(
                status_code=400,
                detail="Bilddatei passt nicht zum angegebenen Format.",
            )
        os.replace(tmp_path, destination)
    except Exception:
        with contextlib.suppress(FileNotFoundError):
            os.remove(tmp_path)
        raise
    finally:
        file.file.close()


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
