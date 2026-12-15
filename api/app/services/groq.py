"""Groq-backed, word-timed lyrics transcription helpers."""
from __future__ import annotations

import logging
import math
import os
import re
import threading
import time
from dataclasses import dataclass
from typing import Any

import requests

from ..config import GROQ_API_KEY, GROQ_TRANSCRIPTION_MODEL
from .deezer_rate_limit import parse_retry_after

logger = logging.getLogger(__name__)

_TRANSCRIPTIONS_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
_MAX_AUDIO_BYTES = 24 * 1024 * 1024

# Bump this value whenever the persisted line-building format or the default
# transcription model changes. Every stored transcription of another version is
# redone the next time it is asked for.
LYRICS_SOURCE = "groq-word-v4"

_BREAK_PAUSE_SECONDS = 0.75
# Whisper frequently omits punctuation in music while retaining sentence-case.
# A tiny real pause plus an uppercase next token is a useful boundary signal;
# requiring both avoids splitting ordinary German nouns inside a continuous phrase.
_CAPITALIZED_BREAK_PAUSE_SECONDS = 0.015
_CAPITALIZED_BREAK_MIN_WORDS = 3
_MAX_LINE_CHARS = 56
_MAX_LINE_WORDS = 10
_MAX_LINE_SECONDS = 6.0
_SOFT_BREAK_MIN_WORDS = 5
_STRONG_END = re.compile(r"[.!?…][\"'’”)]*$")
_SOFT_END = re.compile(r"[,;:][\"'’”)]*$")
_NO_SPACE_BEFORE = (
    ",",
    ".",
    ";",
    ":",
    "!",
    "?",
    "%",
    "…",
    ")",
    "]",
    "}",
    "”",
)
_NO_SPACE_AFTER = ("(", "[", "{", "“", "„", "‘", "‚", "-", "–")
_PAIRED_QUOTES = {"\"", "'"}
_CLOSING_QUOTES = {"”", "’"}


class GroqTranscriptionError(RuntimeError):
    """Groq could not produce a valid word-timed transcription."""


class GroqEmptyTranscription(GroqTranscriptionError):
    """No usable words. This is not evidence that the track is instrumental."""


class GroqRateLimited(GroqTranscriptionError):
    def __init__(self, retry_after_sec: int | None, *, local: bool, metric: str | None = None):
        super().__init__("Groq transcription rate limit reached.")
        self.retry_after_sec = retry_after_sec
        self.local = local
        self.metric = metric


# The lyrics API runs in one process with multiple request threads. Only
# Whisper shares this deadline. Cache reads, LRCLIB and chat stay independent.
_cooldown_lock = threading.Lock()
_cooldown_until = 0.0
_cooldown_metric: str | None = None
_RETRY_HINT = re.compile(
    r"try again in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?(?=[.\s]|$)",
    re.IGNORECASE,
)


def _retry_after(response: requests.Response) -> float | None:
    delay = parse_retry_after(response.headers.get("Retry-After"))
    if delay is not None:
        return delay
    # Some responses only carry "Please try again in 14m24s." in the body.
    # Never include the body (organization ID, billing links) in errors.
    match = _RETRY_HINT.search(response.text)
    if not match or not any(match.groups()):
        return None
    hours, minutes, seconds, millis = (float(part or 0) for part in match.groups())
    delay = hours * 3600 + minutes * 60 + seconds + millis / 1000
    return delay if math.isfinite(delay) else None


def check_transcription_cooldown() -> None:
    with _cooldown_lock:
        remaining = _cooldown_until - time.monotonic()
        if remaining > 0:
            raise GroqRateLimited(math.ceil(remaining), local=True, metric=_cooldown_metric)


def _rate_limit(response: requests.Response) -> GroqRateLimited:
    global _cooldown_until, _cooldown_metric
    delay = _retry_after(response)
    match = re.search(r"\((RPD|RPM|ASH|ASD)\)", response.text)
    metric = match[1] if match else None
    with _cooldown_lock:
        now = time.monotonic()
        if delay is not None and now + delay > _cooldown_until:
            _cooldown_until = now + delay
            _cooldown_metric = metric
        remaining = _cooldown_until - now
    return GroqRateLimited(math.ceil(remaining) if remaining > 0 else None, local=False, metric=metric)


