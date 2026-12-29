"""One private connection per song. Only bounded batches of packed mono PCM
and word-timed recognition results cross the socket. The client owns the
windowing, repair policy, time mapping and access to song information.
"""

from __future__ import annotations

import json
import socket
import stat
import struct
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Any, NamedTuple

from .. import ASR_SR, KaraokeTranscriptionError
from ..accelerator import FAILURE, HEADER, MAX_ERROR, SOCKET_NAME, TIMEOUT_S, read_exact

if TYPE_CHECKING:
    import numpy as np

VERSION = b"LRA1"
DIRECTORY = ".asr-radeon"
MARKER = DIRECTORY + ".enabled"
BATCH = 12
MAX_SAMPLES = 28 * ASR_SR
MAX_REPLY = 1 << 20
TRUNCATED = "truncated"


class Truncated(Exception):
    """Retry this index on smaller windows, exactly as with local decoding."""


class Word(NamedTuple):
    text: str
    t0_ms: int
    t1_ms: int


class Result(NamedTuple):
    text: str
    words: list[Word]


def endpoint(storage: Path | None, backend: str) -> Path | None:
    if storage is None:
        return None
    marker = storage / MARKER
    try:
        info = marker.lstat()
    except FileNotFoundError:
        return None
    if not (
        stat.S_ISREG(info.st_mode)
        and info.st_size == len(VERSION) + 1
        and marker.read_bytes() == VERSION + b"\n"
    ):
        raise KaraokeTranscriptionError(f"Invalid Radeon recognition marker: {marker}")
    if backend != "cpu":
        raise KaraokeTranscriptionError("The private ASR worker requires KARAOKE_ASR_BACKEND=cpu")
    return storage / DIRECTORY / SOCKET_NAME


def _check_sizes(sizes: Sequence[int]) -> None:
    if not 1 <= len(sizes) <= BATCH or not all(0 < n <= MAX_SAMPLES for n in sizes):
        raise KaraokeTranscriptionError("Invalid Radeon recognition window sizes")


def receive(conn: socket.socket) -> list[np.ndarray] | None:
    import numpy as np

    header = bytearray(HEADER.size)
    if not read_exact(conn, memoryview(header), allow_end=True):
        return None
    tag, count = HEADER.unpack(header)
    if tag != VERSION or not 1 <= count <= BATCH:
        raise KaraokeTranscriptionError("Invalid Radeon recognition batch header")
    lengths = bytearray(count * 4)
    read_exact(conn, memoryview(lengths))
    sizes = struct.unpack(f"<{count}I", lengths)
    _check_sizes(sizes)
    chunks = []
    for n in sizes:
        pcm = np.empty(n, dtype="<f4")
        read_exact(conn, memoryview(pcm))
        if not np.isfinite(pcm).all():
            raise KaraokeTranscriptionError("Non-finite PCM in ASR request")
        chunks.append(pcm)
    return chunks


def respond(conn: socket.socket, results: Sequence[Any], truncated: type[Exception]) -> None:
    batch = []
    for item in results:
        if isinstance(item, truncated):
            batch.append(TRUNCATED)
        elif isinstance(item, Exception):
            raise item
        else:
            # Text without timestamps is significant to the chant repair path.
            words = [(w.text, w.t0_ms, w.t1_ms) for w in item.words]
            batch.append(("" if words else item.text, words))
    data = json.dumps(batch, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    if not 0 < len(data) <= MAX_REPLY:
        raise KaraokeTranscriptionError("Radeon recognition reply too large")
    conn.sendall(HEADER.pack(VERSION, len(data)) + data)


def _result(value: Any) -> Result | Truncated:
    if value == TRUNCATED:
        return Truncated("Token budget exhausted")
    if not (
        isinstance(value, list)
        and len(value) == 2
        and isinstance(value[0], str)
        and isinstance(value[1], list)
    ):
        raise KaraokeTranscriptionError("Malformed Radeon recognition result")
    words = []
    for w in value[1]:
        if not (
            isinstance(w, list)
            and len(w) == 3
            and isinstance(w[0], str)
            and type(w[1]) is int
            and type(w[2]) is int
        ):
            raise KaraokeTranscriptionError("Malformed Radeon word or timestamp")
        words.append(Word(*w))
    return Result(value[0], words)


def _reply(conn: socket.socket, count: int) -> list[Result | Truncated]:
    header = bytearray(HEADER.size)
    read_exact(conn, memoryview(header))
    tag, n = HEADER.unpack(header)
    if tag == FAILURE and 0 < n <= MAX_ERROR:
        error = bytearray(n)
        read_exact(conn, memoryview(error))
        raise KaraokeTranscriptionError(
            f"Radeon recognition failed: {error.decode(errors='replace')}"
        )
    if tag != VERSION or not 0 < n <= MAX_REPLY:
        raise KaraokeTranscriptionError("Invalid Radeon recognition reply header")
    data = bytearray(n)
    read_exact(conn, memoryview(data))
    try:
        batch = json.loads(data)
    except (ValueError, RecursionError) as exc:
        raise KaraokeTranscriptionError("Invalid Radeon recognition JSON") from exc
    if not isinstance(batch, list) or len(batch) != count:
        raise KaraokeTranscriptionError("Unexpected Radeon recognition batch size")
    return [_result(item) for item in batch]


class RemoteSession:
    """The subset of transcribe_cpp.Session used by the local recognizer."""

    def __init__(self, conn: socket.socket):
        self.conn = conn

    def run_batch(
        self, chunks: Sequence[np.ndarray], *, timestamps: str, return_exceptions: bool
    ) -> list[Result | Truncated]:
        if timestamps != "word" or not return_exceptions:
            raise ValueError("ASR worker requires word times and per-window errors")
        sizes = [len(c) for c in chunks]
        _check_sizes(sizes)
        if any(c.ndim != 1 or c.dtype.str != "<f4" or not c.flags.c_contiguous for c in chunks):
            raise KaraokeTranscriptionError("Expected contiguous little-endian float32 mono PCM")
        self.conn.sendall(
            HEADER.pack(VERSION, len(chunks)) + struct.pack(f"<{len(chunks)}I", *sizes)
        )
        for chunk in chunks:
            self.conn.sendall(memoryview(chunk).cast("B"))
        return _reply(self.conn, len(chunks))

    def run(self, pcm: np.ndarray, *, timestamps: str) -> Result:
        (item,) = self.run_batch([pcm], timestamps=timestamps, return_exceptions=True)
        if isinstance(item, Truncated):
            raise item
        return item


@contextmanager
def connect(path: Path) -> Iterator[RemoteSession]:
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        conn.settimeout(TIMEOUT_S)
        try:
            conn.connect(str(path))
            yield RemoteSession(conn)
        except OSError as exc:
            raise KaraokeTranscriptionError(f"Radeon ASR socket {path}: {exc}") from exc
