"""Put a transcription's word timings under provider lyrics.

Provider lyrics (lrclib) have the right words but only line timestamps; the
vocal transcription has word timestamps but can mishear words. Both describe the
same recording, so their words are matched in order, each within the time window
of its provider line.

The provider lines are returned with the same count, text and ``t`` (line
translations are checked against exactly those); a line only gains ``words``.
A line of which too few words were heard gains none and stays line-timed.
"""
from __future__ import annotations

import unicodedata
from bisect import bisect_left, bisect_right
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
    shorter, longer = (written, heard) if len(written) <= len(heard) else (heard, written)
    if len(shorter) < _FUZZY_MIN_CHARS:
        return 0.0
    # SequenceMatcher gives 2 * matching characters / total characters.
    # Skip building its index if even the optimistic bound is too low.
    possible = len(shorter)
    required = (len(shorter) + len(longer)) * _MIN_SIMILARITY
    if 2 * possible < required:
        return 0.0
    for char in shorter:
        if char not in longer:
            possible -= 1
            if 2 * possible < required:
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
    for following in range(index + 1, len(lines)):
        if float(lines[following]["t"]) > start:
            return float(lines[following]["t"])
    return start + _LAST_LINE_SECONDS


def _match(written: list[_Written], heard: list[_Heard]) -> dict[int, _Heard]:
    """Weighted sequence alignment with a sparse traceback per time window.

    The heard words are sorted by start. Outside the eligible interval the
    only choices are to skip a word or carry the best score to the right.
    Equal scores prefer the previous row, then the left, then a new match.
    """
    starts = [item.start for item in heard]
    scores = [0.0] * (len(heard) + 1)
    skip_written, skip_heard, take = 1, 2, 3
    steps: list[tuple[int, bytearray, int]] = []
    for word in written:
        first = bisect_left(starts, word.opens - _SLACK_SECONDS)
        end = bisect_right(starts, word.closes + _SLACK_SECONDS, first)
        moves = bytearray(end - first)
        diagonal = scores[first]
        for k in range(first, end):
            candidate = heard[k]
            above = scores[k + 1]
            best, move = above, skip_written
            if scores[k] > best:
                best, move = scores[k], skip_heard
            score = _similarity(word.norm, candidate.norm)
            if score:
                if word.opens - _IN_WINDOW_SECONDS <= candidate.start <= word.closes + _IN_WINDOW_SECONDS:
                    score += _IN_WINDOW_BONUS
                if diagonal + score > best:
                    best, move = diagonal + score, take
            diagonal = above
            scores[k + 1] = best
            moves[k - first] = move

        # The untouched suffix is nondecreasing. Only its prefix below
        # the new score changes, and every such cell moves left.
        stop = bisect_left(scores, scores[end], end + 1)
        if stop > end + 1:
            scores[end + 1:stop] = [scores[end]] * (stop - end - 1)
        steps.append((first, moves, stop))

    matched: dict[int, _Heard] = {}
    j = len(heard)
    for i in reversed(range(len(steps))):
        first, moves, stop = steps[i]
        if j >= stop or j <= first:
            continue
        j = min(j, first + len(moves))
        while j > first:
            move = moves[j - first - 1]
            if move == skip_written:
                break
            j -= 1
            if move == take:
                matched[i] = heard[j]
                break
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


def _reserve_missing_spans(timed: list[dict]) -> list[dict]:
    """Prevent zero-length highlights when the recognizer joins two words.

    Work backwards in the API's centiseconds. A missing word takes up to
    60 ms from the tail of the preceding word, preserving the next attack.
    A missing prefix may start slightly before the line, never before zero.
    If even one tick per word will not fit, report the line as untimed.
    """
    starts = [round(w["t"] * 100) for w in timed]
    ends = [round(w["end"] * 100) for w in timed]
    first = starts[0]
    if first == ends[0]:
        first = max(0, first - min(60, 6 * len(timed)))
    limit = ends[-1]
    step = min(6, (limit - first) // len(timed))
    if step < 1:
        return []
    for i in reversed(range(len(timed))):
        start = max(first + i * step, min(starts[i], limit - step))
        end = min(limit, max(ends[i], start + step))
        timed[i]["t"] = start / 100
        timed[i]["end"] = end / 100
        limit = start
    return timed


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

    timed = [
        {"t": round(start, 2), "end": round(end, 2), "text": word}
        for word, (start, end) in zip(words, spans)
    ]
    if any(w["end"] <= w["t"] for w in timed):
        return _reserve_missing_spans(timed)
    return timed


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
            if words:
                result.append({**line, "words": words})
                aligned += 1
                continue
        result.append(dict(line))
    return result, {
        "aligned_lines": aligned,
        "text_lines": sum(1 for words in texts if words),
    }
