"""Filename templates for downloaded songs and playlist archive entries.

A pattern is literal text plus ``{placeholder}`` tokens, e.g.
``"{index} - {artist} - {title}"``. In playlist patterns ``/`` separates
folders inside the ZIP, so ``"{album_artist}/{album}/{track_number} {title}"``
produces the Artist/Album/track layout media servers such as Jellyfin expect.

Patterns are validated when a template is saved, so rendering only fails for
track data that cannot form a filename (for example an empty album used by
``{album}``) — and then it fails loudly.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# Available from the stored playlist row / catalog track without extra lookups.
BASIC_TRACK_PLACEHOLDERS: dict[str, str] = {
    "artist": "Hauptkünstler",
    "artists": "Alle Künstler, mit Komma getrennt",
    "title": "Songtitel",
    "album": "Albumtitel",
    "id": "Deezer-Track-ID",
}
# Album context loaded from Deezer when a pattern uses it (see TrackAlbumInfo).
ALBUM_PLACEHOLDERS: dict[str, str] = {
    "album_artist": "Album-Künstler (bei Samplern z. B. „Various Artists“)",
    "track_number": "Tracknummer auf dem Album, zweistellig",
    "disc_number": "CD-Nummer des Albums",
    "year": "Erscheinungsjahr des Albums",
}
TRACK_PLACEHOLDERS: dict[str, str] = {**BASIC_TRACK_PLACEHOLDERS, **ALBUM_PLACEHOLDERS}
PLAYLIST_ONLY_PLACEHOLDERS: dict[str, str] = {
    "index": "Position in der Playlist, mit führenden Nullen",
    "playlist": "Name der Playlist",
}
PLAYLIST_PLACEHOLDERS: dict[str, str] = {**TRACK_PLACEHOLDERS, **PLAYLIST_ONLY_PLACEHOLDERS}

BUILTIN_TRACK_PATTERN = "{artist} - {title}"
BUILTIN_PLAYLIST_PATTERN = "{index} - {artist} - {title}"

MAX_PATTERN_LENGTH = 200
_MAX_COMPONENT_LENGTH = 120
_MAX_SEGMENT_LENGTH = 200

FOLDER_SEPARATOR = "/"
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
class TrackAlbumInfo:
    """Album context of one track, as Deezer reports it."""

    album_artist: str
    track_number: int
    disc_number: int
    year: str


@dataclass(frozen=True)
class TemplateTrack:
    deezer_id: str
    title: str
    artist: str
    artists: tuple[str, ...]
    album: str
    # Required only by patterns that use ALBUM_PLACEHOLDERS.
    album_info: TrackAlbumInfo | None = None


def placeholders_in(pattern: str) -> set[str]:
    return set(_TOKEN.findall(pattern))


def needs_album_info(pattern: str) -> bool:
    """Whether rendering ``pattern`` requires a Deezer album lookup."""
    return bool(placeholders_in(pattern) & ALBUM_PLACEHOLDERS.keys())


def _validate_segment(segment: str, allowed: dict[str, str], kind: str) -> list[str]:
    if not segment.strip():
        raise TemplatePatternError(
            "Ein Ordnername im Muster ist leer (doppelter oder führender/abschließender „/“)."
        )
    names = _TOKEN.findall(segment)
    literal = _TOKEN.sub("", segment)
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
    if not names and literal.strip(" .") == "":
        raise TemplatePatternError(f"„{segment}“ ist kein gültiger Ordner- oder Dateiname.")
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
    return names


def validate_pattern(pattern: str, *, kind: str) -> str:
    """Return the stripped pattern or raise naming exactly what is wrong.

    ``kind`` is ``"track"`` (a single file, no folders) or ``"playlist"``
    (ZIP entries; ``/`` creates folders).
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
    if kind == "track" and FOLDER_SEPARATOR in _TOKEN.sub("", stripped):
        raise TemplatePatternError(
            "Ordner („/“) gibt es nur im Playlist-Muster; ein einzelner Song ist eine Datei."
        )

    segments = stripped.split(FOLDER_SEPARATOR) if kind == "playlist" else [stripped]
    names = [name for segment in segments for name in _validate_segment(segment, allowed, kind)]
    if not names:
        raise TemplatePatternError(
            "Das Muster braucht mindestens einen Platzhalter, z. B. {title}."
        )
    if not _TOKEN.search(segments[-1]):
        raise TemplatePatternError(
            "Der Dateiname (nach dem letzten „/“) braucht einen Platzhalter, z. B. {title}."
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


def _render_segment(segment: str, values: dict[str, str], labels: dict[str, str]) -> str:
    def replace(match: re.Match[str]) -> str:
        name = match.group(1)
        if name not in values:
            raise TemplateRenderError(f"Platzhalter {{{name}}} ist hier nicht verfügbar.")
        return safe_filename_component(values[name], labels[name])

    rendered = _TOKEN.sub(replace, segment)
    rendered = re.sub(r"\s+", " ", rendered).strip(" .")
    rendered = rendered[:_MAX_SEGMENT_LENGTH].rstrip(" .")
    if not rendered:
        raise TemplateRenderError("Das Muster ergibt einen leeren Datei- oder Ordnernamen.")
    if rendered.upper() in _WINDOWS_RESERVED_NAMES:
        rendered += "_"
    return rendered


def _render(pattern: str, values: dict[str, str], labels: dict[str, str]) -> str:
    return FOLDER_SEPARATOR.join(
        _render_segment(segment, values, labels)
        for segment in pattern.split(FOLDER_SEPARATOR)
    )


def _track_values(track: TemplateTrack, pattern: str) -> dict[str, str]:
    values = {
        "artist": track.artist,
        "artists": ", ".join(name for name in track.artists if name.strip()),
        "title": track.title,
        "album": track.album,
        "id": track.deezer_id,
    }
    if needs_album_info(pattern):
        info = track.album_info
        if info is None:
            raise ValueError(
                f"Track {track.deezer_id}: pattern {pattern!r} needs album info, "
                "but none was loaded."
            )
        values.update(
            {
                "album_artist": info.album_artist,
                "track_number": f"{info.track_number:02d}",
                "disc_number": str(info.disc_number),
                "year": info.year,
            }
        )
    return values


def render_track_stem(pattern: str, track: TemplateTrack) -> str:
    """Filename without extension for a single downloaded song."""
    return _render(pattern, _track_values(track, pattern), TRACK_PLACEHOLDERS)


def render_playlist_entry_stem(
    pattern: str,
    track: TemplateTrack,
    *,
    index: int,
    total: int,
    playlist_name: str,
) -> str:
    """ZIP path without extension (``/`` separates folders) for one playlist entry."""
    width = max(2, len(str(total)))
    values = {
        **_track_values(track, pattern),
        "index": f"{index:0{width}d}",
        "playlist": playlist_name,
    }
    return _render(pattern, values, PLAYLIST_PLACEHOLDERS)
