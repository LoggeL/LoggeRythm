"""Store direct CDN addresses where a cover is missing or only redirects.

``https://api.deezer.com/album/{id}/image`` answers with a redirect to the CDN
file. The Android app disables HTTP redirects for its whole process
(``mobile/plugins/withNoHttpRedirects.js``), so it draws such a cover as
broken. Earlier releases stored that address for plays the app reported without
a cover, and clients copied it from there into likes and playlists.
"""
from __future__ import annotations

import re
import threading
from collections.abc import Collection

from sqlalchemy import or_, select, update
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from ..db.models import (
    HiddenRecommendation,
    InboxItem,
    Like,
    PartyTrack,
    Play,
    Playlist,
    PlaylistTrack,
    SavedAlbum,
    StoredTrack,
    TrackRequest,
)
from ..db.session import engine
from . import deezer_client

_ADDRESS_PREFIX = "https://api.deezer.com/album/"
_REDIRECT_COVER = re.compile(
    r"https://api\.deezer\.com/album/([1-9][0-9]*)/image(?:\?size=[a-z]+)?"
)
_COVER_MODELS = (
    Play,
    Like,
    PlaylistTrack,
    Playlist,
    SavedAlbum,
    PartyTrack,
    StoredTrack,
    TrackRequest,
    InboxItem,
    HiddenRecommendation,
)
_COVERLESS_PLAY = or_(Play.cover_url.is_(None), Play.cover_url == "")

_stop_event = threading.Event()


class CoverRepairError(RuntimeError):
    """Some covers could not be looked up; the message names every album."""


def _deezer_album_id(album_id: str | int | None) -> str | None:
    album = str(album_id if album_id is not None else "").strip()
    if not (album.isascii() and album.isdigit()) or int(album) == 0:
        return None
    return album


def album_needing_cover(cover: str | None, album_id: str | int | None) -> str | None:
    """The Deezer album whose cover has to be looked up for a reported track.

    ``None`` when the track already has a loadable cover, or names no Deezer
    album one could be looked up for.
    """
    if not cover:
        return _deezer_album_id(album_id)
    redirect = _REDIRECT_COVER.fullmatch(cover)
    return redirect.group(1) if redirect else None


def pending_albums(bind: Engine) -> list[str]:
    """Every album with a stored cover that is missing (plays) or redirects."""
    albums: set[str] = set()
    with Session(bind) as db:
        for model in _COVER_MODELS:
            addresses = db.scalars(
                select(model.cover_url)
                .where(model.cover_url.like(f"{_ADDRESS_PREFIX}%/image%"))
                .distinct()
            )
            for address in addresses:
                redirect = _REDIRECT_COVER.fullmatch(address)
                if redirect:
                    albums.add(redirect.group(1))
        for album_id in db.scalars(
            select(Play.album_id).where(_COVERLESS_PLAY).distinct()
        ):
            album = _deezer_album_id(album_id)
            if album is not None:
                albums.add(album)
    return sorted(albums, key=int)


def _store_cover(bind: Engine, album_id: str, cover: str) -> int:
    changed = 0
    with Session(bind) as db, db.begin():
        for model in _COVER_MODELS:
            changed += db.execute(
                update(model)
                .where(model.cover_url.like(f"{_ADDRESS_PREFIX}{album_id}/image%"))
                .values(cover_url=cover)
            ).rowcount
        changed += db.execute(
            update(Play)
            .where(Play.album_id == album_id, _COVERLESS_PLAY)
            .values(cover_url=cover)
        ).rowcount
    return changed


def repair_covers(
    bind: Engine,
    album_ids: Collection[str],
    *,
    stop: threading.Event | None = None,
) -> int:
    """Give the rows of these albums their CDN cover; return the rows changed.

    Every album is attempted and committed on its own. The ones Deezer could
    not answer for stay as they are and are raised together at the end.
    """
    changed = 0
    failures: list[str] = []
    for album_id in album_ids:
        if stop is not None and stop.is_set():
            break
        try:
            cover = deezer_client.album_cover(album_id)
        except deezer_client.DeezerClientError as exc:
            failures.append(f"album {album_id}: {type(exc).__name__}: {exc}")
            continue
        changed += _store_cover(bind, album_id, cover)
    if failures:
        raise CoverRepairError(
            f"Cover lookup failed for {len(failures)} of {len(album_ids)} albums "
            f"({changed} rows repaired): " + "; ".join(failures)
        )
    return changed


def _run_startup(album_ids: list[str]) -> None:
    changed = repair_covers(engine, album_ids, stop=_stop_event)
    print(f"Cover repair: stored direct cover addresses in {changed} rows.")


def start() -> None:
    """Repair stored covers in the background, so startup never waits on Deezer."""
    _stop_event.clear()
    album_ids = pending_albums(engine)
    if not album_ids:
        return
    print(f"Cover repair: looking up the covers of {len(album_ids)} albums.")
    threading.Thread(
        target=_run_startup, args=(album_ids,), name="cover-repair", daemon=True
    ).start()


def stop() -> None:
    """End the startup run after the album it is on."""
    _stop_event.set()