@dataclass(frozen=True)
class _TimedWord:
    text: str
    start: float
    end: float


def configured() -> bool:
    return bool(GROQ_API_KEY)


def is_outdated(source: str) -> bool:
    """Whether stored lyrics are a Groq transcription of an earlier version.

    Named versions are not listed on purpose: a list once missed "groq-word-v2",
    whose rows then kept being served without word timestamps.
    """
    return source.startswith("groq") and source != LYRICS_SOURCE


def _timestamp(value: Any, field: str, index: int) -> float:
    if isinstance(value, bool):
        raise GroqTranscriptionError(
            f"Groq word {index} has a non-numeric {field} timestamp."
        )
    try:
        timestamp = float(value)
    except (TypeError, ValueError) as exc:
        raise GroqTranscriptionError(
            f"Groq word {index} has an invalid {field} timestamp."
        ) from exc
    if not math.isfinite(timestamp) or timestamp < 0:
        raise GroqTranscriptionError(
            f"Groq word {index} has an invalid {field} timestamp."
        )
    return timestamp


def _timed_words(payload: dict[str, Any], deezer_id: str | None) -> list[_TimedWord]:
    if "words" not in payload:
        raise GroqTranscriptionError(
            "Groq verbose_json response is missing word timestamps."
        )
    raw_words = payload["words"]
    if not isinstance(raw_words, list):
        raise GroqTranscriptionError("Groq response field 'words' must be a list.")

    words: list[_TimedWord] = []
    for index, raw_word in enumerate(raw_words):
        if not isinstance(raw_word, dict):
            raise GroqTranscriptionError(f"Groq word {index} must be an object.")
        raw_text = raw_word.get("word")
        if not isinstance(raw_text, str):
            raise GroqTranscriptionError(f"Groq word {index} has no string text.")
        # Whisper can emit a separate whitespace token between sung words.
        # It has no glyph or timing to display. Retain every real word as-is.
        if not raw_text.strip():
            continue
        start = _timestamp(raw_word.get("start"), "start", index)
        end = _timestamp(raw_word.get("end"), "end", index)
        if end < start:
            raise GroqTranscriptionError(
                f"Groq word {index} ends before it starts ({start} > {end})."
            )
        words.append(_TimedWord(text=raw_text.strip(), start=start, end=end))

    if not words:
        raise GroqEmptyTranscription(f"No words in {len(raw_words)} Groq tokens.")
    if len(words) != len(raw_words):
        logger.warning(
            "Groq lyrics deezer_id=%s model=%s blank_tokens=%d retained_words=%d",
            deezer_id, GROQ_TRANSCRIPTION_MODEL, len(raw_words) - len(words), len(words),
        )

    # Whisper can return overlapping vocal tokens slightly out of timestamp order,
    # especially for music with backing vocals. The timestamps are still valid;
    # rejecting the entire transcription turns a usable lyrics fallback into a server failure.
    # Python's stable sort preserves provider order when words share a start time.
    return sorted(words, key=lambda word: word.start)


def _join_words(words: list[_TimedWord]) -> str:
    text = ""
    open_quotes = {quote: False for quote in _PAIRED_QUOTES}
    for word in words:
        token = word.text
        if not text:
            text = token
            if token in _PAIRED_QUOTES:
                open_quotes[token] = True
        elif token in _PAIRED_QUOTES:
            if open_quotes[token]:
                text += token
                open_quotes[token] = False
            else:
                text += token if text.endswith(_NO_SPACE_AFTER) else f" {token}"
                open_quotes[token] = True
        elif any(
            is_open and text.endswith(quote)
            for quote, is_open in open_quotes.items()
        ):
            text += token
        elif token.startswith(_NO_SPACE_BEFORE) or text.endswith(_NO_SPACE_AFTER):
            text += token
        else:
            text += f" {token}"
    return text


def _next_word_closes_quote(
    current: list[_TimedWord],
    next_word: _TimedWord | None,
) -> bool:
    if next_word is None:
        return False
    if next_word.text in _CLOSING_QUOTES:
        return True
    if next_word.text in _PAIRED_QUOTES:
        quote_count = sum(word.text.count(next_word.text) for word in current)
        return quote_count % 2 == 1
    return False


