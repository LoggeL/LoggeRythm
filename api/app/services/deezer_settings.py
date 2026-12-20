"""Write-only admin override for the server's Deezer credential."""
import base64
import os
from pathlib import Path
import re
import tempfile

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .. import config


class SettingsError(RuntimeError):
    """The encrypted setting cannot be read or committed."""


def valid_arl(value: str) -> bool:
    # Accept an opaque value only, never a Cookie header or a second cookie.
    return re.fullmatch(r"[a-zA-Z0-9._~-]{32,512}", value) is not None


def _file() -> Path:
    # Sibling of the media cache, on the persistent /data volume in Docker.
    return Path(config.STORAGE_DIR).resolve().parent / ".deezer-arl.enc"


def _cipher() -> Fernet:
    if config.JWT_SECRET in config._DEV_JWT_SECRETS:
        raise SettingsError("A private JWT_SECRET is required to store a Deezer session")
    key = HKDF(
        algorithm=hashes.SHA256(), length=32, salt=None,
        info=b"loggerythm/admin/deezer-arl/v1",
    ).derive(config.JWT_SECRET.encode())
    return Fernet(base64.urlsafe_b64encode(key))


def load_arl(environment: str) -> str:
    try:
        encrypted = _file().read_bytes()
    except FileNotFoundError:
        return environment
    except OSError as exc:
        raise SettingsError("Cannot read the saved Deezer session") from exc
    try:
        value = _cipher().decrypt(encrypted).decode("ascii")
    except (InvalidToken, UnicodeDecodeError):
        raise SettingsError("Cannot decrypt the saved Deezer session. Check JWT_SECRET.") from None
    if not valid_arl(value):
        raise SettingsError("The saved Deezer session has an invalid format")
    return value


def save_arl(value: str) -> None:
    encrypted = _cipher().encrypt(value.encode("ascii"))
    path = _file()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(dir=path.parent, prefix=path.name)
        try:
            with os.fdopen(fd, "wb") as tmp:
                tmp.write(encrypted)
                tmp.flush()
                os.fsync(tmp.fileno())
            os.replace(name, path)
        finally:
            Path(name).unlink(missing_ok=True)
    except OSError as exc:
        raise SettingsError("Cannot write the encrypted Deezer session") from exc
