"""Local word-timed inference for both the karaoke and lyrics workers.

The API process never imports this module. The GGUF and its binding ship in
the image. An enabled local Radeon worker reuses one session across songs.
"""

from __future__ import annotations

import logging
import math
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

import numpy as np

from . import ASR_SR, KaraokeTranscriptionError, model_path, recognition_backend
from .asr_amd import protocol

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


class _UntimedLoop(_InvalidSegment):
    """Text far denser than speech with no CTC alignment."""


def _word_key(text: str) -> str:
    return "".join(c for c in text.casefold() if c.isalnum())


def _words(result: Any, start: int, end: int) -> list[dict[str, Any]]:
    duration = (end - start) / ASR_SR
    if not result.words and result.text.strip():
        if len(_word_key(result.text)) > 45 * duration:
            raise _UntimedLoop("Runaway text without word timestamps")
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
        token = _word_key(text)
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


def _recover_untimed_loop(
    session: Any,
    audio: np.ndarray,
    start: int,
    end: int,
    truncated: type[Exception],
) -> list[dict[str, Any]]:
    """One bounded batch on a different grid for a runaway chant."""
    # A quiet cut can land on the same beat at every recursion. Use
    # equal spans of about two seconds here, without more recursion.
    count = min(5, math.ceil((end - start) / (2.5 * ASR_SR)))
    edges = [start + (end - start) * i // count for i in range(count + 1)]
    spans = list(zip(edges[:-1], edges[1:], strict=True))
    results = session.run_batch(
        [audio[a:b] for a, b in spans], timestamps="word", return_exceptions=True
    )
    out = []
    for (a, b), result in zip(spans, results, strict=True):
        if isinstance(result, truncated):
            raise KaraokeTranscriptionError(
                "Token budget exhausted on short chant"
            ) from result
        if isinstance(result, Exception):
            raise result
        words = _words(result, a, b)
        if not words:
            raise KaraokeTranscriptionError("Untimed chant still missing word times")
        out.extend(words)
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
            if (
                splits_left == 0
                and isinstance(exc, _UntimedLoop)
                and end - start >= 4 * ASR_SR
            ):
                log.info(
                    "Checking untimed chant at %.2fs on short even cuts", start / ASR_SR
                )
                words.extend(
                    _recover_untimed_loop(session, audio, start, end, truncated)
                )
                continue
            if splits_left <= 0 or end - start < 4 * ASR_SR:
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


def _active_gaps(
    audio: np.ndarray, words: list[dict[str, Any]]
) -> list[tuple[int, int, int]]:
    """Check up to two internal gaps and the two edges of the vocal track."""
    gaps = []
    previous_end = 0.0
    for i, word in enumerate(words):
        start = math.ceil(previous_end * ASR_SR)
        end = math.floor(word["t"] * ASR_SR)
        # A decoder timestamp spike can jump over words that follow.
        if (
            i
            and 8 * ASR_SR <= end - start <= _MAX_SECONDS * ASR_SR
            and previous_end == words[i - 1]["end"]
            and all(w["t"] >= word["t"] for w in words[i + 1 :])
        ):
            gaps.append((i, start, end))
        previous_end = max(previous_end, word["end"])
    # A window can lose the last or first phrase as well. Limit the
    # search to the ten seconds next to a reliable boundary. Don't look
    # far into an instrumental intro/outro or a clip with few clear words.
    if len(words) >= 8:
        first = math.floor(words[0]["t"] * ASR_SR)
        if first >= 5 * ASR_SR and all(w["t"] >= words[0]["t"] for w in words):
            gaps.append((0, max(0, first - 10 * ASR_SR), first))
        last = math.ceil(previous_end * ASR_SR)
        if previous_end == words[-1]["end"] and len(audio) - last >= 5 * ASR_SR:
            gaps.append((len(words), last, min(len(audio), last + 10 * ASR_SR)))
    if not gaps:
        return []
    # At least 60% of the 20 ms frames must be within 18 dB of the
    # 95th percentile and above -48 dBFS. Compare power before logs.
    hop = ASR_SR // 50
    frames = audio[: len(audio) // hop * hop].reshape(-1, hop)
    power = np.einsum("ij,ij->i", frames, frames) / hop
    threshold = max(10 ** (-48 / 10), np.percentile(power, 95) * 10 ** (-18 / 10))
    active = power > threshold
    inner, edges = [], []
    for i, start, end in gaps:
        edge = i in (0, len(words))
        if active[start // hop : end // hop].mean() >= (0.65 if edge else 0.60):
            (edges if edge else inner).append((i, start, end))
    inner.sort(key=lambda gap: gap[2] - gap[1], reverse=True)
    return inner[:2] + edges


def _agree(
    whole: list[dict[str, Any]], halves: list[dict[str, Any]], duration: float
) -> bool:
    """Require two different cuts to match in both wording and time."""
    if min(len(whole), len(halves)) < max(4, duration / 2):
        return False
    if whole[-1]["end"] - whole[0]["t"] < 0.55 * duration:
        return False
    left = [_word_key(w["text"]) for w in whole]
    right = [_word_key(w["text"]) for w in halves]
    blocks = SequenceMatcher(None, left, right, autojunk=False).get_matching_blocks()
    matched = [
        left[i + k]
        for i, j, count in blocks
        for k in range(count)
        if left[i + k] and abs(whole[i + k]["t"] - halves[j + k]["t"]) <= 0.8
    ]
    return len(set(matched)) >= 3 and len(matched) >= 0.55 * max(len(left), len(right))


def _confirm_edge(
    session: Any,
    audio: np.ndarray,
    start: int,
    end: int,
    at_start: bool,
    phrase: list[dict[str, Any]],
    truncated: type[Exception],
) -> bool:
    # No anchor on one side. Require the exact phrase to survive a second
    # decode with 2.5 seconds of the adjacent vocal, including word times.
    if not 4 <= len(phrase) <= 7 * (end - start) / ASR_SR:
        return False
    tokens = [_word_key(w["text"]) for w in phrase]
    if (
        phrase[-1]["end"] - phrase[0]["t"] < 1.2
        or not all(tokens)
        or len(set(tokens)) < 4
        or any(b["t"] < a["t"] for a, b in zip(phrase, phrase[1:]))
    ):
        return False
    context = 5 * ASR_SR // 2
    span = (
        (start, min(len(audio), end + context))
        if at_start
        else (max(0, start - context), end)
    )
    if span == (start, end):
        return False
    other = [
        w
        for w in _decode(session, audio, [span], truncated)
        if w["t"] >= start / ASR_SR and w["end"] <= end / ASR_SR
    ]
    if tokens != [_word_key(w["text"]) for w in other]:
        return False
    close = sum(abs(a["t"] - b["t"]) <= 0.4 for a, b in zip(phrase, other, strict=True))
    return close >= 0.8 * len(tokens)


def _recover_gaps(
    session: Any,
    audio: np.ndarray,
    words: list[dict[str, Any]],
    truncated: type[Exception],
) -> None:
    # Insert right to left so earlier indices keep pointing at the same words.
    for i, start, end in sorted(_active_gaps(audio, words), reverse=True):
        log.info(
            "Checking %.2fs of active vocals for missed words", (end - start) / ASR_SR
        )
        whole = _decode(session, audio, [(start, end)], truncated)
        duration = (end - start) / ASR_SR
        if i == 0 or i == len(words):
            agreed = _confirm_edge(session, audio, start, end, i == 0, whole, truncated)
        else:
            if len(whole) < max(4, duration / 2):
                continue
            mid = (start + end) // 2
            halves = _decode(session, audio, [(start, mid), (mid, end)], truncated)
            agreed = _agree(whole, halves, duration)
        if agreed:
            words[i:i] = whole
            log.info(
                "Recovered %d words in %.2fs of active vocals", len(whole), duration
            )


def _recognize(
    session: Any,
    audio: np.ndarray,
    truncated: type[Exception],
    batch: int,
    *,
    check_repeats: bool = False,
) -> list[dict[str, Any]]:
    spans = windows(audio)
    words = []
    for i in range(0, len(spans), batch):
        words.extend(_decode(session, audio, spans[i : i + batch], truncated))
    _recover_gaps(session, audio, words, truncated)
    if check_repeats:
        from .asr_amd.timing import verify_repeats

        verify_repeats(session, audio, spans, words, truncated)
    return words


def recognize(
    audio: np.ndarray, *, threads: int, storage_dir: Path | None = None
) -> list[dict[str, Any]]:
    if audio.ndim != 1 or not audio.size or not np.isfinite(audio).all():
        raise KaraokeTranscriptionError(
            "Expected finite, non-empty mono vocals at 16 kHz"
        )
    backend = recognition_backend()
    remote = protocol.endpoint(storage_dir, backend)
    if remote is not None:
        log.info("Vocal recognition on Radeon 780M and Zen 4")
        with protocol.connect(remote) as session:
            return _recognize(
                session, audio, protocol.Truncated, protocol.BATCH, check_repeats=True
            )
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
    with transcribe_cpp.Model(path, backend=backend) as model:
        if model.device.kind != backend:
            raise KaraokeTranscriptionError(
                f"Requested {backend} recognition, loaded {model.device.kind}"
            )
        log.info("Vocal recognition on %s (%s)", backend, model.device.description)
        with model.session(n_threads=threads) as session:
            return _recognize(session, audio, transcribe_cpp.OutputTruncated, _BATCH)
