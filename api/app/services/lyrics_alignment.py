"""Put a transcription's word timings under provider lyrics.

Provider lyrics (lrclib) have the right words but only line timestamps; the
Whisper transcription has word timestamps but mishears words. Both describe the
same recording, so their words are matched in order, each within the time window
of its provider line.

The provider lines are returned with the same count, text and ``t`` (line
translations are checked against exactly those); a line only gains ``words``.
A line of which too few words were heard gains none and stays line-timed.
"""
from __future__ import annotations

import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import lru_cache

# How far a heard word may lie outside the window of its provider line.
_SLACK_SECONDS = 5.0
_LAST_LINE_SECONDS = 15.0
# Misheard spellings ("cryin" / "crying") count; short words must be exact.
_FUZZY_MIN_CHARS = 4
_MIN_SIMILARITY = 0.75
_FUZZY_SCORE = 0.7
# Breaks ties towards the occurrence of a repeated word inside its own line.
_IN_WINDOW_BONUS = 0.05
_IN_WINDOW_SECONDS = 0.5
# Share of a line's words that must have been heard before it is word-timed.
_MIN_LINE_MATCH = 0.5


@dataclass(frozen=True)
class _Written:
    line: int
    index: int
    norm: str
    opens: float
    closes: float


@dataclass(frozen=True)
class _Heard:
    norm: str
    start: float
    end: float


def _normalize(word: str) -> str:
    decomposed = unicodedata.normalize("NFKD", word.casefold())
    return "".join(char for char in decomposed if char.isalnum())


@lru_cache(maxsize=65536)
def _similarity(written: str, heard: str) -> float:
    if written == heard:
        return 1.0
    if min(len(written), len(heard)) < _FUZZY_MIN_CHARS:
        return 0.0
    ratio = SequenceMatcher(None, written, heard, autojunk=False).ratio()
    return _FUZZY_SCORE if ratio >= _MIN_SIMILARITY else 0.0


def _heard_words(transcription: list[dict]) -> list[_Heard]:
    heard: list[_Heard] = []
    for number, line in enumerate(transcription):
        words = line.get("words")
        if not isinstance(words, list):
            raise ValueError(f"Transcription line {number} carries no word timings.")
        for word in words:
            norm = _normalize(str(word["text"]))
            if norm:
                heard.append(
                    _Heard(norm, float(word["t"]), float(word["end"]))
                )
    return sorted(heard, key=lambda word: word.start)


def _next_start(lines: list[dict], index: int) -> float:
    """When the line after ``lines[index]`` starts."""
    start = float(lines[index]["t"])
    for line in lines[index + 1 :]:
        if float(line["t"]) > start:
            return float(line["t"])
    return start + _LAST_LINE_SECONDS


def _match(written: list[_Written], heard: list[_Heard]) -> dict[int, _Heard]:
    """Longest in-order matching of written to heard words, by written position."""
    skip_written, skip_heard, take = 1, 2, 3
    previous = [0.0] * (len(heard) + 1)
    steps: list[bytearray] = []
    for word in written:
        current = [0.0] * (len(heard) + 1)
        step = bytearray(len(heard) + 1)
        for j, candidate in enumerate(heard, start=1):
            best, move = previous[j], skip_written
            if current[j - 1] > best:
                best, move = current[j - 1], skip_heard
            if word.opens - _SLACK_SECONDS <= candidate.start <= word.closes + _SLACK_SECONDS:
                score = _similarity(word.norm, candidate.norm)
                if score:
                    if (
                        word.opens - _IN_WINDOW_SECONDS
                        <= candidate.start
                        <= word.closes + _IN_WINDOW_SECONDS
                    ):
                        score += _IN_WINDOW_BONUS
                    if previous[j - 1] + score > best:
                        best, move = previous[j - 1] + score, take
            current[j], step[j] = best, move
        steps.append(step)
        previous = current

    matched: dict[int, _Heard] = {}
    i, j = len(written), len(heard)
    while i and j:
        move = steps[i - 1][j]
        if move == take:
            matched[i - 1] = heard[j - 1]
            i, j = i - 1, j - 1
        elif move == skip_written:
            i -= 1
        else:
            j -= 1
    return matched


def _spread(words: list[str], start: float, end: float) -> list[tuple[float, float]]:
    """Share ``start``…``end`` among unheard words by their length."""
    weights = [max(1, len(_normalize(word))) for word in words]
    total = sum(weights)
    spans: list[tuple[float, float]] = []
    passed = 0
    for weight in weights:
        left = start + (end - start) * passed / total
        passed += weight
        spans.append((left, start + (end - start) * passed / total))
    return spans


def _time_line(
    words: list[str],
    heard: dict[int, _Heard],
    line_start: float,
    next_start: float,
) -> list[dict]:
    """Timings for every word of a line; unheard words fill the gaps between
    heard ones, at the pace the heard words of this line were sung."""
    anchors = sorted(heard)
    sung = sum(heard[i].end - heard[i].start for i in anchors)
    pace = sung / sum(len(heard[i].norm) for i in anchors)
    spans: list[tuple[float, float]] = [(0.0, 0.0)] * len(words)
    for i in anchors:
        spans[i] = (heard[i].start, heard[i].end)

    def needed(run: list[str]) -> float:
        return pace * sum(max(1, len(_normalize(word))) for word in run)

    first, last = anchors[0], anchors[-1]
    if first:
        right = heard[first].start
        left = max(min(line_start, right), right - needed(words[:first]))
        spans[:first] = _spread(words[:first], left, right)
    for before, after in zip(anchors, anchors[1:]):
        if after - before > 1:
            right = heard[after].start
            left = min(heard[before].end, right)
            spans[before + 1 : after] = _spread(words[before + 1 : after], left, right)
    if last + 1 < len(words):
        left = heard[last].end
        right = min(max(next_start, left), left + needed(words[last + 1 :]))
        spans[last + 1 :] = _spread(words[last + 1 :], left, right)

    return [
        {"t": round(start, 2), "end": round(end, 2), "text": word}
        for word, (start, end) in zip(words, spans)
    ]


def align_words(
    lines: list[dict], transcription: list[dict]
) -> tuple[list[dict], dict[str, int]]:
    """Return ``lines`` with ``words`` where the transcription confirms them, and
    how many of the lines with text that are."""
    texts = [str(line.get("text") or "").split() for line in lines]
    written: list[_Written] = []
    for number, words in enumerate(texts):
        if not words:
            continue
        opens, closes = float(lines[number]["t"]), _next_start(lines, number)
        for index, word in enumerate(words):
            norm = _normalize(word)
            if norm:
                written.append(_Written(number, index, norm, opens, closes))

    matched = _match(written, _heard_words(transcription))
    per_line: dict[int, dict[int, _Heard]] = {}
    alignable: dict[int, int] = {}
    for position, word in enumerate(written):
        alignable[word.line] = alignable.get(word.line, 0) + 1
        if position in matched:
            per_line.setdefault(word.line, {})[word.index] = matched[position]

    result: list[dict] = []
    aligned = 0
    for number, line in enumerate(lines):
        heard = per_line.get(number)
        if heard and len(heard) >= alignable[number] * _MIN_LINE_MATCH:
            words = _time_line(
                texts[number], heard, float(line["t"]), _next_start(lines, number)
            )
            result.append({**line, "words": words})
            aligned += 1
        else:
            result.append(dict(line))
    return result, {
        "aligned_lines": aligned,
        "text_lines": sum(1 for words in texts if words),
    }
