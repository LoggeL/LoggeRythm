"""Local word-timed inference for both the karaoke and lyrics workers.

The API process never imports this module. The GGUF and its binding ship in
the image, and each worker opens exactly one model and session for a song.
"""

from __future__ import annotations

import logging
import math
from pathlib import Path
from typing import Any

import numpy as np

from . import ASR_SR, KaraokeTranscriptionError, model_path, recognition_backend

log = logging.getLogger(__name__)
_BATCH = 8
_TARGET_SECONDS = 24
_MAX_SECONDS = 28  # Stay below the model's automatic long-form split.
_RECHECK_RUN = 32  # A single repeated token, never a repeated phrase.


def _quiet_cut(audio: np.ndarray, ideal: int, low: int, high: int) -> int:
    """Minimum 120 ms energy, slightly biased toward equal-length windows."""
    half = int(0.06 * ASR_SR)
    candidates = np.arange(low, high, ASR_SR // 100)
    energy = np.cumsum(np.square(audio[low - half : high + half + 1], dtype=np.float64))
    indices = candidates - low
    local = energy[indices + 2 * half] - energy[indices]
    penalty = ((candidates - ideal) / ASR_SR * 0.25) ** 2
    return int(candidates[np.argmin(np.log(local + 1e-8) + penalty)])


def windows(audio: np.ndarray) -> list[tuple[int, int]]:
    """Partition packed 16 kHz audio without duplicating any samples."""
    start, end = 0, len(audio)
    spans: list[tuple[int, int]] = []
    radius = int(3.75 * ASR_SR)
    while end - start > _MAX_SECONDS * ASR_SR:
        count = math.ceil((end - start) / (ASR_SR * _TARGET_SECONDS) - 0.1)
        ideal = start + round((end - start) / count)
        low = max(start + 10 * ASR_SR, ideal - radius)
        high = min(start + _MAX_SECONDS * ASR_SR, ideal + radius)
        stop = _quiet_cut(audio, ideal, low, high)
        spans.append((start, stop))
        start = stop
    spans.append((start, end))
    return spans


class _InvalidSegment(KaraokeTranscriptionError):
    """A local decode failure eligible for a shorter re-decode."""


def _words(result: Any, start: int, end: int) -> list[dict[str, Any]]:
    duration = (end - start) / ASR_SR
    if not result.words and result.text.strip():
        raise _InvalidSegment("Decoded text has no word timestamps")
    if len(result.words) > 16 + 12 * duration:
        raise _InvalidSegment("Implausible word density")
    out = []
    previous = ""
    run = 0
    for word in result.words:
        text = word.text.strip()
        if not text or len(text) > 64:
            raise _InvalidSegment("Invalid or runaway token")
        # A loop can carry perfectly valid word timestamps. Ask the model
        # again with less context instead of deleting repeated syllables.
        token = "".join(c for c in text.casefold() if c.isalnum())
        run = run + 1 if token and token == previous else 1
        previous = token
        if run >= _RECHECK_RUN:
            raise _InvalidSegment("Extreme single-token repetition")
        a, b = word.t0_ms / 1000, word.t1_ms / 1000
        if not (0 <= a < b <= duration + 0.12 and a < duration):
            raise _InvalidSegment("Word timestamp outside the audio window")
        out.append(
            {
                "text": text,
                "t": start / ASR_SR + a,
                "end": start / ASR_SR + min(b, duration),
            }
        )
    return out


def _decode(
    session: Any,
    audio: np.ndarray,
    spans: list[tuple[int, int]],
    truncated: type[Exception],
    *,
    splits_left: int = 2,
) -> list[dict[str, Any]]:
    chunks = [audio[start:end] for start, end in spans]
    if len(chunks) == 1:
        try:
            results = [session.run(chunks[0], timestamps="word")]
        except truncated as exc:
            results = [exc]
    else:
        results = session.run_batch(chunks, timestamps="word", return_exceptions=True)
    words: list[dict[str, Any]] = []
    for (start, end), result in zip(spans, results, strict=True):
        try:
            if isinstance(result, truncated):
                raise _InvalidSegment("Token budget exhausted") from result
            if isinstance(result, Exception):
                raise result
            words.extend(_words(result, start, end))
        except _InvalidSegment as exc:
            # A repeated chant can exhaust the decoder again in one half.
            # Keep good siblings and avoid recursion into tiny fragments.
            minimum = 4 if splits_left == 2 else 8
            if splits_left <= 0 or end - start < minimum * ASR_SR:
                raise KaraokeTranscriptionError(
                    f"Invalid vocal recognition at {start / ASR_SR:.2f}s: {exc}"
                ) from exc
            mid = (start + end) // 2
            radius = min(ASR_SR * 2, (end - start) // 5)
            split = _quiet_cut(audio, mid, mid - radius, mid + radius)
            log.info(
                "Re-decoding vocal window %.2f..%.2f in two parts: %s",
                start / ASR_SR,
                end / ASR_SR,
                exc,
            )
            repaired = _decode(
                session,
                audio,
                [(start, split), (split, end)],
                truncated,
                splits_left=splits_left - 1,
            )
            if not repaired:
                raise KaraokeTranscriptionError(
                    "Empty result after re-decoding a damaged window"
                ) from exc
            words.extend(repaired)
    return words


def recognize(audio: np.ndarray, *, threads: int) -> list[dict[str, Any]]:
    if audio.ndim != 1 or not audio.size or not np.isfinite(audio).all():
        raise KaraokeTranscriptionError(
            "Expected finite, non-empty mono vocals at 16 kHz"
        )
    backend = recognition_backend()
    path = model_path()
    if not path or not Path(path).is_file():
        raise KaraokeTranscriptionError(
            "KARAOKE_ASR_MODEL must point to a local Cohere Transcribe 2 GGUF"
        )
    try:
        import transcribe_cpp
    except (ImportError, OSError) as exc:
        raise KaraokeTranscriptionError(
            f"Local transcribe.cpp binding unavailable: {exc}"
        ) from exc

    if not transcribe_cpp.backend_available(backend):
        raise KaraokeTranscriptionError(
            f"The configured {backend} backend is unavailable. Check the native "
            "provider and device access for KARAOKE_ASR_BACKEND."
        )
    spans = windows(audio)
    words = []
    with transcribe_cpp.Model(path, backend=backend) as model:
        if model.device.kind != backend:
            raise KaraokeTranscriptionError(
                f"Requested {backend} recognition, loaded {model.device.kind}"
            )
        log.info("Vocal recognition on %s (%s)", backend, model.device.description)
        with model.session(n_threads=threads) as session:
            for i in range(0, len(spans), _BATCH):
                words.extend(
                    _decode(
                        session,
                        audio,
                        spans[i : i + _BATCH],
                        transcribe_cpp.OutputTruncated,
                    )
                )
    return words
