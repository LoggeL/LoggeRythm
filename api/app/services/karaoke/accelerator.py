"""Private, local Resurrection inference. Only one fixed-size PCM window per request.

The app owns decoding, overlap-add, progress, and cancellation. The optional
worker never receives a filename, a track ID, or any app credentials.
"""

from __future__ import annotations

import socket
import stat
import struct
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import numpy as np
    import torch

# LRV1 means stereo 44.1 kHz PCM, planar little-endian float32,
# Instrumental Resurrection, one complete STFT hop per 10 ms.
VERSION = b"LRV1"
HEADER = struct.Struct("<4sI")
FAILURE = b"FAIL"
MAX_ERROR = 512
HOP = 441
CHUNK = HOP * 1699
SOCKET_NAME = "worker.sock"
TIMEOUT_S = 90.0  # Per window, including first-use model load.


class RadeonError(RuntimeError):
    """The configured accelerator could not return a valid prediction."""


class PeerClosed(RadeonError):
    """The peer closed the connection in the middle of a frame."""


def endpoint(storage: Path | None, device: str) -> Path | None:
    if device not in ("auto", "cpu", "mps", "radeon"):
        raise ValueError("KARAOKE_SEPARATION_DEVICE must be auto, cpu, mps or radeon")
    if device in ("cpu", "mps"):
        return None
    if storage is None:
        if device == "radeon":
            raise RadeonError("The Radeon worker requires --storage-dir")
        return None
    if device == "auto":
        # A separate, operator-owned activation file outlives worker restarts.
        # Socket presence alone must never enable or disable acceleration.
        marker = storage / ".karaoke-radeon.enabled"
        try:
            info = marker.lstat()
        except FileNotFoundError:
            return None
        if not (
            stat.S_ISREG(info.st_mode)
            and info.st_size == len(VERSION) + 1
            and marker.read_bytes() == VERSION + b"\n"
        ):
            raise RadeonError(f"Invalid Karaoke accelerator marker: {marker}")
    return storage / ".karaoke-radeon" / SOCKET_NAME


def read_exact(conn: socket.socket, buffer: memoryview, *, allow_end: bool = False) -> bool:
    """Read into the caller's contiguous buffer. Only a frame boundary permits EOF."""
    rest = buffer.cast("B")
    while rest:
        n = conn.recv_into(rest)
        if not n:
            if allow_end and len(rest) == buffer.nbytes:
                return False
            raise PeerClosed(f"Radeon connection closed with {len(rest)} bytes outstanding")
        rest = rest[n:]
    return True


def read_header(conn: socket.socket, *, allow_end: bool = False) -> int | None:
    raw = bytearray(HEADER.size)
    if not read_exact(conn, memoryview(raw), allow_end=allow_end):
        return None
    tag, count = HEADER.unpack(raw)
    if tag == FAILURE and not allow_end and 0 < count <= MAX_ERROR:
        msg = bytearray(count)
        read_exact(conn, memoryview(msg))
        raise RadeonError(f"Radeon inference failed: {msg.decode('utf-8', errors='replace')}")
    if tag != VERSION or not (3 * HOP <= count <= CHUNK and count % HOP == 0):
        raise RadeonError(f"Invalid Radeon window header: {tag!r}, {count} samples")
    return count


def receive_pcm(conn: socket.socket, count: int) -> np.ndarray:
    import numpy as np

    pcm = np.empty((1, 2, count), dtype="<f4")
    read_exact(conn, memoryview(pcm))
    if not np.isfinite(pcm).all():
        raise RadeonError("Non-finite samples in Radeon window")
    return pcm


def send_pcm(conn: socket.socket, window: torch.Tensor) -> None:
    pcm = window.detach().numpy()
    if pcm.ndim != 3 or pcm.shape[:2] != (1, 2) or pcm.dtype.str != "<f4" or not pcm.flags.c_contiguous:
        raise RadeonError("Expected contiguous (1, 2, samples) float32 PCM")
    conn.sendall(HEADER.pack(VERSION, pcm.shape[2]))
    conn.sendall(memoryview(pcm).cast("B"))


class RemoteModel:
    """Callable in the same position as the native turbo-roformer forward."""

    def __init__(self, conn: socket.socket) -> None:
        self.conn = conn

    def __call__(self, window: torch.Tensor) -> torch.Tensor:
        import torch

        try:
            send_pcm(self.conn, window)
            count = read_header(self.conn)
            if count is None or count != window.shape[-1]:
                raise RadeonError(f"Radeon output length mismatch: {count} vs {window.shape[-1]}")
            return torch.from_numpy(receive_pcm(self.conn, count))
        except OSError as exc:
            raise RadeonError(f"Karaoke Radeon connection failed: {exc}") from exc


@contextmanager
def connect(path: Path) -> Iterator[RemoteModel]:
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        conn.settimeout(TIMEOUT_S)
        try:
            conn.connect(str(path))
        except OSError as exc:
            raise RadeonError(f"Karaoke Radeon socket {path}: {exc}") from exc
        yield RemoteModel(conn)
