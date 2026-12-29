"""Manage private Radeon speech recognition in one storage root."""

from __future__ import annotations

import argparse
from pathlib import Path

from app.services.compute_gate import compute_gate
from app.services.karaoke import ASR_SR, recognition_backend
from app.services.karaoke.asr_amd import protocol as wire
from scripts.karaoke_radeon import activate, prepare


def probe(path: Path) -> None:
    # Drive both slots of the pipeline and then the single-window path.
    # A successful connect alone says nothing about the model or the GPU.
    import numpy as np

    pcm = np.zeros(2 * ASR_SR, dtype="<f4")
    with wire.connect(path) as session:
        results = session.run_batch(
            [pcm, pcm[: -ASR_SR // 2]], timestamps="word", return_exceptions=True
        )
        results.append(session.run(pcm, timestamps="word"))
        for result in results:
            if isinstance(result, Exception):
                raise result
            if result.words or result.text.strip():
                raise RuntimeError("Unexpected recognition result on silence")


def configure(storage: Path, action: str) -> str:
    if not storage.is_absolute() or not storage.is_dir():
        raise ValueError("Supply the existing absolute storage directory")
    if action not in ("prepare", "check", "enable", "disable"):
        raise ValueError(f"Unknown action {action}")
    marker = storage / wire.MARKER
    path = storage / wire.DIRECTORY / wire.SOCKET_NAME
    with compute_gate(storage, label="asr-radeon-config", nice_delta=0):
        enabled = wire.endpoint(storage, "cpu") is not None
        if action == "disable":
            if enabled:
                marker.unlink()
            return "ASR Radeon marker disabled"
        prepare(path.parent, create=action == "prepare")
        if action == "prepare":
            return f"Socket directory ready at {path.parent}"
        if recognition_backend() != "cpu":
            raise ValueError("Use KARAOKE_ASR_BACKEND=cpu for private Radeon ASR")
        probe(path)
        if action == "enable" and not enabled:
            activate(marker, wire.VERSION)
            enabled = True
        return f"ASR Radeon inference verified, activation marker {'enabled' if enabled else 'disabled'}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--storage-dir", type=Path, required=True)
    parser.add_argument("action", choices=("prepare", "check", "enable", "disable"))
    args = parser.parse_args()
    print(configure(args.storage_dir, args.action))


if __name__ == "__main__":
    main()
