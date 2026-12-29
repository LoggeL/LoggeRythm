"""Check timing ambiguities on repeated syllables without changing the text."""

from __future__ import annotations

import logging
from typing import Any

import numpy as np

from .. import ASR_SR

log = logging.getLogger(__name__)

# A Conformer frame spans 80 ms. A very short repeated token can be
# attached to the tail of the preceding note, several seconds early.
_FRAME = 0.08
_SHIFT = ASR_SR // 10
Word = dict[str, Any]


def _vote(triplet: list[Word], view: list[Word]) -> Word | None:
    from ..asr import _word_key

    left, word, right = triplet
    expected = [_word_key(w["text"]) for w in triplet]
    keys = [_word_key(w["text"]) for w in view]
    candidates = []
    for i in range(1, len(view) - 1):
        if keys[i - 1 : i + 2] != expected:
            continue
        alternate = view[i]
        # Both surrounding words must still be anchored to the same passage.
        if (
            abs(view[i - 1]["t"] - left["t"]) <= 2 * _FRAME
            and abs(view[i + 1]["t"] - right["t"]) <= 2 * _FRAME
            and alternate["t"] >= word["t"] + 1.0
            and left["end"] <= alternate["t"] < alternate["end"] <= right["t"]
            and right["t"] - alternate["end"] <= 1.0
        ):
            candidates.append(alternate)
    return candidates[0] if len(candidates) == 1 else None


def verify_repeats(
    session: Any,
    pcm: np.ndarray,
    spans: list[tuple[int, int]],
    words: list[Word],
    truncated: type[Exception],
) -> None:
    """Get two independent cuts for isolated, short duplicates in long gaps.

    Limit the extra work to two windows per song. Only move a timestamp
    when both views agree on the words, the anchors and the new interval.
    An ambiguous result leaves the original prediction intact.
    """
    from ..asr import _MAX_SECONDS, _decode, _word_key

    suspects: dict[tuple[int, int], list[int]] = {}
    for i in range(1, len(words) - 1):
        left, word, right = words[i - 1 : i + 2]
        if (
            word["end"] - word["t"] > 2 * _FRAME
            or word["t"] - left["end"] < 0.5
            or right["t"] - word["end"] < 2.0
        ):
            continue
        key = _word_key(word["text"])
        following = _word_key(right["text"])
        if (
            not key
            or key != _word_key(left["text"])
            or not following
            or key == following
        ):
            continue
        for start, end in spans:
            if (
                start >= _SHIFT
                and end - start + _SHIFT <= _MAX_SECONDS * ASR_SR
                and start + _SHIFT <= left["t"] * ASR_SR
                and right["end"] * ASR_SR <= end
            ):
                suspects.setdefault((start, end), []).append(i)
                break

    def gap(span: tuple[int, int]) -> float:
        return max(words[i + 1]["t"] - words[i]["end"] for i in suspects[span])

    for start, end in sorted(suspects, key=gap, reverse=True)[:2]:
        log.info("Checking repeated word timing in window %.2fs", start / ASR_SR)
        views = [
            _decode(session, pcm, [(start + shift, end)], truncated)
            for shift in (-_SHIFT, _SHIFT)
        ]
        for i in suspects[start, end]:
            a, b = [_vote(words[i - 1 : i + 2], v) for v in views]
            if (
                a is not None
                and b is not None
                and all(
                    abs(a[field] - b[field]) <= 2 * _FRAME for field in ("t", "end")
                )
            ):
                for field in ("t", "end"):
                    words[i][field] = (a[field] + b[field]) / 2
                log.info("Confirmed repeated word at %.2fs", words[i]["t"])
