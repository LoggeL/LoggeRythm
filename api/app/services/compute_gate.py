"""Cross-process exclusive compute lock shared by heavy ML workers (Karaoke, DJ).

Both BS-RoFormer / Whisper / CTC alignment and DJ beat-tracking saturate the
server's physical CPU cores; running them simultaneously thrashes cache and
makes both jobs slower. ``compute_gate`` serializes heavy compute across
processes using an exclusive ``fcntl.flock`` on ``.compute.lock`` inside the
active storage directory. Kernel ``flock`` locks are bound to the open file
description and automatically released if a worker crashes or is SIGKILLed.
"""
from __future__ import annotations

import contextlib
import fcntl
import logging
import os
import time
from collections.abc import Iterator
from pathlib import Path

log = logging.getLogger(__name__)

LOCK_FILENAME = ".compute.lock"


def _resolve_lock_dir(lock_dir: str | Path | None) -> Path:
    if lock_dir is not None:
        return Path(lock_dir)
    # Lazy import so standalone worker subprocesses that pass lock_dir explicitly
    # do not pull in storage / SQLAlchemy during startup.
    from . import storage

    return Path(storage.storage_dir())


def _apply_nice(nice_delta: int) -> None:
    """Best-effort increase of current process niceness up to ``nice_delta``.

    Idempotent: if the process is already at or above ``nice_delta``, this is a
    no-op so repeated calls inside a long-lived worker do not keep stepping
    niceness up toward 19. Only intended for worker subprocesses (pass
    ``nice_delta=0`` when holding the gate from the main API process).
    """
    if nice_delta <= 0 or not hasattr(os, "nice"):
        return
    try:
        current = os.nice(0)
        target = min(19, int(nice_delta))
        if current < target:
            os.nice(target - current)
    except OSError:
        # Niceness adjustment is strictly best-effort (e.g. restricted containers).
        pass


@contextlib.contextmanager
def compute_gate(
    lock_dir: str | Path | None = None,
    *,
    label: str = "ml",
    nice_delta: int = 10,
) -> Iterator[Path]:
    """Acquire the exclusive cross-process ML compute lock.

    Args:
        lock_dir: Directory containing ``.compute.lock``. Defaults to
            ``storage.storage_dir()``. Created if it does not exist.
        label: Diagnostic label for wait/hold log messages.
        nice_delta: Target niceness floor inside worker subprocesses (0 disables
            niceness adjustment — recommended when invoked from the API process).

    Yields:
        Path to the held lock file.
    """
    directory = _resolve_lock_dir(lock_dir)
    directory.mkdir(parents=True, exist_ok=True)
    lock_path = directory / LOCK_FILENAME

    _apply_nice(nice_delta)

    wait_started = time.monotonic()
    fh = open(lock_path, "a+", encoding="utf-8")
    try:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        waited = time.monotonic() - wait_started
        if waited >= 0.25:
            log.info("compute_gate[%s]: acquired %s after %.2fs wait", label, lock_path, waited)
        try:
            yield lock_path
        finally:
            try:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
    finally:
        fh.close()
