"""Wire schema for GET /api/lyrics/translation."""
from __future__ import annotations

from typing import Literal, get_args

from pydantic import BaseModel

from ..services.lyrics_translation import LANGUAGE_NAMES

TranslationLanguage = Literal["de", "en", "es", "fr", "it", "pt", "nl", "pl", "tr"]
LyricsVariant = Literal["default", "ai"]

if set(get_args(TranslationLanguage)) != set(LANGUAGE_NAMES):
    raise RuntimeError(
        "TranslationLanguage and lyrics_translation.LANGUAGE_NAMES disagree: "
        f"{sorted(get_args(TranslationLanguage))} vs {sorted(LANGUAGE_NAMES)}"
    )


class TranslatedLyricsLine(BaseModel):
    """One original lyric line (timestamp and text unchanged) plus its translation."""

    t: float
    text: str
    # Empty for empty source lines (instrumental breaks).
    translation: str


class LyricsTranslationResponse(BaseModel):
    deezer_id: str
    language: TranslationLanguage
    variant: LyricsVariant
    # ISO 639-1 code of the lyrics' predominant language, as detected by the model.
    source_language: str
    # True when the lyrics already are in ``language``; ``lines`` is then null.
    already_in_target: bool
    lines: list[TranslatedLyricsLine] | None
    model: str
    cached: bool
