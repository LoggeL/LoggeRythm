"""Manage the optional local Karaoke worker from the app container.

Run as python -m scripts.karaoke_radeon --storage-dir /data/storage ACTION.
Activation waits for the shared compute gate and tests a full window.
No media files, API requests, credentials or database are needed.
"""

from __future__ import annotations

import argparse
import os
import stat
import tempfile
from pathlib import Path

from app.services.compute_gate import compute_gate
from app.services.karaoke import accelerator as wire

WORKER_UID = 65532
WORKER_GID = 65532


def prepare(directory: Path, *, create: bool) -> None:
    if create:
        try:
            directory.mkdir(mode=0o700)
        except FileExistsError:
            # Never change an existing directory. Check it below instead.
            pass
        else:
            os.chown(directory, WORKER_UID, WORKER_GID, follow_symlinks=False)
    info = directory.lstat()
    if not (
        stat.S_ISDIR(info.st_mode)
        and stat.S_IMODE(info.st_mode) == 0o700
        and (info.st_uid, info.st_gid) == (WORKER_UID, WORKER_GID)
    ):
        raise RuntimeError(f"Expected a private 0700 directory owned by the Radeon worker at {directory}")


def probe(path: Path) -> None:
    # Exercise the actual graph, including STFT, mask and inverse transform.
    # A listening socket by itself cannot establish model readiness.
    n = wire.CHUNK
    with wire.connect(path) as runner:
        runner.conn.sendall(wire.HEADER.pack(wire.VERSION, n))
        runner.conn.sendall(bytes(n * 2 * 4))
        if wire.read_header(runner.conn) != n:
            raise wire.RadeonError("Unexpected Radeon probe window length")
        if wire.receive_pcm(runner.conn, n).any():
            raise wire.RadeonError("Expected silence for a silent input window")


def activate(marker: Path, version: bytes = wire.VERSION) -> None:
    # Install the complete version atomically, without replacing an existing file.
    with tempfile.NamedTemporaryFile(dir=marker.parent, prefix=".radeon-probe-") as tmp:
        tmp.write(version + b"\n")
        tmp.flush()
        os.fsync(tmp.fileno())
        os.link(tmp.name, marker)


def configure(storage: Path, action: str) -> str:
    if not storage.is_absolute() or not storage.is_dir():
        raise ValueError("Supply the existing absolute storage directory")
    if action not in ("prepare", "check", "enable", "disable"):
        raise ValueError(f"Unknown action {action}")
    marker = storage / ".karaoke-radeon.enabled"
    path = wire.endpoint(storage, "radeon")
    assert path is not None
    with compute_gate(storage, label="radeon-config", nice_delta=0):
        enabled = wire.endpoint(storage, "auto") is not None
        if action == "disable":
            if enabled:
                marker.unlink()
            return "Radeon marker disabled"
        prepare(path.parent, create=action == "prepare")
        if action == "prepare":
            return f"Socket directory ready at {path.parent}"
        if action == "enable" and os.getenv("KARAOKE_SEPARATION_DEVICE", "auto").strip().lower() != "auto":
            raise ValueError("Use KARAOKE_SEPARATION_DEVICE=auto for marker-based activation")
        probe(path)
        if action == "enable" and not enabled:
            activate(marker)
            enabled = True
        return f"Radeon window verified, activation marker {'enabled' if enabled else 'disabled'}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--storage-dir", type=Path, required=True)
    parser.add_argument("action", choices=("prepare", "check", "enable", "disable"))
    args = parser.parse_args()
    print(configure(args.storage_dir, args.action))


if __name__ == "__main__":
    main()
