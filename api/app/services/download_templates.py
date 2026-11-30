"""Filename templates for downloaded songs and playlist archive entries.

A pattern is literal text plus ``{placeholder}`` tokens, e.g.
``"{index} - {artist} - {title}"``. Patterns are validated when a template is
saved, so rendering only fails for track data that cannot form a filename
(for example an empty album used by ``{album}``) — and then it fails loudly.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

TRACK_PLACEHOLDERS: dict[str, str] = {
    "artist": "Hauptkünstler",
    "artists": "Alle Künstler, mit Komma getrennt",
    "title": "Songtitel",
    "album": "Albumtitel",
    "id": "Deezer-Track-ID",
}
PLAYLIST_ONLY_PLACEHOLDERS: dict[str, str] = {
    "index": "Position in der Playlist, mit führenden Nullen",
    "playlist": "Name der Playlist",
}
PLAYLIST_PLACEHOLDERS: dict[str, str] = {**TRACK_PLACEHOLDERS, **PLAYLIST_ONLY_PLACEHOLDERS}

BUILTIN_TRACK_PATTERN = "{artist} - {title}"
BUILTIN_PLAYLIST_PATTERN = "{index} - {artist} - {title}"

MAX_PATTERN_LENGTH = 200
_MAX_COMPONENT_LENGTH = 120
_MAX_STEM_LENGTH = 200

_TOKEN = re.compile(r"\{([^{}]*)\}")
_UNSAFE_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_WINDOWS_RESERVED_NAMES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


class TemplatePatternError(ValueError):
    """A pattern cannot be saved because it is not a valid filename template."""


class TemplateRenderError(ValueError):
    """Track data cannot be turned into a filename with the given pattern."""


@dataclass(frozen=True)
class TemplateTrack:
    deezer_id: str
    title: str
    artist: str
    artists: tuple[str, ...]
    album: str


def validate_pattern(pattern: str, *, kind: str) -> str:
    """Return the stripped pattern or raise naming exactly what is wrong.

    ``kind`` is ``"track"`` or ``"playlist"`` and selects the allowed
    placeholders.
    """
    if kind == "track":
        allowed = TRACK_PLACEHOLDERS
    elif kind == "playlist":
        allowed = PLAYLIST_PLACEHOLDERS
    else:
        raise ValueError(f"Unknown template kind: {kind!r}")

    stripped = pattern.strip()
    if not stripped:
        raise TemplatePatternError("Das Muster ist leer.")
    if len(stripped) > MAX_PATTERN_LENGTH:
        raise TemplatePatternError(
            f"Das Muster ist länger als {MAX_PATTERN_LENGTH} Zeichen."
        )

    names = _TOKEN.findall(stripped)
    literal = _TOKEN.sub("", stripped)
    if "{" in literal or "}" in literal:
        raise TemplatePatternError(
            "Geschweifte Klammern sind nur für Platzhalter wie {title} erlaubt."
        )
    bad_chars = sorted(set(_UNSAFE_FILENAME_CHARS.findall(literal)))
    if bad_chars:
        shown = " ".join(repr(c) for c in bad_chars)
        raise TemplatePatternError(
            f"Das Muster enthält Zeichen, die in Dateinamen nicht erlaubt sind: {shown}."
        )
    if not names:
        raise TemplatePatternError(
            "Das Muster braucht mindestens einen Platzhalter, z. B. {title}."
        )
    for name in names:
        if name in allowed:
            continue
        if kind == "track" and name in PLAYLIST_ONLY_PLACEHOLDERS:
            raise TemplatePatternError(
                f"{{{name}}} gibt es nur bei Playlist-Einträgen, nicht bei einzelnen Songs."
            )
        valid = ", ".join(f"{{{key}}}" for key in allowed)
        raise TemplatePatternError(
            f"Unbekannter Platzhalter {{{name}}}. Erlaubt sind: {valid}."
        )
    return stripped


def safe_filename_component(value: str, field: str) -> str:
    """Make one value filename-safe or raise if nothing usable remains."""
    if not value.strip():
        raise TemplateRenderError(f"{field} ist leer.")
    cleaned = _UNSAFE_FILENAME_CHARS.sub("_", value)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    cleaned = cleaned[:_MAX_COMPONENT_LENGTH].rstrip(" .")
    if not cleaned:
        raise TemplateRenderError(f"{field} enthält keine für Dateinamen geeigneten Zeichen.")
    if cleaned.upper() in _WINDOWS_RESERVED_NAMES:
        cleaned += "_"
    return cleaned


def _render(pattern: str, values: dict[str, str], labels: dict[str, str]) -> str:
    def replace(match: re.Match[str]) -> str:
        name = match.group(1)
        if name not in values:
            raise TemplateRenderError(f"Platzhalter {{{name}}} ist hier nicht verfügbar.")
        return safe_filename_component(values[name], labels[name])

    stem = _TOKEN.sub(replace, pattern)
    stem = re.sub(r"\s+", " ", stem).strip(" .")
    stem = stem[:_MAX_STEM_LENGTH].rstrip(" .")
    if not stem:
        raise TemplateRenderError("Das Muster ergibt einen leeren Dateinamen.")
    if stem.upper() in _WINDOWS_RESERVED_NAMES:
        stem += "_"
    return stem


def _track_values(track: TemplateTrack) -> dict[str, str]:
    return {
        "artist": track.artist,
        "artists": ", ".join(name for name in track.artists if name.strip()),
        "title": track.title,
        "album": track.album,
        "id": track.deezer_id,
    }


def render_track_stem(pattern: str, track: TemplateTrack) -> str:
    """Filename without extension for a single downloaded song."""
    return _render(pattern, _track_values(track), TRACK_PLACEHOLDERS)


def render_playlist_entry_stem(
    pattern: str,
    track: TemplateTrack,
    *,
    index: int,
    total: int,
    playlist_name: str,
) -> str:
    """Filename without extension for one entry inside a playlist ZIP."""
    width = max(2, len(str(total)))
    values = {
        **_track_values(track),
        "index": f"{index:0{width}d}",
        "playlist": playlist_name,
    }
    return _render(pattern, values, PLAYLIST_PLACEHOLDERS)