def _word_lines(payload: dict[str, Any], *, deezer_id: str | None = None) -> list[dict]:
    """Build readable lyric lines using only real Groq word timestamps."""
    words = _timed_words(payload, deezer_id)
    lines: list[dict] = []
    current: list[_TimedWord] = []

    def flush() -> None:
        if not current:
            return
        lines.append(
            {
                "t": round(current[0].start, 2),
                "text": _join_words(current),
                "words": [
                    {
                        "t": round(w.start, 2),
                        "end": round(w.end, 2),
                        "text": w.text,
                    }
                    for w in current
                ],
            }
        )
        current.clear()

    for index, word in enumerate(words):
        pause = word.start - current[-1].end if current else 0.0
        capitalized_phrase_start = (
            current
            and len(current) >= _CAPITALIZED_BREAK_MIN_WORDS
            and pause >= _CAPITALIZED_BREAK_PAUSE_SECONDS
            and word.text[:1].isupper()
        )
        if current and (
            pause >= _BREAK_PAUSE_SECONDS or capitalized_phrase_start
        ):
            flush()

        candidate = [*current, word]
        candidate_text = _join_words(candidate)
        candidate_duration = word.end - candidate[0].start
        if current and (
            len(candidate_text) > _MAX_LINE_CHARS
            or len(candidate) > _MAX_LINE_WORDS
            or candidate_duration > _MAX_LINE_SECONDS
        ):
            flush()

        current.append(word)
        current_text = _join_words(current)
        next_word = words[index + 1] if index + 1 < len(words) else None
        ends_phrase = _STRONG_END.search(current_text) or (
            len(current) >= _SOFT_BREAK_MIN_WORDS and _SOFT_END.search(current_text)
        )
        if ends_phrase and not _next_word_closes_quote(current, next_word):
            flush()

    flush()
    return lines


def transcribe_file(path: str, *, deezer_id: str | None = None) -> list[dict]:
    """Return lyric lines timed to the first real word in each line."""
    if not GROQ_API_KEY:
        raise GroqTranscriptionError("GROQ_API_KEY is not configured.")
    check_transcription_cooldown()
    if not os.path.isfile(path):
        raise GroqTranscriptionError(
            f"Audio file does not exist: {os.path.basename(path)}"
        )
    audio_size = os.path.getsize(path)
    if audio_size <= 0:
        raise GroqTranscriptionError(f"Audio file is empty: {os.path.basename(path)}")
    if audio_size > _MAX_AUDIO_BYTES:
        raise GroqTranscriptionError(
            f"Audio file is {audio_size} bytes; configured Groq upload limit is "
            f"{_MAX_AUDIO_BYTES} bytes."
        )

    try:
        with open(path, "rb") as audio:
            response = requests.post(
                _TRANSCRIPTIONS_URL,
                headers={"Authorization": f"Bearer {GROQ_API_KEY}"},
                data={
                    "model": GROQ_TRANSCRIPTION_MODEL,
                    "response_format": "verbose_json",
                    "timestamp_granularities[]": "word",
                    "temperature": "0",
                },
                files={"file": (os.path.basename(path), audio, "audio/mpeg")},
                timeout=90,
            )
    except requests.exceptions.RequestException as exc:
        raise GroqTranscriptionError(
            f"Groq transcription request failed: {type(exc).__name__}"
        ) from exc

    if response.status_code == 429:
        raise _rate_limit(response)

    try:
        response.raise_for_status()
    except requests.exceptions.HTTPError as exc:
        raise GroqTranscriptionError(
            f"Groq transcription returned HTTP {response.status_code}."
        ) from exc

    if not response.content.strip():
        raise GroqEmptyTranscription(f"Groq returned an empty HTTP {response.status_code} body.")
    try:
        payload = response.json()
    except ValueError as exc:
        raise GroqTranscriptionError(
            "Groq transcription returned invalid JSON."
        ) from exc
    if payload is None or payload == {} or payload == []:
        raise GroqEmptyTranscription("Groq returned empty JSON.")
    if not isinstance(payload, dict):
        raise GroqTranscriptionError("Groq transcription JSON must be an object.")
    return _word_lines(payload, deezer_id=deezer_id)
