"""Groq chat-model translation of lyric lines, one translation per source line."""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from typing import Any

import requests

from ..config import GROQ_API_KEY, GROQ_TRANSLATION_MODEL

_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions"
_TIMEOUT_SECONDS = 90
_LANGUAGE_CODE = re.compile(r"^[a-z]{2,3}$")

# Target languages the endpoint accepts. The app locales (de, en) come first;
# the rest are common lyric languages a client may explicitly ask for.
LANGUAGE_NAMES: dict[str, str] = {
    "de": "German",
    "en": "English",
    "es": "Spanish",
    "fr": "French",
    "it": "Italian",
    "pt": "Portuguese",
    "nl": "Dutch",
    "pl": "Polish",
    "tr": "Turkish",
}


class GroqTranslationError(RuntimeError):
    """Groq could not produce a valid line-aligned translation."""


@dataclass(frozen=True)
class LyricsTranslation:
    source_language: str
    already_in_target: bool
    # Index-aligned with the input lines; ``None`` when already in the target.
    lines: list[str] | None
    model: str


def source_hash(texts: list[str]) -> str:
    """Fingerprint the exact source texts a translation was made from."""
    encoded = json.dumps(texts, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _system_prompt(target_name: str, target_code: str) -> str:
    return (
        "You translate song lyrics line by line. The user sends a JSON object "
        "with an array \"lines\". Reply with ONLY a JSON object of the form "
        "{\"source_language\": \"<ISO 639-1 code of the predominant language of "
        "the lyrics>\", \"lines\": [<translations>]}.\n"
        f"- Translate every entry into {target_name} ({target_code}).\n"
        "- \"lines\" must contain exactly one string per input entry, in the "
        "same order. Never merge, split, drop, reorder or number lines.\n"
        "- Keep the meaning and tone; natural phrasing beats word-for-word. "
        "Do not add explanations or notes.\n"
        "- Entries that already are in the target language, and pure "
        "vocalisations (oh, yeah, la la), stay unchanged.\n"
        f"- If the predominant language of the lyrics already is {target_name}, "
        f"reply {{\"source_language\": \"{target_code}\", \"lines\": []}}."
    )


def _post(messages: list[dict[str, str]]) -> dict[str, Any]:
    try:
        response = requests.post(
            _CHAT_COMPLETIONS_URL,
            headers={"Authorization": f"Bearer {GROQ_API_KEY}"},
            json={
                "model": GROQ_TRANSLATION_MODEL,
                "messages": messages,
                "temperature": 0.2,
                "response_format": {"type": "json_object"},
            },
            timeout=_TIMEOUT_SECONDS,
        )
    except requests.exceptions.RequestException as exc:
        raise GroqTranslationError(f"Groq translation request failed: {exc}") from exc
    try:
        response.raise_for_status()
    except requests.exceptions.HTTPError as exc:
        detail = response.text.strip()[:400]
        suffix = f": {detail}" if detail else ""
        raise GroqTranslationError(
            f"Groq translation returned HTTP {response.status_code}{suffix}"
        ) from exc
    try:
        payload = response.json()
    except ValueError as exc:
        raise GroqTranslationError("Groq translation returned invalid JSON.") from exc
    if not isinstance(payload, dict):
        raise GroqTranslationError("Groq translation JSON must be an object.")
    return payload


def _message_content(payload: dict[str, Any]) -> dict[str, Any]:
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        raise GroqTranslationError("Groq translation response has no choices.")
    choice = choices[0]
    if not isinstance(choice, dict):
        raise GroqTranslationError("Groq translation choice must be an object.")
    finish_reason = choice.get("finish_reason")
    if finish_reason not in (None, "stop"):
        raise GroqTranslationError(
            f"Groq translation stopped early (finish_reason={finish_reason!r})."
        )
    message = choice.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if not isinstance(content, str) or not content.strip():
        raise GroqTranslationError("Groq translation message content is empty.")
    try:
        parsed = json.loads(content)
    except ValueError as exc:
        raise GroqTranslationError(
            f"Groq translation content is not JSON: {content[:200]!r}"
        ) from exc
    if not isinstance(parsed, dict):
        raise GroqTranslationError("Groq translation content must be a JSON object.")
    return parsed


def translate_lines(texts: list[str], target: str) -> LyricsTranslation:
    """Translate ``texts`` into ``target``, preserving count and order.

    Empty lines (instrumental breaks) stay empty and repeated lines (choruses)
    are sent once. Raises :class:`GroqTranslationError` on any provider or
    shape problem; it never returns partial or placeholder translations.
    """
    if not GROQ_API_KEY:
        raise GroqTranslationError("GROQ_API_KEY is not configured.")
    if not GROQ_TRANSLATION_MODEL:
        raise GroqTranslationError("GROQ_TRANSLATION_MODEL is set but empty.")
    if target not in LANGUAGE_NAMES:
        raise ValueError(f"Unsupported translation target language: {target!r}")

    unique: list[str] = []
    seen: set[str] = set()
    for raw in texts:
        text = raw.strip()
        if text and text not in seen:
            seen.add(text)
            unique.append(text)
    if not unique:
        raise GroqTranslationError("Lyrics contain no text to translate.")

    target_name = LANGUAGE_NAMES[target]
    content = _message_content(
        _post(
            [
                {"role": "system", "content": _system_prompt(target_name, target)},
                {
                    "role": "user",
                    "content": json.dumps({"lines": unique}, ensure_ascii=False),
                },
            ]
        )
    )

    raw_language = content.get("source_language")
    if not isinstance(raw_language, str):
        raise GroqTranslationError(
            "Groq translation is missing a string 'source_language'."
        )
    source_language = raw_language.strip().lower()
    if not _LANGUAGE_CODE.match(source_language):
        raise GroqTranslationError(
            f"Groq translation returned an invalid source_language: {raw_language!r}"
        )
    if source_language == target:
        return LyricsTranslation(
            source_language=source_language,
            already_in_target=True,
            lines=None,
            model=GROQ_TRANSLATION_MODEL,
        )

    translated = content.get("lines")
    if not isinstance(translated, list):
        raise GroqTranslationError("Groq translation field 'lines' must be a list.")
    if len(translated) != len(unique):
        raise GroqTranslationError(
            f"Groq translated {len(translated)} lines for {len(unique)} source "
            "lines; refusing a misaligned translation."
        )
    by_source: dict[str, str] = {}
    for index, (source, line) in enumerate(zip(unique, translated)):
        if not isinstance(line, str) or not line.strip():
            raise GroqTranslationError(
                f"Groq translation line {index} is empty or not a string."
            )
        by_source[source] = line.strip()

    return LyricsTranslation(
        source_language=source_language,
        already_in_target=False,
        lines=[by_source[raw.strip()] if raw.strip() else "" for raw in texts],
        model=GROQ_TRANSLATION_MODEL,
    )
