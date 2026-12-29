"""One model and session shared by successive requests on this host only."""

from __future__ import annotations

import ctypes
import logging
import os
import signal
import socket
import time
from contextlib import ExitStack
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .. import model_path, private_worker
from . import protocol as wire

if TYPE_CHECKING:
    import numpy as np


SOCKET_DIR = Path("/run/asr")
log = logging.getLogger("asr-radeon")


def check_native() -> None:
    # The GGML backend identifies as CPU even with the custom Radeon encoder.
    # Require our library and both kernels. A CPU-only binding is an error.
    import transcribe_cpp as tc

    for key in ("LGR_ASR_ZEN", "LGR_ASR_PIPELINE"):
        if os.environ.get(key) != "1":
            raise RuntimeError(f"ASR worker requires {key}=1")
    if not Path(os.environ["LGR_ASR_SHADERS"]).is_dir():
        raise RuntimeError("Missing compiled LGR_ASR_SHADERS directory")
    if not model_path() or not Path(model_path()).is_file():
        raise RuntimeError("KARAOKE_ASR_MODEL must point to a local GGUF")
    if not tc.backend_available("cpu"):
        raise RuntimeError("Cohere 2 CPU frontend unavailable")
    # Verify the library actually selected by the pinned Python binding.
    if not Path(os.environ["TRANSCRIBE_LIBRARY"]).samefile(tc.library_path()):
        raise RuntimeError("Unexpected transcribe.cpp library loaded")
    if ctypes.CDLL(tc.library_path()).lgr_asr_version() != 1:
        raise RuntimeError("Expected the LoggeRythm Radeon recognition library v1")


class Session:
    def __init__(self) -> None:
        check_native()
        import transcribe_cpp as tc

        self.stack = ExitStack()
        with self.stack as stack:
            model = stack.enter_context(tc.Model(model_path(), backend="cpu"))
            if model.device.kind != "cpu":
                raise RuntimeError("Expected the CPU frontend in the Radeon worker")
            self.core = stack.enter_context(model.session(n_threads=8))
            self.stack = stack.pop_all()

    def close(self) -> None:
        self.stack.close()

    def infer(self, chunks: list[np.ndarray]) -> list[Any]:
        import transcribe_cpp as tc

        if len(chunks) == 1:
            try:
                return [self.core.run(chunks[0], timestamps="word")]
            except tc.OutputTruncated as exc:
                return [exc]
        return self.core.run_batch(chunks, timestamps="word", return_exceptions=True)


def process(conn: socket.socket, session: Session) -> None:
    import transcribe_cpp as tc

    conn.settimeout(wire.TIMEOUT_S)
    begin = time.monotonic()
    windows = 0
    while (chunks := wire.receive(conn)) is not None:
        # A stuck native call must never hold the device indefinitely.
        signal.alarm(int(wire.TIMEOUT_S) - 5)
        try:
            results = session.infer(chunks)
        finally:
            signal.alarm(0)
        if len(results) != len(chunks):
            raise RuntimeError("Cohere 2 returned the wrong number of results")
        wire.respond(conn, results, tc.OutputTruncated)
        windows += len(chunks)
    log.info("Recognized %d vocal windows in %.3f s", windows, time.monotonic() - begin)


if __name__ == "__main__":
    private_worker.run(SOCKET_DIR, "app.services.karaoke.asr_amd.server", Session, process)
