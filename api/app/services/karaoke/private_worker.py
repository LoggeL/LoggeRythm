"""Lifecycle for private, single-client Radeon workers.

Keep a tiny parent and one listening socket. Start a child only on demand.
Exiting after idle returns all mapped weights, device and allocator memory.
Any inference failure terminates the child and propagates to the supervisor.
"""

from __future__ import annotations

import fcntl
import logging
import os
import select
import signal
import socket
import stat
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Protocol, TypeVar

from . import accelerator as wire

IDLE_SECONDS = 90
log = logging.getLogger("local-radeon")


class Session(Protocol):
    def close(self) -> None: ...


T = TypeVar("T", bound=Session)


def serve(
    listener: socket.socket, factory: Callable[[], T], process: Callable[[socket.socket, T], None]
) -> None:
    signal.signal(signal.SIGALRM, signal.SIG_DFL)
    os.nice(10)
    signal.alarm(int(wire.TIMEOUT_S) - 5)
    try:
        session = factory()
    finally:
        signal.alarm(0)
    try:
        while select.select([listener], [], [], IDLE_SECONDS)[0]:
            conn, _ = listener.accept()
            with conn:
                try:
                    process(conn, session)
                except (BrokenPipeError, ConnectionResetError, wire.PeerClosed) as exc:
                    # Cancellation can interrupt an upload or a response. Each
                    # connection has its own framing, so a new one starts clean.
                    log.warning("Radeon client disconnected during inference: %s", exc)
                except Exception as exc:
                    message = f"{type(exc).__name__}: {exc}".encode()[: wire.MAX_ERROR]
                    try:
                        conn.sendall(wire.HEADER.pack(wire.FAILURE, len(message)) + message)
                    except OSError:
                        log.exception("Client could not receive the inference error")
                    raise
    finally:
        session.close()
    log.info("Idle, releasing Radeon and model memory")


def listen(directory: Path, module: str) -> None:
    os.umask(0o077)
    path = directory / wire.SOCKET_NAME
    with (directory / "worker.lock").open("a") as lock, socket.socket(socket.AF_UNIX) as listener:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            current = path.lstat()
        except FileNotFoundError:
            current = None
        if current is not None:
            if not stat.S_ISSOCK(current.st_mode):
                raise RuntimeError(f"Refusing to overwrite {path}")
            path.unlink()
        listener.bind(str(path))
        listener.listen(2)
        log.info("Listening on %s", path)
        while True:
            select.select([listener], [], [])
            fd = listener.fileno()
            subprocess.run(
                [sys.executable, "-B", "-m", module, str(fd)],
                pass_fds=(fd,),
                check=True,
            )


def run(
    directory: Path,
    module: str,
    factory: Callable[[], T],
    process: Callable[[socket.socket, T], None],
) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if len(sys.argv) == 1:
        listen(directory, module)
    else:
        with socket.socket(fileno=int(sys.argv[1])) as inherited:
            serve(inherited, factory, process)
