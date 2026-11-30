"""Album context (album artist, track/disc number, year) for download naming and tags.

Loaded from the public Deezer API only when a download template or a FLAC
export needs it. Every missing or malformed field raises with the track id;
a guessed track number would silently scramble a media library.
"""

from __future__ import annotations

from . import deezer_client as dc
from .download_templates import TrackAlbumInfo


def _positive_int(value: object, field: str, deezer_id: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise dc.DeezerClientError(
            f"Deezer track {deezer_id} has no valid {field} ({value!r})."
        )
    return value


def load_album_info(deezer_id: str, album_artists: dict[str, str]) -> TrackAlbumInfo:
    """Fetch one track's album context.

    ``album_artists`` caches album id → album artist across a whole export so
    each album is looked up once.
    """
    track = dc._public_get(f"/track/{deezer_id}")
    album = track.get("album")
    if not isinstance(album, dict) or not str(album.get("id") or "").strip():
        raise dc.DeezerClientError(f"Deezer track {deezer_id} has no album.")
    album_id = str(album["id"])

    if album_id not in album_artists:
        detail = dc._public_get(f"/album/{album_id}")
        artist = detail.get("artist")
        name = artist.get("name") if isinstance(artist, dict) else None
        if not isinstance(name, str) or not name.strip():
            raise dc.DeezerClientError(f"Deezer album {album_id} has no album artist.")
        album_artists[album_id] = name

    release_date = str(track.get("release_date") or album.get("release_date") or "")
    year = release_date[:4]
    if len(year) != 4 or not year.isdigit():
        raise dc.DeezerClientError(
            f"Deezer track {deezer_id} has no valid release date ({release_date!r})."
        )
    return TrackAlbumInfo(
        album_artist=album_artists[album_id],
        track_number=_positive_int(track.get("track_position"), "track_position", deezer_id),
        disc_number=_positive_int(track.get("disk_number"), "disk_number", deezer_id),
        year=year,
    )
