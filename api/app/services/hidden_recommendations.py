"""„Nicht interessiert": per-user filtering of hidden tracks and artists.

Recommendation sources (mixes, radio, playlist suggestions, release radar)
are cached across users. The filter here always runs per request *after*
those caches, so a cache entry never carries one listener's hidden items
into another listener's response.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import TypeVar

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db.models import HiddenRecommendation
from ..schemas.track import ArtistRef, Track

HIDDEN_KINDS: tuple[str, ...] = ("track", "artist")


@dataclass(frozen=True)
class HiddenSets:
    track_ids: frozenset[str] = field(default_factory=frozenset)
    artist_ids: frozenset[str] = field(default_factory=frozenset)

    def __bool__(self) -> bool:
        return bool(self.track_ids or self.artist_ids)


def hidden_sets(db: Session, user_id: int | None) -> HiddenSets:
    """Load the user's hidden track and artist ids."""
    if user_id is None:
        raise RuntimeError("Hidden recommendations need a persisted user, but user_id is None")
    rows = db.execute(
        select(HiddenRecommendation.kind, HiddenRecommendation.item_id).where(
            HiddenRecommendation.user_id == user_id
        )
    ).all()
    tracks: set[str] = set()
    artists: set[str] = set()
    for kind, item_id in rows:
        if kind == "track":
            tracks.add(str(item_id))
        elif kind == "artist":
            artists.add(str(item_id))
        else:
            raise ValueError(
                f"hidden_recommendations row for user {user_id} has unknown kind {kind!r}"
            )
    return HiddenSets(track_ids=frozenset(tracks), artist_ids=frozenset(artists))


def _artist_ref_id(ref: object, track_id: str) -> str:
    if isinstance(ref, ArtistRef):
        return str(ref.id or "")
    if isinstance(ref, Mapping):
        return str(ref.get("id") or "")
    raise ValueError(
        f"Track {track_id!r} has an artists entry of unexpected type {type(ref).__name__}"
    )


def _track_keys(track: object) -> tuple[str, set[str]]:
    """Return ``(track id, all credited artist ids)`` for a dict or Track."""
    if isinstance(track, Track):
        track_id = str(track.id or "")
        primary = track.artist_id
        artists: object = track.artists
    elif isinstance(track, Mapping):
        if "id" not in track:
            raise ValueError(f"Track mapping without 'id' cannot be filtered: keys={sorted(track)!r}")
        track_id = str(track.get("id") or "")
        primary = track.get("artist_id", "")
        artists = track.get("artists") or []
    else:
        raise ValueError(
            f"Cannot filter hidden recommendations from a {type(track).__name__}; "
            "expected a Track or a track dict"
        )
    if not isinstance(artists, Sequence) or isinstance(artists, (str, bytes)):
        raise ValueError(
            f"Track {track_id!r} has an 'artists' field of unexpected type {type(artists).__name__}"
        )
    artist_ids = {str(primary)} if primary not in (None, "") else set()
    for ref in artists:
        ref_id = _artist_ref_id(ref, track_id)
        if ref_id:
            artist_ids.add(ref_id)
    return track_id, artist_ids


T = TypeVar("T")


def is_hidden(track: object, hidden: HiddenSets) -> bool:
    track_id, artist_ids = _track_keys(track)
    if track_id in hidden.track_ids:
        return True
    return not hidden.artist_ids.isdisjoint(artist_ids)


def filter_tracks(tracks: list[T], hidden: HiddenSets) -> list[T]:
    """Drop hidden tracks and tracks by a hidden primary or credited artist.

    Returns a new list with the original objects; never mutates the input
    (which may be a shared cache entry).
    """
    if not isinstance(tracks, list):
        raise ValueError(
            f"filter_tracks expects a list of tracks, got {type(tracks).__name__}"
        )
    if not hidden:
        # Still validate shapes so a bad upstream payload fails here too.
        for track in tracks:
            _track_keys(track)
        return list(tracks)
    return [track for track in tracks if not is_hidden(track, hidden)]
