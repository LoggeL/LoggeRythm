"""Store direct CDN addresses for missing, generic and redirecting covers.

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
from typing import NamedTuple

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
from ..identifiers import is_deezer_id
from . import deezer_client

_ADDRESS_PREFIX = "https://api.deezer.com/album/"
_REDIRECT_COVER = re.compile(
    r"https://api\.deezer\.com/album/([1-9][0-9]{0,31})/image(?:\?size=[a-z]+)?"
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
    """Some covers could not be looked up. The message names every failure."""


class TrackCoverKey(NamedTuple):
    track_id: str
    title: str
    artist: str
    album: str
    album_id: str

    def eligible(self) -> bool:
        return (is_deezer_id(self.track_id) and bool(self.track_id.strip("0"))
                and all(part.strip() for part in (self.title, self.artist, self.album)))


def stored_cover(db: Session, key: TrackCoverKey) -> str | None:
    """Only trust server metadata for the exact recording and album."""
    stored = db.get(StoredTrack, key.track_id)
    if (stored is not None
            and (stored.title, stored.artist, stored.album) == (key.title, key.artist, key.album)
            and deezer_client.is_cdn_cover(stored.cover_url)):
        return stored.cover_url
    return None


def pending_tracks(bind: Engine) -> list[TrackCoverKey]:
    """Old journals lacking album IDs and likes saved without an image."""
    pending: set[TrackCoverKey] = set()
    with Session(bind) as db:
        for model in (Play, Like):
            stmt = select(model.deezer_id, model.title, model.artist, model.album, model.album_id)
            stmt = stmt.where(or_(model.cover_url.is_(None), model.cover_url == ""))
            if model is Play:
                stmt = stmt.where(Play.album_id == "")  # others use the album repair
            for row in db.execute(stmt.distinct()):
                key = TrackCoverKey(*row)
                if key.eligible():
                    pending.add(key)
    return sorted(pending)


def repair_track_covers(
    bind: Engine, tracks: Collection[TrackCoverKey], *, stop: threading.Event | None = None,
) -> int:
    changed = 0
    failures: list[str] = []
    for key in tracks:
        if stop is not None and stop.is_set():
            break
        with Session(bind) as db:
            cover = stored_cover(db, key)
        if cover is None:
            try:
                cover = deezer_client.track_cover(*key)
            except deezer_client.DeezerClientError as exc:
                failures.append(f"track {key.track_id}: {type(exc).__name__}: {exc}")
                continue
        with Session(bind) as db, db.begin():
            for model in (Play, Like):
                changed += db.execute(
                    update(model).where(
                        model.deezer_id == key.track_id, model.title == key.title,
                        model.artist == key.artist, model.album == key.album,
                        model.album_id == key.album_id,
                        or_(model.cover_url.is_(None), model.cover_url == ""),
                    ).values(cover_url=cover)
                ).rowcount
    if failures:
        raise CoverRepairError(
            f"Track artwork failed for {len(failures)} of {len(tracks)} tracks "
            f"({changed} rows repaired): " + "; ".join(failures)
        )
    return changed


def _deezer_album_id(album_id: str | int | None) -> str | None:
    album = str(album_id if album_id is not None else "").strip()
    if not (album.isascii() and album.isdigit() and len(album) <= 32 and album.strip("0")):
        return None
    return album


def album_needing_cover(cover: str | None, album_id: str | int | None) -> str | None:
    """The Deezer album whose cover has to be looked up for a reported track.

    ``None`` when the track already has a loadable cover, or names no Deezer
    album one could be looked up for.
    """
    if not cover or deezer_client.is_placeholder_cover(cover):
        return _deezer_album_id(album_id)
    redirect = _REDIRECT_COVER.fullmatch(cover)
    return redirect.group(1) if redirect else None


def _missing_play_cover(db: Session, album_id: str | None = None):
    """Narrow via SQL, then match the entire URL before replacing a stored image."""
    candidates = select(Play.cover_url).where(or_(*(
        Play.cover_url.like(f"https://%.dzcdn.net/images/cover/{marker}/%")
        for marker in deezer_client.PLACEHOLDER_ART_IDS
    )))
    if album_id is not None:
        candidates = candidates.where(Play.album_id == album_id)
    placeholders = [
        url for url in db.scalars(candidates.distinct()) if deezer_client.is_placeholder_cover(url)
    ]
    return or_(_COVERLESS_PLAY, Play.cover_url.in_(placeholders))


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
                album = album_needing_cover(address, None)
                if album:
                    albums.add(album)
        for album_id in db.scalars(
            select(Play.album_id).where(_missing_play_cover(db)).distinct()
        ):
            album = _deezer_album_id(album_id)
            if album is not None:
                albums.add(album)
    return sorted(albums, key=int)


def _redirects(db: Session, model, album_id: str) -> list[str]:
    # The prefix is a DB filter only. Never rewrite a custom URL merely
    # because it starts the same way as a known redirect.
    candidates = db.scalars(
        select(model.cover_url)
        .where(model.cover_url.like(f"{_ADDRESS_PREFIX}{album_id}/image%"))
        .distinct()
    )
    return [address for address in candidates if _REDIRECT_COVER.fullmatch(address)]


def _pending_plays(db: Session, album_id: str):
    return (
        Play.album_id == album_id,
        or_(_missing_play_cover(db, album_id), Play.cover_url.in_(_redirects(db, Play, album_id))),
    )


def _reuse_play_cover(bind: Engine, album_id: str) -> int:
    """Use unambiguous server metadata for an exact album ID and title.

    The storage index may already have the artwork for a played track. Its
    request history survives eviction. Never use a client-supplied cover as
    the source of artwork for somebody else's history.
    """
    with Session(bind) as db, db.begin():
        target = (*_pending_plays(db, album_id), Play.album != "")
        stored = (
            select(Play.album, StoredTrack.cover_url)
            .join(StoredTrack, StoredTrack.deezer_id == Play.deezer_id)
            .where(*target, StoredTrack.album == Play.album)
        )
        history = (
            select(Play.album, TrackRequest.cover_url)
            .join(TrackRequest, TrackRequest.deezer_id == Play.deezer_id)
            .where(*target, Play.title != "", Play.artist != "",
                   TrackRequest.title == Play.title, TrackRequest.artist == Play.artist)
        )
        evidence = [
            (album, url) for album, url in db.execute(stored.union(history))
            if deezer_client.is_cdn_cover(url)
        ]
        if len(evidence) != 1:
            return 0
        album, url = evidence[0]
        return db.execute(
            update(Play).where(*target, Play.album == album).values(cover_url=url)
        ).rowcount


def _store_cover(bind: Engine, album_id: str, cover: str) -> int:
    changed = 0
    with Session(bind) as db, db.begin():
        for model in _COVER_MODELS:
            redirects = _redirects(db, model, album_id)
            if not redirects:
                continue
            changed += db.execute(
                update(model)
                .where(model.cover_url.in_(redirects))
                .values(cover_url=cover)
            ).rowcount
        changed += db.execute(
            update(Play)
            .where(Play.album_id == album_id, _missing_play_cover(db, album_id))
            .values(cover_url=cover)
        ).rowcount
    return changed


def _play_track_id(bind: Engine, album_id: str) -> str | None:
    with Session(bind) as db:
        track_id = db.scalar(
            select(Play.deezer_id)
            .where(*_pending_plays(db, album_id))
            .order_by(Play.id.desc())
            .limit(1)
        )
    if track_id and len(track_id) <= 32 and track_id.isascii() and track_id.isdecimal():
        return track_id
    return None


def _repair_recordings(
    bind: Engine, album_id: str, placeholder: deezer_client.PlaceholderCover,
    failures: list[str], stop: threading.Event | None,
) -> int:
    """One compilation can have a different replacement for each recording."""
    with Session(bind) as db:
        ids = db.scalars(select(Play.deezer_id).where(*_pending_plays(db, album_id)).distinct()).all()
    if not ids:
        failures.append(f"album {album_id}: {placeholder} and no play to verify")
    track_errors: list[str] = []
    changed = 0
    for track_id in ids:
        if stop is not None and stop.is_set():
            break
        try:
            cover = deezer_client.recording_cover(album_id, track_id, known_track=placeholder.track)
        except deezer_client.DeezerClientError as exc:
            track_errors.append(f"track {track_id}: {type(exc).__name__}: {exc}")
            continue
        # Never copy a different edition's artwork to another track or change
        # the release metadata. Re-check the target after external requests.
        with Session(bind) as db, db.begin():
            changed += db.execute(
                update(Play).where(*_pending_plays(db, album_id), Play.deezer_id == track_id)
                .values(cover_url=cover)
            ).rowcount
    if track_errors:
        failures.append(f"album {album_id}: " + "; ".join(track_errors))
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
    for album_id in album_ids:
        if stop is not None and stop.is_set():
            return changed
        changed += _reuse_play_cover(bind, album_id)
    if changed:
        pending = set(pending_albums(bind))
        album_ids = [aid for aid in album_ids if aid in pending]
    failures: list[str] = []
    for album_id in album_ids:
        if stop is not None and stop.is_set():
            break
        try:
            cover = deezer_client.album_cover(album_id, track_id=_play_track_id(bind, album_id))
        except deezer_client.PlaceholderCover as exc:
            changed += _repair_recordings(bind, album_id, exc, failures, stop)
            continue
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


def _run_startup(
    album_ids: list[str], tracks: list[TrackCoverKey], stop: threading.Event,
) -> None:
    changed = 0
    failures: list[CoverRepairError] = []
    try:
        changed += repair_covers(engine, album_ids, stop=stop)
    except CoverRepairError as exc:
        failures.append(exc)
    try:
        changed += repair_track_covers(engine, tracks, stop=stop)
    except CoverRepairError as exc:
        failures.append(exc)
    if failures:
        raise ExceptionGroup("Cover repair did not finish", failures)
    print(f"Cover repair: stored direct cover addresses in {changed} rows.")


def start() -> None:
    """Repair stored covers in the background, so startup never waits on Deezer."""
    global _stop_event
    _stop_event = threading.Event()
    album_ids = pending_albums(engine)
    tracks = pending_tracks(engine)
    if not album_ids and not tracks:
        return
    print(f"Cover repair: checking {len(album_ids)} albums and {len(tracks)} tracks.")
    threading.Thread(
        target=_run_startup, args=(album_ids, tracks, _stop_event), name="cover-repair", daemon=True
    ).start()


def stop() -> None:
    """End the startup run after the album it is on."""
    _stop_event.set()
