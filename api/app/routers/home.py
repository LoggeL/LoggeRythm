"""Home/discovery endpoints: curated mixes, charts collections, mood shelves.

All shelves are built from real sources — Deezer charts/genre-charts and
Last.fm similarity/tag data resolved to playable Deezer tracks, personalised
with the signed-in user's local play/like/follow history. Routes are sync
(`def`) so FastAPI runs them in a threadpool, letting them freely mix the
blocking DB session with blocking network calls.
"""
from __future__ import annotations

import hashlib
import logging
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from copy import deepcopy
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Generic, Literal, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import get_current_user, get_current_user_optional
from ..db.models import (
    FollowedArtist,
    Like,
    Play,
    Playlist,
    PlaylistTrack,
    StoredTrack,
    User,
)
from ..db.session import get_db, release_connection
from ..schemas.track import AlbumSummary, RadarTrack, Track, load_artists
from ..services import daypart_mix as dm
from ..services import deezer_client as dc
from ..services import catalog_requests, deezer_discovery, radar_preload
from ..services.catalog_snapshot import CatalogResult, CatalogSnapshots
from ..services.discovery import DiscoveryError, run_jobs
from ..services.hidden_recommendations import HiddenSets, filter_tracks, hidden_sets
from ..services.lastfm_client import LastfmError
from ..services import radar_rotation as rotation
from ..services.radar_rotation import RadarArtist, RadarStore
from ..services.weekly_mix import WeeklyDraw
from ..services.singleflight_cache import SingleFlightTtlCache
from ..services.track_identity import (
    TrackDescriptor,
    descriptor_from_mapping,
    same_recording,
)
from .errors import to_http

router = APIRouter(prefix="/api/home", tags=["home"])
logger = logging.getLogger(__name__)


class Shelf(BaseModel):
    key: str
    title: str
    subtitle: str = ""
    cover: str = ""
    tracks: list[Track]


class DaypartMix(Shelf):
    """„Dein Freitagabend“: the Tagesmix for the listener's current daypart.

    Always ``key="daypart"``. With too little history at this daypart
    (fewer than 6 distinct tracks played in the last 56 days) the response is
    ``available: false`` with a ``reason``, an empty ``tracks`` list and no
    subtitle — never a 204 and never an empty "successful" mix.
    """

    available: bool
    reason: str | None = None
    daypart: Literal["morning", "afternoon", "evening", "night"]
    # ISO weekday (1 = Monday … 7 = Sunday) of the daypart's own day; the night
    # after midnight belongs to the previous day.
    weekday: int
    day_class: Literal["weekday", "weekend"]
    # End of the daypart in the listener's zone (ISO 8601 with offset).
    valid_until: datetime


# Curated charts collections → Deezer genre-chart IDs.
_CHART_COLLECTIONS = [
    {"key": "top-global", "id": 0, "title": "Top 50 Global", "subtitle": "Was gerade die Welt bewegt"},
    {"key": "pop", "id": 132, "title": "Pop Hits", "subtitle": "Die größten Pop-Hits"},
    {"key": "hiphop", "id": 116, "title": "Hip-Hop Vibes", "subtitle": "Neue Bars, heiße Beats"},
    {"key": "rock", "id": 152, "title": "Rock Anthems", "subtitle": "Gitarren laut gestellt"},
    {"key": "electro", "id": 106, "title": "Electronic Pulse", "subtitle": "Club Sounds & elektronische Hits"},
]

# Mood chips → ordered Last.fm tag candidates (first non-empty wins).
_MOODS: dict[str, list[str]] = {
    "chill": ["chill", "relax"],
    "focus": ["focus", "instrumental"],
    "workout": ["workout", "happy"],
    "party": ["party", "dance"],
}


def _hidden_for(db: Session, user: User | None) -> HiddenSets | None:
    """The listener's „Nicht interessiert" sets; None for signed-out callers."""
    return hidden_sets(db, user.id) if user is not None else None


def _filter_shelves(shelves: list[Shelf], hidden: HiddenSets | None) -> list[Shelf]:
    """Drop hidden tracks/artists from shelves, per listener, after the caches.

    Returns copies (cached shelves are shared and must stay untouched); a
    shelf left without tracks disappears and a cover from a hidden track is
    replaced by a remaining one.
    """
    if hidden is None or not hidden:
        return shelves
    out: list[Shelf] = []
    for shelf in shelves:
        tracks = filter_tracks(list(shelf.tracks), hidden)
        if not tracks:
            continue
        if len(tracks) == len(shelf.tracks):
            out.append(shelf)
            continue
        covers = {t.cover for t in tracks if t.cover}
        cover = shelf.cover if shelf.cover in covers else next(
            (t.cover for t in tracks if t.cover), ""
        )
        out.append(shelf.model_copy(update={"tracks": tracks, "cover": cover}))
    return out


def _cover_of(tracks: list[dict]) -> str:
    for t in tracks:
        if t.get("cover"):
            return t["cover"]
    return ""


def _chart_tracks(genre_id: int) -> list[dict]:
    data = dc._public_get(f"/chart/{genre_id}")
    if not isinstance(data, dict):
        raise dc.DeezerClientError(f"Chart {genre_id} returned a non-object response")
    track_section = data.get("tracks")
    if not isinstance(track_section, dict):
        raise dc.DeezerClientError(f"Chart {genre_id} has no valid tracks object")
    tracks = track_section.get("data")
    if not isinstance(tracks, list):
        raise dc.DeezerClientError(f"Chart {genre_id} has no valid tracks.data list")
    for index, track in enumerate(tracks):
        if not isinstance(track, dict):
            raise dc.DeezerClientError(
                f"Chart {genre_id} has a non-object track at index {index}"
            )
    return dc.dedupe_public_tracks(
        dc.normalize_public_tracks(tracks, enrich_missing_details=False), fetch_record_types=False,
    )


def _dedupe(tracks: list[dict]) -> list[dict]:
    valid = [t for t in tracks if str(t.get("id", ""))]
    return dc.dedupe_public_tracks(valid)


def _user_seed_tracks(db: Session, user: User, limit: int = 3) -> list[str]:
    """One lasting favourite, one current favourite and one repeat discovery.

    A completed 14-day window ending at the start of this ISO week keeps
    downloads stable. New listeners can start immediately with current plays.
    """
    day = date.today()
    monday = datetime.combine(day - timedelta(days=day.weekday()), datetime.min.time())
    start = monday - timedelta(days=14)
    hidden = hidden_sets(db, user.id)
    eligible = [Play.user_id == user.id, Play.deezer_id != ""]
    if hidden.artist_ids:
        eligible.append(Play.artist_id.not_in(hidden.artist_ids))
    if hidden.track_ids:
        eligible.append(Play.deezer_id.not_in(hidden.track_ids))
    before = db.scalar(select(Play.id).where(*eligible, Play.played_at < monday).limit(1))
    if before is not None:
        eligible.append(Play.played_at < monday)
    recent = Play.played_at >= start
    rows = db.execute(
        select(
            Play.deezer_id.label("track"),
            func.max(Play.artist_id).label("artist"),
            func.max(Play.artist).label("name"),
            func.count().label("plays"),
            func.count().filter(recent).label("recent"),
            func.count(func.distinct(func.date(Play.played_at))).filter(recent).label("days"),
            func.min(Play.played_at).label("first"),
        ).where(*eligible).group_by(Play.deezer_id)
        .order_by(func.count().desc(), Play.deezer_id)
    ).all()
    if not rows:
        likes = db.scalars(
            select(Like).where(Like.user_id == user.id, Like.deezer_id != "",
                               Like.deezer_id.not_in(hidden.track_ids))
            .order_by(Like.created_at.desc(), Like.id.desc())
        )
        chosen, repeated, seen = [], [], set()
        for liked in likes:
            credits = load_artists(liked.artists_json, liked.artist)
            if any(str(a.id) in hidden.artist_ids for a in credits):
                continue
            artist = ((str(credits[0].id) if credits else "")
                      or liked.artist.strip().casefold() or liked.deezer_id)
            (repeated if artist in seen else chosen).append(liked.deezer_id)
            seen.add(artist)
            if len(chosen) == limit:
                break
        return (chosen + repeated)[:limit]
    fresh = sorted((row for row in rows if row.recent), key=lambda r: (-r.recent, r.track))
    discoveries = [r for r in fresh if r.first >= start and r.days >= 2]
    selected: list[str] = []
    artists: set[str] = set()

    def performer(row) -> str:
        return row.artist or row.name.strip().casefold() or row.track

    def take(candidates) -> None:
        for row in candidates:
            artist = performer(row)
            if row.track not in selected and artist not in artists:
                artists.add(artist)
                selected.append(row.track)
                return

    if limit > 0:
        take(rows)
    if len(selected) < limit:
        # Keep the only qualifying discovery for slot three when another current
        # favourite can take slot two. Otherwise the all-time list would fill it.
        new_artists = {performer(r) for r in discoveries} - artists
        if limit >= 3 and len(new_artists) == 1:
            take(r for r in fresh if performer(r) not in new_artists)
        if len(selected) < 2:
            take(fresh)
    if len(selected) < limit:
        take(discoveries)
    # A quiet fortnight, or only one artist in the library, still makes a mix.
    while len(selected) < min(limit, len(rows)):
        count = len(selected)
        take(rows)
        if count == len(selected):
            selected.extend(r.track for r in rows if r.track not in selected)
            break
    return selected[:limit]


def _user_top_artists(
    db: Session, user: User, *, hidden_artist_ids: frozenset[str], limit: int = 3,
) -> list[tuple[str, str]]:
    """Most played artists as (name, Deezer artist id); falls back to follows.

    Grouped by artist id: similar-artist discovery needs the id, and plays
    without one (old history) cannot seed it. Artists the listener marked
    „Nicht interessiert" never seed recommendations.
    """
    play_where = [Play.user_id == user.id, Play.artist_id != "", Play.artist != ""]
    follow_where = [FollowedArtist.user_id == user.id]
    if hidden_artist_ids:
        play_where.append(Play.artist_id.not_in(hidden_artist_ids))
        follow_where.append(FollowedArtist.artist_id.not_in(hidden_artist_ids))
    rows = db.execute(
        select(Play.artist_id, func.max(Play.artist).label("name"), func.count().label("c"))
        .where(*play_where)
        .group_by(Play.artist_id)
        .order_by(func.count().desc(), Play.artist_id)
        .limit(limit)
    ).all()
    arts = [(str(r.name), str(r.artist_id)) for r in rows]
    if arts:
        return arts
    follows = db.scalars(
        select(FollowedArtist)
        .where(*follow_where)
        .order_by(FollowedArtist.created_at.desc())
        .limit(limit)
    ).all()
    return [(f.name, str(f.artist_id)) for f in follows if f.name and f.artist_id]


_RADAR_MIN_PLAYS = rotation.MIN_PLAYS


@dataclass(frozen=True)
class RadarResult(CatalogResult):
    # One entry per album before the visual caps. A followed contributor wins
    # here even if a different source represents the recording on the shelf.
    albums: tuple[dict, ...] = ()


def _radar_artists(
    db: Session, user: User, *, hidden_artist_ids: frozenset[str], limit: int | None = None,
) -> list[RadarArtist]:
    """The artists the radar should watch, in watch order.

    The 60 most played artists with two plays in 90 days, plus every follow.
    Rotation caps provider work, independently of the size of this pool.
    Artists the listener hid („Nicht interessiert") are not watched at all.
    Each entry also carries what a client needs to explain the watch: the
    artist's name, the play count in that window, and whether they are followed.
    """
    since = datetime.now(timezone.utc).replace(tzinfo=None) - rotation.PLAY_WINDOW
    # One row per (artist, spelling of the name): an artist ID can have been
    # recorded under several names, and with an empty one.
    rows = db.execute(
        select(
            Play.artist_id,
            Play.artist,
            func.count().label("plays"),
            func.max(Play.played_at).label("last_played_at"),
            func.max(Play.id).label("last_play_id"),
        )
        .where(Play.user_id == user.id, Play.artist_id != "", Play.played_at >= since)
        .group_by(Play.artist_id, Play.artist)
    ).all()
    play_counts: dict[str, int] = {}
    # artist_id -> (recency of the most recent named play, that play's name)
    played_names: dict[str, tuple[tuple[datetime, int], str]] = {}
    for r in rows:
        play_counts[r.artist_id] = play_counts.get(r.artist_id, 0) + r.plays
        name = r.artist.strip()
        if not name:
            continue
        recency = (r.last_played_at, r.last_play_id)
        known = played_names.get(r.artist_id)
        if known is None or recency > known[0]:
            played_names[r.artist_id] = (recency, name)

    # All follows participate in the rotation. The batch limit is applied
    # only after the last successful check of each source is known.
    follows = rotation.followed_sources(user.id)
    if hidden_artist_ids:
        follows = follows.where(FollowedArtist.artist_id.not_in(hidden_artist_ids))
    follows = follows.order_by(FollowedArtist.created_at.desc(), FollowedArtist.id.desc())
    followed_names: dict[str, str] = {}
    for aid, name in db.execute(follows):
        if aid and aid not in hidden_artist_ids:
            followed_names.setdefault(aid, name.strip())

    follow_order = {aid: i for i, aid in enumerate(followed_names)}
    labels = rotation.artist_labels(db, user.id)
    excluded = rotation.excluded_albums(db, user.id)

    def watched(artist_id: str) -> RadarArtist:
        played_name = played_names.get(artist_id)
        return RadarArtist(
            artist_id=artist_id,
            # Follow and play rows both legitimately allow an empty name
            # (column default ""). Stay honest about that: report "" rather
            # than inventing a name or failing the whole radar for one row.
            name=followed_names.get(artist_id)
            or (played_name[1] if played_name is not None else ""),
            play_count=play_counts.get(artist_id, 0),
            followed=artist_id in followed_names,
            follow_order=follow_order.get(artist_id, 0),
            labels=labels.get(artist_id, frozenset()),
            excluded_albums=excluded.get(artist_id, frozenset()),
        )

    ids: list[str] = [
        artist_id
        for artist_id, plays in sorted(
            play_counts.items(), key=lambda item: (-item[1], item[0])
        )
        if plays >= _RADAR_MIN_PLAYS and artist_id not in hidden_artist_ids
    ]
    ids = ids[:rotation.BATCH]
    seen: set[str] = set(ids)
    ids.extend(aid for aid in followed_names if aid not in seen)
    return [watched(artist_id) for artist_id in ids[:limit]]


def _radar_reason(artist: RadarArtist) -> dict:
    """The `RadarReason` wire dict for a track produced by `artist`."""
    if not artist.followed and artist.play_count < _RADAR_MIN_PLAYS:
        raise RuntimeError(
            f"Release Radar watches artist {artist.artist_id} without a reason: "
            f"not followed and only {artist.play_count} plays in the last 90 days"
        )
    return {
        # "followed" wins when the artist is both followed and played.
        "kind": "followed" if artist.followed else "played",
        "artist_id": artist.artist_id,
        "artist_name": artist.name,
        "play_count": artist.play_count,
    }


_RADAR_TRACKS_PER_ARTIST = 2
_RADAR_MAX_WORKERS = 2
# Up to this many artists (or a tenth of the watch list) may fail and the radar
# is still served. Beyond that it is Deezer or our code being broken.
_RADAR_MIN_TOLERATED_FAILURES = 3

# A released album's first tracks do not change within hours, and every
# listener watching the same artist asks for the same album. Radar-scoped so
# album pages (full track lists, fresh contributors) never see these entries.
_RADAR_ALBUM_TTL_SEC = 12 * 3600
_radar_album_cache = SingleFlightTtlCache[tuple[str, int, frozenset[str]], dict | None](
    ttl_seconds=_RADAR_ALBUM_TTL_SEC, max_entries=2048, max_inflight=8,
)


def _radar_album_detail(album_id: str, track_limit: int, *, refresh: bool,
                        labels: frozenset[str] = frozenset()) -> dict | None:
    """Share album data only between identical label selections for 12 h.

    A confirmed mismatch is cacheable. Provider failures propagate. Return
    a copy because the radar annotates each track with its release date.
    """
    def lookup() -> dict | None:
        if labels:
            return dc.album_for_labels(album_id, track_limit, labels)
        return dc.album_detail(album_id, track_limit=track_limit)

    detail = _radar_album_cache.get(
        (str(album_id), track_limit, labels),
        lookup,
        refresh=refresh,
    )
    return deepcopy(detail)


def _artist_new_tracks(
    artist_id: str,
    cutoff: str,
    *,
    refresh: bool = False,
    labels: frozenset[str] = frozenset(),
    excluded_albums: frozenset[str] = frozenset(),
) -> list[dict]:
    """Up to `_RADAR_TRACKS_PER_ARTIST` newest tracks from an artist's recent
    releases (cutoff <= release_date <= today), newest release first. Future
    pre-release albums must not enter the radar: Deezer exposes their available
    singles under the future-dated album as well as under their already
    released single entries. Each track is tagged with `release_date` so
    callers can sort the merged radar globally.
    """
    albums = dc.artist_albums(artist_id, refresh=refresh)
    today = date.today().isoformat()
    recent = sorted(
        (
            a
            for a in albums
            if cutoff <= a.get("release_date", "") <= today
        ),
        key=lambda a: a.get("release_date", ""),
        reverse=True,
    )
    tracks: list[dict] = []
    collected_descs: list[TrackDescriptor] = []
    for al in recent:
        if str(al["id"]) in excluded_albums:
            continue  # Leave both slots available for this artist's own releases.
        # Full albums can have dozens of songs. Only the remaining radar slots
        # need performer-credit lookups, so trim before normalizing metadata.
        detail = _radar_album_detail(
            al["id"], _RADAR_TRACKS_PER_ARTIST - len(tracks), refresh=refresh, labels=labels,
        )
        if detail is None:
            continue  # Other performer on the same artist page. Neither slot was used.
        for t in detail.get("tracks", []):
            if labels and str(t.get("artist_id")) != artist_id and not any(
                str(credit.get("id")) == artist_id for credit in t.get("artists", [])
            ):
                # A compilation under the right imprint can also include
                # tracks that do not credit the selected artist at all.
                continue
            desc = descriptor_from_mapping(t)
            if any(same_recording(existing, desc) for existing in collected_descs):
                continue
            # Real Track field (survives serialization) + drives global sort.
            t["release_date"] = detail.get("release_date", "")
            tracks.append(t)
            collected_descs.append(desc)
            if len(tracks) >= _RADAR_TRACKS_PER_ARTIST:
                return tracks
    return tracks


def _radar_loader(db: Session, user: User, artists: list[RadarArtist], hidden: HiddenSets,
                  refresh: bool):
    """Both the foreground and snapshot job use the same single-flight cache.

    Capture only immutable identity and the engine. A detached, unbound session
    can still assemble a single batch, but cannot rotate over multiple batches.
    """
    uid = user.id
    engine = db.bind if db is not None else None
    store = RadarStore(engine, uid, user.created_at) if engine is not None else None
    if len(artists) > rotation.BATCH and store is None:
        raise RuntimeError("Rotating the release radar requires a bound database")
    owner = _personal_cache_owner(user) if store is not None else (uid, getattr(user, "created_at", None))
    # Play counts and their ordering change during ordinary playback. Neither
    # is permission to refresh 60 remote catalogs again.
    members = tuple(sorted((a.artist_id, a.followed, a.labels, a.excluded_albums) for a in artists))
    key = (*owner, date.today(), members)

    def load(progressed=None):
        result = _radar_cache.get(
            key,
            lambda: _assemble_radar(uid, artists, refresh, progressed,
                                    hidden=hidden, store=store),
            refresh=refresh,
        )
        if result.missing:
            _radar_cache.discard(key)
        return result

    return key, load


@router.get("/release-radar", response_model=list[RadarTrack])
def release_radar(
    refresh: bool = False,
    notifications: bool = False,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
) -> list[dict]:
    """Recent songs (last 90 days), at most two per followed/top artist.

    Fans out per artist over the 24h-cached album lists, then pulls the newest
    release's tracks. A few failed sources keep their last good entries,
    are logged as an error and named in `missing` on `/release-radar/state`.
    `notifications` returns the album feed before shelf limits. A Deezer quota, an expired
    session, more than a few failures, a failure of every artist or an empty
    result caused by failures aborts the response. Signed-out or no artist
    history → empty list, frontend hides the section.

    Every track carries `radar_reason`: the watched artist whose release list
    produced it and why that artist is watched. That source artist can differ
    from the track's primary artist (Deezer lists releases an artist merely
    contributes to), which is what lets a client explain an unfamiliar name.
    """
    if user is None:
        return []
    user_id = user.id
    hidden = hidden_sets(db, user_id)
    # Hiding a watched artist changes `artists` and so the key; hidden tracks
    # are filtered per request below, never inside the shared entry.
    artists = _radar_artists(db, user, hidden_artist_ids=hidden.artist_ids)
    _, load = _radar_loader(db, user, artists, hidden, refresh)
    release_connection(db)
    radar = load()
    return filter_tracks(list(radar.albums) if notifications else radar.items, hidden)


# The unfiltered radar per listener and watch list. Android Auto's radar folder,
# the release-notify job and the web home all hit /release-radar; without this
# each call repeated the per-artist Deezer fan-out. A failed assembly raises
# (DiscoveryError via to_http) and is never cached; neither is an incomplete one.
_RADAR_TTL_SEC = 6 * 3600
_radar_cache = SingleFlightTtlCache[tuple, RadarResult](
    ttl_seconds=_RADAR_TTL_SEC, max_entries=512, max_inflight=4,
)


def discard_release_radar(user_id: int) -> int:
    """Drop every cached radar of ``user_id`` (history or account deletion)."""
    removed = _snapshots.discard_where(
        lambda key: isinstance(key, tuple) and key[:2] == ("radar", user_id)
    )
    return removed + _radar_cache.discard_where(lambda key: key[0] == user_id)


def _assemble_radar(user_id: int, artists: list[RadarArtist], refresh: bool,
                    progressed: Callable[[], None] | None = None, *,
                    hidden: HiddenSets, store: RadarStore | None = None) -> RadarResult:
    """The unfiltered radar (callers filter per request, so a later unhide
    shows up without a rebuild); only the listener's visible tracks are preloaded.

    ``hidden`` must be loaded on the request thread: this may run in a
    snapshot worker, which has no database session.
    """
    started = datetime.now(timezone.utc).replace(tzinfo=None)
    pool = artists
    previous = store.load() if store else {}
    counter = catalog_requests.Counter()
    artists, waiting = rotation.choose(pool, previous, started)
    if waiting and not refresh:
        # A partial response is polled until its retry window opens. Polls
        # must neither advance the rotation nor recheck healthy sources.
        artists = []
    if not pool:
        if store and previous:
            store.save([], {}, set(), started)
        return RadarResult([])

    cutoff = (date.today() - rotation.RELEASE_WINDOW).isoformat()
    produced: dict[int, list[dict]] = {}
    failed: dict[int, dc.DeezerClientError] = {}
    tolerated = max(_RADAR_MIN_TOLERATED_FAILURES, len(artists) // 10)

    def transient_failures() -> int:
        # A withdrawn artist (404) fails the same way every time and says
        # nothing about Deezer being down.
        return sum(not isinstance(e, dc.TrackUnavailable) for e in failed.values())

    def hopeless() -> bool:
        # A quota or a dead session fails every further lookup too.
        return transient_failures() > tolerated or any(
            isinstance(e, (dc.RateLimited, dc.AuthExpired)) for e in failed.values()
        )

    def abort() -> None:
        errors = [(artists[index], failed[index]) for index in sorted(failed)]
        error = DiscoveryError(
            f"Release Radar failed for {len(errors)} of {len(artists)} artists: "
            + "; ".join(f"artist {artist.artist_id}: {e}" for artist, e in errors),
            failures=tuple(e for _, e in errors),
        )
        raise to_http(error) from errors[0][1]

    with ThreadPoolExecutor(max_workers=_RADAR_MAX_WORKERS) as ex:
        futures = {
            ex.submit(
                counter.run, _artist_new_tracks, artist.artist_id, cutoff, refresh=refresh,
                labels=artist.labels, excluded_albums=artist.excluded_albums,
            ): index
            for index, artist in enumerate(artists)
        }
        for fut in as_completed(futures):
            if fut.cancelled():
                continue
            index = futures[fut]
            try:
                produced[index] = fut.result()
            except dc.DeezerClientError as e:
                failed[index] = e
                if hopeless():
                    # Do not keep asking an upstream that is not answering.
                    for pending in futures:
                        pending.cancel()
            finally:
                if progressed is not None:
                    progressed()

    if failed and (hopeless() or len(failed) == len(artists)):
        abort()

    updates = {artists[i].artist_id: tracks for i, tracks in produced.items()}
    failed_ids = {artists[i].artist_id for i in failed}
    if not produced and waiting and not any(
        p.checked_at is not None for a in pool if (p := previous.get(a.artist_id))
    ):
        raise HTTPException(503, "Release radar sources are waiting for retry")

    # Merge in watch order rather than lookup-completion order. The sort below
    # is stable, so when several watched artists produce the same track the
    # dedupe keeps the first watched artist's copy — and with it a reason that
    # is the same on every request.
    tracks: list[dict] = []
    for artist in pool:
        reason = _radar_reason(artist)
        old = previous.get(artist.artist_id)
        if artist.artist_id in updates:
            source = updates[artist.artist_id]
        elif old is not None:
            source = [t for t in old.tracks if cutoff <= t["release_date"] <= date.today().isoformat()]
        else:
            continue
        for t in source:
            # Previously retained sources also feed notifications and preloads.
            if str(t.get("album_id")) not in artist.excluded_albums:
                tracks.append({**t, "radar_reason": dict(reason)})

    tracks.sort(key=lambda t: t.get("release_date", ""), reverse=True)
    valid_tracks = [t for t in tracks if t.get("id", "")]
    # Merge identical recordings across Single / EP / Album releases (preferring
    # Album > EP > Single) while keeping the first watched artist's radar_reason.
    deduped = counter.run(dc.dedupe_public_tracks, valid_tracks, preserve_fields=("radar_reason",),
                          fetch_record_types=bool(produced))
    per_artist: dict[str, int] = {}
    out: list[dict] = []
    for t in deduped:
        # Cap at two songs per primary artist, even when collaborations surface
        # the same artist across several source artists' albums.
        key = str(t.get("artist_id") or t.get("artist") or "")
        if per_artist.get(key, 0) >= _RADAR_TRACKS_PER_ARTIST:
            continue
        per_artist[key] = per_artist.get(key, 0) + 1
        out.append(t)
    radar = out[:100]
    albums: dict[str, dict] = {}
    for track in valid_tracks:
        album = str(track.get("album_id") or "")
        if album and (album not in albums or (
            albums[album]["radar_reason"]["kind"] != "followed"
            and track["radar_reason"]["kind"] == "followed"
        )):
            albums[album] = track
    missing = tuple(a.name or a.artist_id for a in waiting)
    if failed:
        # An empty radar next to failures would read as "nothing new".
        if not radar and transient_failures():
            abort()
        logger.error(
            "Serving an incomplete radar to user %s. Release Radar failed for %d of %d artists: %s",
            user_id, len(failed), len(artists),
            "; ".join(f"artist {artists[i].artist_id}: {failed[i]}" for i in sorted(failed)),
        )
        missing += tuple(artists[i].name or artists[i].artist_id for i in sorted(failed))
    if user_id is None:
        raise RuntimeError(
            "Release Radar preload requires a persisted user, but user.id is None"
        )
    # Warm the server cache for the newest releases. This only queues work for
    # a background worker and returns; download failures are reported by that
    # worker (services/radar_preload.py), never through this response. Hidden
    # tracks/artists are never shown to this listener, so never downloaded.
    if produced:
        if store:
            try:
                store.save(pool, updates, failed_ids, started)
            except rotation.SourcesChanged as exc:
                raise HTTPException(409, "Die Quellen für deinen Radar haben sich geändert. Lade ihn erneut.") from exc
        retained = [
            source.checked_at for a in pool if a.artist_id not in updates
            and (source := previous.get(a.artist_id)) is not None and source.checked_at is not None
        ]
        ended = datetime.now(timezone.utc).replace(tzinfo=None)
        logger.info(
            "Release Radar checked=%d followed=%d failed=%d retained=%d pending=%d "
            "oldest_success_seconds=%d catalog_gets=%d elapsed_ms=%d",
            len(artists), sum(a.followed for a in artists), len(failed), len(retained),
            len(pool) - len(updates) - len(retained),
            max(0, int((ended - min([started, *retained])).total_seconds())),
            counter.attempts, max(0, int((ended - started).total_seconds() * 1000)),
        )
        radar_preload.schedule(filter_tracks(radar, hidden), user_id=user_id)
    return RadarResult(radar, missing, tuple(albums.values()))


T = TypeVar("T")


class CatalogState(BaseModel, Generic[T]):
    state: Literal["loading", "ready", "failed"]
    completed: int
    total: int
    items: list[T] | None
    # Sources (by name) that could not be loaded; ``items`` lacks their entries.
    missing: list[str]
    updated_at: datetime | None
    error: str | None


_snapshots = CatalogSnapshots()


@router.get("/release-radar/state", response_model=CatalogState[RadarTrack])
def radar_state(refresh: bool = False, user: User = Depends(get_current_user),
                db: Session = Depends(get_db)):
    user_id = user.id
    hidden = hidden_sets(db, user_id)
    # Hiding a watched artist changes this list and thus rebuilds the snapshot.
    artists = _radar_artists(db, user, hidden_artist_ids=hidden.artist_ids)
    # A refresh serves the previous items until the new list is ready.
    # Never carry those items over to a reused user ID or a cleared history.
    # Do not show the previous performer's results while a corrected
    # discography is loading, including during an in-flight refresh.
    scopes = frozenset(
        (a.artist_id, a.labels, a.excluded_albums) for a in artists if a.labels or a.excluded_albums
    )
    owner = ("radar", *_personal_cache_owner(user), scopes)
    signature, load = _radar_loader(db, user, artists, hidden, refresh)
    state = _snapshots.read(owner, signature, min(len(artists), rotation.BATCH),
                            load, refresh=refresh)
    # Filter the snapshot's public copy, never the stored entry: hiding an
    # artist must take effect on the next poll without rebuilding the radar.
    if state["items"] is not None:
        # A previous snapshot can be served during refresh. Drop removed
        # sources immediately and reflect current follow status and counts.
        current = {a.artist_id: a for a in artists}
        visible = []
        for track in filter_tracks(list(state["items"]), hidden):
            if "radar_reason" in track:
                source = current.get(track["radar_reason"]["artist_id"])
                if source is None and state["state"] != "ready":
                    continue
                if source is not None:
                    track = {**track, "radar_reason": _radar_reason(source)}
            visible.append(track)
        state = {**state, "items": visible}
    return state


@router.get("/new-releases/state", response_model=CatalogState[AlbumSummary])
def releases_state(refresh: bool = False):
    return _snapshots.read("new-releases", date.today(), dc.new_release_source_count(),
                           lambda progress: dc.new_releases(refresh=refresh, progressed=progress),
                           refresh=refresh)


# Global (never hidden-filtered) and identical for every listener; Home loads it
# on every cold start. Failures raise and are never cached.
_CHARTS_COLLECTIONS_TTL_SEC = 1800
_charts_collections_cache = SingleFlightTtlCache[tuple, list[Shelf]](
    ttl_seconds=_CHARTS_COLLECTIONS_TTL_SEC, max_entries=4, max_inflight=1,
)


@router.get("/charts-collections", response_model=list[Shelf])
def charts_collections() -> list[Shelf]:
    return _charts_collections_cache.get(
        ("charts", date.today()), _build_chart_collections
    )


def _build_chart_collections() -> list[Shelf]:
    charts = _CHART_COLLECTIONS
    if not charts:
        raise RuntimeError("No chart collections are configured")
    results: dict[int, list[dict]] = {}
    failures: dict[int, Exception] = {}
    with ThreadPoolExecutor(max_workers=min(5, len(charts))) as pool:
        futures = {
            pool.submit(_chart_tracks, int(chart["id"])): index
            for index, chart in enumerate(charts)
        }
        for future in as_completed(futures):
            index = futures[future]
            try:
                results[index] = future.result()
            except Exception as error:
                failures[index] = error

    if failures:
        details = "; ".join(
            f"chart {charts[index]['id']}: {failures[index]}"
            for index in sorted(failures)
        )
        error = dc.DeezerClientError(
            f"Chart collections failed for {len(failures)} of {len(charts)} charts: "
            f"{details}"
        )
        raise to_http(error) from failures[min(failures)]

    shelves: list[Shelf] = []
    for index, c in enumerate(charts):
        tracks = results[index]
        if not tracks:
            continue
        shelves.append(
            Shelf(
                key=str(c["key"]),
                title=str(c["title"]),
                subtitle=str(c["subtitle"]),
                cover=_cover_of(tracks),
                tracks=tracks[:50],
            )
        )
    return shelves


@router.get("/mood/{tag:path}", response_model=list[Track])
def mood(
    tag: str,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
) -> list[dict]:
    # Artist tags can include slashes, e.g. Pop/Rock.
    if tag.strip() in {"", ".", ".."} or len(tag) > 120 or not tag.isprintable():
        raise HTTPException(422, "Invalid radio tag")
    tags = _MOODS.get(tag, [tag])
    hidden = _hidden_for(db, user)
    release_connection(db)
    try:
        tracks = deezer_discovery.mood_tracks(tags, 40)
    except (dc.DeezerClientError, LastfmError, DiscoveryError) as error:
        raise to_http(error) from error
    return filter_tracks(tracks, hidden) if hidden is not None else tracks


@router.get("/because-you-listened", response_model=list[Shelf])
def because_you_listened(
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
    key: str | None = None,
) -> list[Shelf]:
    """Per-artist recommendation rails seeded from the user's most-played artists.

    Returns up to 3 shelves ("Weil du <Artist> gehört hast"), each a seed artist
    plus recommended playable Deezer tracks. If the user is signed out or has no
    plays/follows to seed from, returns an empty list (explicit) — the frontend
    simply won't render the section. Hidden tracks/artists are filtered out.
    """
    hidden = _hidden_for(db, user)
    return _filter_shelves(
        _because_you_listened_shelves(user, db, key, hidden_artist_ids=_hidden_artist_ids(hidden)),
        hidden,
    )


def _hidden_artist_ids(hidden: HiddenSets | None) -> frozenset[str]:
    """Hidden artist ids for seed selection; signed-out callers hide nothing."""
    return hidden.artist_ids if hidden is not None else frozenset()


def _because_you_listened_shelves(
    user: User | None, db: Session, key: str | None = None, *,
    hidden_artist_ids: frozenset[str],
) -> list[Shelf]:
    """Track-unfiltered "Weil du … gehört hast" shelves (cacheable across requests).

    Hidden artists never seed a shelf; callers that cache the result must key
    it by ``hidden_artist_ids`` so a hide/unhide picks new seeds.
    """
    if user is None:
        return []

    # Read seeds on the request thread before provider work starts. SQLAlchemy
    # sessions must not be passed to these concurrent jobs.
    artists = _user_top_artists(db, user, hidden_artist_ids=hidden_artist_ids, limit=3)

    if key is not None:
        artists = [artist for artist in artists if _because_key(artist[0]) == key]

    release_connection(db)
    try:
        results = run_jobs({
            name: lambda artist_id=artist_id: _dedupe(deezer_discovery.related_artists_tracks(artist_id))
            for name, artist_id in artists
        }, max_workers=3)
    except (dc.DeezerClientError, LastfmError, DiscoveryError) as error:
        raise to_http(error) from error

    shelves: list[Shelf] = []
    for artist, tracks in results.items():
        if not tracks:
            continue
        shelves.append(
            Shelf(
                key=_because_key(artist),
                title=f"Weil du {artist} gehört hast",
                subtitle="Ähnliche Künstler:innen, die dir gefallen könnten",
                cover=_cover_of(tracks),
                tracks=tracks[:30],
            )
        )

    return shelves


# The "Für dich" mixes are an expensive per-user Last.fm/Deezer fan-out that
# changes slowly — cache each user's result in-process for 1h so repeated home
# loads (and multiple tabs) don't recompute it every time.
_MIXES_TTL_SEC = 3600
_MIXES_CACHE_MAX = 256
# Keyed by (listener, hidden artist ids): hidden artists never seed the
# "Entdecke Neues" mix, so a hide/unhide must not be served the old seeds.
# The listener part is _personal_cache_owner (None when signed out).
_mixes_cache = SingleFlightTtlCache[
    tuple[tuple[int, datetime, int] | None, frozenset[str], date], list[Shelf]
](
    ttl_seconds=_MIXES_TTL_SEC, max_entries=_MIXES_CACHE_MAX, max_inflight=6,
)

# Per-account generation of the play-seeded caches (_mixes_cache and the
# account's _section_cache entries). discard_personal_mixes bumps it, so a
# load still in flight from before a history delete or an account deletion
# lands under a key nobody asks for again.
_personal_cache_generations: dict[int, int] = {}
_personal_cache_generations_lock = threading.Lock()


def _personal_cache_owner(user: User) -> tuple[int, datetime, int]:
    """Owner part of a play-seeded cache key: id, created_at, generation.

    created_at is part of it because SQLite reuses a deleted user's id.
    """
    if user.id is None or user.created_at is None:
        raise RuntimeError(
            "Personal home cache needs a persisted user, but "
            f"id={user.id!r} created_at={user.created_at!r}"
        )
    with _personal_cache_generations_lock:
        generation = _personal_cache_generations.get(user.id, 0)
    return (user.id, user.created_at, generation)


def discard_personal_mixes(user_id: int) -> int:
    """Drop ``user_id``'s cached „Für dich" mixes and personal section shelves.

    Run after the play history changed (history delete) and on account
    deletion; returns how many entries were dropped.
    """
    with _personal_cache_generations_lock:
        _personal_cache_generations[user_id] = (
            _personal_cache_generations.get(user_id, 0) + 1
        )

    def owned(key: tuple) -> bool:
        owner = key[0]
        return owner is not None and owner[0] == user_id

    return _mixes_cache.discard_where(owned) + _section_cache.discard_where(owned)


@router.get("/mixes", response_model=list[Shelf])
def mixes(
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
) -> list[Shelf]:
    hidden = _hidden_for(db, user)
    hidden_artist_ids = _hidden_artist_ids(hidden)
    cache_key = (
        _personal_cache_owner(user) if user is not None else None,
        hidden_artist_ids,
        date.today(),
    )
    release_connection(db)  # may wait for another request's load
    try:
        shelves = _mixes_cache.get(
            cache_key, lambda: _build_mixes(user, db, hidden_artist_ids=hidden_artist_ids)
        )
    except (dc.DeezerClientError, LastfmError, DiscoveryError) as error:
        raise to_http(error) from error
    return _filter_shelves(shelves, hidden)


_CHILL_MIX_SIZE = 30


def _chill_draw_seed(user: User | None, day: date) -> str:
    """Seed of the chill shelf's draw: one selection per listener and day.

    Within a day it stays the same, so a cache rebuild or a mix detail page
    re-reading the shelf gets the tracks the home page showed. Signed-out
    visitors have no identity and share one selection per day, like they share
    the "anon" mixes cache entry.
    """
    if user is None:
        listener = "anon"
    else:
        if user.id is None:
            raise RuntimeError("Chill mix draw needs a persisted user, but user.id is None")
        listener = f"user:{user.id}"
    return f"home-mix:chill:{day.isoformat()}:{listener}"


_WEEKLY_MIX_SIZE = 30


def _weekly_draw_seed(user: User, day: date) -> str:
    """Seed of "Dein Mix der Woche": one selection per listener and ISO week.

    This sets the order for the initial draw. A successful selection is then
    stored for the rest of the week, including across provider pool changes.
    """
    if user.id is None:
        raise RuntimeError("Weekly mix draw needs a persisted user, but user.id is None")
    iso_year, iso_week, _weekday = day.isocalendar()
    return f"home-mix:weekly:{iso_year}-W{iso_week:02d}:user:{user.id}"


def _weekly_draw(pool: list[dict], seed: str) -> list[dict]:
    """The pool in a fixed per-seed order: each track ranks by a hash of seed and id.

    Unlike a seeded shuffle, a track keeps its rank when the Deezer pool gains
    or loses other tracks, so a slightly different pool changes the head only
    where it actually changed.
    """
    def rank(track: dict) -> str:
        track_id = str(track.get("id") or "").strip()
        if not track_id:
            raise ValueError(f"Weekly mix pool track without an id: {track!r}")
        return hashlib.sha256(f"{seed}:{track_id}".encode("utf-8")).hexdigest()

    return sorted(pool, key=rank)


def _build_mixes(
    user: User | None, db: Session, key: str | None = None, *,
    hidden_artist_ids: frozenset[str],
) -> list[Shelf]:
    today = date.today()
    wants_weekly = user is not None and key in (None, "weekly")
    # Detached renderers have no store. API requests always carry a bound session.
    draw = (WeeklyDraw.open(db.bind, user.id, user.created_at, today)
            if wants_weekly and db.bind is not None else None)
    saved = draw.tracks if draw else None
    seeds = _user_seed_tracks(db, user)[:3] if wants_weekly and saved is None else []
    artists = (
        _user_top_artists(db, user, hidden_artist_ids=hidden_artist_ids)[:2]
        if user is not None and key in (None, "discover") else []
    )
    # Server-local date, like the release radar. Read here on the request
    # thread, where the user object belongs, not inside a provider job.
    chill_seed = _chill_draw_seed(user, today)
    weekly_seed = _weekly_draw_seed(user, today) if user is not None else ""
    jobs: dict[str, Callable[[], list[dict]]] = {}
    if seeds:
        jobs["weekly"] = lambda: deezer_discovery.track_mix_pool(seeds)
    if key in (None, "chill"):
        jobs["chill"] = lambda: deezer_discovery.mood_tracks(
            _MOODS["chill"], _CHILL_MIX_SIZE, seed=chill_seed,
        )
    jobs.update({
        f"artist-{index}": lambda artist_id=artist_id: deezer_discovery.related_artists_tracks(artist_id)
        for index, (_name, artist_id) in enumerate(artists)
    })
    release_connection(db)
    results = run_jobs(jobs)
    shelves: list[Shelf] = []

    if wants_weekly:
        if saved is None:
            pool = _weekly_draw(_dedupe(results.get("weekly", [])), weekly_seed)
            saved = [Track.model_validate(t) for t in pool[:_WEEKLY_MIX_SIZE]]
            if draw and saved:
                saved = draw.publish(saved)
        if saved:
            shelves.append(
                Shelf(
                    key="weekly",
                    title="Dein Mix der Woche",
                    subtitle="Aus deinen Dauerfavoriten und den letzten zwei Wochen",
                    cover=next((t.cover for t in saved if t.cover), ""),
                    tracks=saved,
                )
            )

    # 2) Entspannt am Abend — chill mood, a new draw per listener and day.
    chill = results.get("chill")
    if chill:
        shelves.append(
            Shelf(
                key="chill",
                title="Entspannt am Abend",
                subtitle="Lehne dich zurück und genieße den Moment",
                cover=_cover_of(chill),
                tracks=chill,
            )
        )

    # 3) Entdecke Neues — tracks from artists similar to the user's favourites.
    discover: list[dict] = []
    if user is not None:
        discover = _dedupe([
            track for index in range(len(artists)) for track in results[f"artist-{index}"]
        ])[:24]
    if not discover and key in (None, "discover"):
        discover = deezer_discovery.mood_tracks(_MOODS["party"], 24)
    if discover:
        shelves.append(
            Shelf(
                key="discover",
                title="Entdecke Neues",
                subtitle="Neue Musik von Künstler:innen, die du noch nicht kennst",
                cover=_cover_of(discover),
                tracks=discover,
            )
        )

    # Fallback: never return an empty home — seed from the global chart.
    if not shelves and key in (None, "top"):
        top = _chart_tracks(0)
        if top:
            shelves.append(
                Shelf(
                    key="top",
                    title="Top Hits",
                    subtitle="Die größten Songs gerade",
                    cover=_cover_of(top),
                    tracks=top[:30],
                )
            )

    return shelves


ShelfGroup = Literal["charts", "mixes", "because"]
_section_cache = SingleFlightTtlCache[tuple, list[Shelf]](
    ttl_seconds=3600, max_entries=1024, max_inflight=16,
)


def _because_key(artist: str) -> str:
    return f"byl-{artist.lower().replace(' ', '-')}"


@router.get("/sections/{group}", response_model=list[str])
def section_keys(group: ShelfGroup, user: User | None = Depends(get_current_user_optional),
                 db: Session = Depends(get_db)) -> list[str]:
    if group == "charts":
        return [chart["key"] for chart in _CHART_COLLECTIONS]
    if group == "mixes":
        return ["weekly", "chill", "discover"] if user else ["chill", "discover"]
    if user is None:
        return []
    hidden_artist_ids = hidden_sets(db, user.id).artist_ids
    return [
        _because_key(name)
        for name, _id in _user_top_artists(db, user, hidden_artist_ids=hidden_artist_ids, limit=3)
    ]


@router.get("/sections/{group}/items", response_model=list[Shelf])
def section_items(group: ShelfGroup, key: str, user: User | None = Depends(get_current_user_optional),
                  db: Session = Depends(get_db)) -> list[Shelf]:
    # Charts are browsed explicitly and stay complete; mixes and "because"
    # rails are recommendations and drop the listener's hidden items.
    hidden = _hidden_for(db, user) if group != "charts" else None
    hidden_artist_ids = _hidden_artist_ids(hidden)

    def load() -> list[Shelf]:
        if group == "charts":
            chart = next((item for item in _CHART_COLLECTIONS if item["key"] == key), None)
            if chart is None:
                raise HTTPException(404, f"Unknown chart {key}")
            tracks = _chart_tracks(chart["id"])[:50]
            return [Shelf(key=key, title=chart["title"], subtitle=chart["subtitle"],
                          cover=_cover_of(tracks), tracks=tracks)] if tracks else []
        if group == "because":
            return _because_you_listened_shelves(
                user, db, key, hidden_artist_ids=hidden_artist_ids,
            )
        if key not in ("weekly", "chill", "discover", "top"):
            return []
        return _build_mixes(user, db, key, hidden_artist_ids=hidden_artist_ids)

    owner = _personal_cache_owner(user) if user and group != "charts" else None
    # Hidden artists change which artists seed a shelf, so they are part of the key.
    cache_key = (owner, group, key, date.today(), hidden_artist_ids)
    release_connection(db)  # may wait for another request's load
    try:
        shelves = _section_cache.get(cache_key, load)
    except (dc.DeezerClientError, LastfmError, DiscoveryError) as error:
        raise to_http(error) from error
    return _filter_shelves(shelves, hidden)


# Automatic history playlists ("Auf Wiederholung", "Vergessene Favoriten").
# Both are pure SQL over the user's own `plays` rows — no provider calls.
_HISTORY_MIX_SIZE = 30
# Below this many qualifying tracks the history is too thin for a playlist:
# the mix is left out of the response and clients simply do not show it.
_HISTORY_MIX_MIN_TRACKS = 5
_ON_REPEAT_WINDOW = timedelta(days=30)
_ON_REPEAT_MIN_PLAYS = 2
_FORGOTTEN_WINDOW_START = timedelta(days=365)
_FORGOTTEN_WINDOW_END = timedelta(days=90)
_FORGOTTEN_QUIET_PERIOD = timedelta(days=60)
_FORGOTTEN_MIN_PLAYS = 3


def _play_track_rows(db: Session, user_id: int, *where, min_plays: int):
    """Per-track play aggregates for `user_id`, most-played first.

    Ties break on the most recent play, then the Deezer id, so the order is
    stable across requests.
    """
    return db.execute(
        select(
            Play.deezer_id,
            func.max(Play.title).label("title"),
            func.max(Play.artist).label("artist"),
            func.max(Play.artist_id).label("artist_id"),
            func.max(Play.artists_json).label("artists_json"),
            func.max(Play.album).label("album"),
            func.max(Play.album_id).label("album_id"),
            func.max(Play.cover_url).label("cover_url"),
            func.max(Play.duration_sec).label("duration_sec"),
            func.count(Play.id).label("plays"),
        )
        .where(Play.user_id == user_id, Play.deezer_id != "", *where)
        .group_by(Play.deezer_id)
        .having(func.count(Play.id) >= min_plays)
        .order_by(func.count(Play.id).desc(), func.max(Play.played_at).desc(), Play.deezer_id)
    ).all()


def _track_from_play_row(row) -> Track:
    return Track(
        id=row.deezer_id,
        title=row.title or "",
        artist=row.artist or "",
        artist_id=row.artist_id or "",
        artists=load_artists(row.artists_json, row.artist or "", row.artist_id or ""),
        album=row.album or "",
        album_id=row.album_id or "",
        cover=row.cover_url or "",
        duration_sec=max(int(row.duration_sec or 0), 0),
    )


def _history_shelf(key: str, title: str, subtitle: str, tracks: list[Track]) -> Shelf | None:
    """The shelf, or None when the history is too thin to make a playlist."""
    if len(tracks) < _HISTORY_MIX_MIN_TRACKS:
        return None
    return Shelf(
        key=key,
        title=title,
        subtitle=subtitle,
        cover=next((t.cover for t in tracks if t.cover), ""),
        tracks=tracks,
    )


def _on_repeat_shelf(db: Session, user_id: int, now: datetime) -> Shelf | None:
    """Auf Wiederholung: the user's most-played tracks of the last 30 days."""
    rows = _play_track_rows(
        db, user_id, Play.played_at >= now - _ON_REPEAT_WINDOW, min_plays=_ON_REPEAT_MIN_PLAYS,
    )[:_HISTORY_MIX_SIZE]
    return _history_shelf(
        "on-repeat",
        "Auf Wiederholung",
        "Deine meistgehörten Songs der letzten 30 Tage",
        [_track_from_play_row(r) for r in rows],
    )


def _forgotten_favorites_shelf(db: Session, user_id: int, now: datetime) -> Shelf | None:
    """Vergessene Favoriten: played a lot 3–12 months ago, silent for 60 days."""
    recently_played = set(
        db.scalars(
            select(Play.deezer_id)
            .where(Play.user_id == user_id, Play.played_at >= now - _FORGOTTEN_QUIET_PERIOD)
            .distinct()
        ).all()
    )
    rows = _play_track_rows(
        db,
        user_id,
        Play.played_at >= now - _FORGOTTEN_WINDOW_START,
        Play.played_at <= now - _FORGOTTEN_WINDOW_END,
        min_plays=_FORGOTTEN_MIN_PLAYS,
    )
    tracks = [_track_from_play_row(r) for r in rows if r.deezer_id not in recently_played]
    return _history_shelf(
        "forgotten-favorites",
        "Vergessene Favoriten",
        "Songs, die du vor Monaten oft gehört hast – seit 60 Tagen nicht mehr",
        tracks[:_HISTORY_MIX_SIZE],
    )


@router.get("/personal-mixes", response_model=list[Shelf])
def personal_mixes(
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
) -> list[Shelf]:
    """Zero-latency SQL personal mixes built purely from local history (no external API calls).

    Produces up to three shelves:
    - ``on-repeat`` ("Auf Wiederholung"): up to 30 tracks played at least twice
      in the last 30 days, most-played first
    - ``forgotten-favorites`` ("Vergessene Favoriten"): up to 30 tracks played at
      least three times 3–12 months ago and not at all in the last 60 days
    - ``unheard-cuts``: tracks by followed artists in the local library/cache never played yet

    A history mix with fewer than five qualifying tracks is omitted — the
    explicit "not enough history" result. Signed-out callers get ``[]``.
    """
    if user is None:
        return []
    if user.id is None:
        raise RuntimeError("Personal mixes need a persisted user, but user.id is None")

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    shelves: list[Shelf] = [
        shelf
        for shelf in (
            _on_repeat_shelf(db, user.id, now),
            _forgotten_favorites_shelf(db, user.id, now),
        )
        if shelf is not None
    ]

    # 3) Unheard Cuts — tracks by followed artists in local library/cache never played by user.
    followed_names = {
        name.strip().casefold()
        for name in db.scalars(
            select(FollowedArtist.name).where(FollowedArtist.user_id == user.id)
        ).all()
        if name and name.strip()
    }
    if followed_names:
        all_played_ids = set(
            db.scalars(
                select(Play.deezer_id).where(Play.user_id == user.id).distinct()
            ).all()
        )
        unheard: list[Track] = []
        seen_unheard: set[str] = set()

        def _consider_unheard(
            tid: str,
            title: str,
            artist: str,
            artists_json: str,
            album: str,
            album_id: str,
            cover: str,
            duration_sec: int,
            gain_db: float | None = None,
        ) -> None:
            if len(unheard) >= 30 or not tid or tid in all_played_ids or tid in seen_unheard:
                return
            if artist.strip().casefold() not in followed_names:
                return
            seen_unheard.add(tid)
            artists = load_artists(artists_json, artist)
            unheard.append(
                Track(
                    id=tid,
                    title=title,
                    artist=artist,
                    artist_id=artists[0].id if artists else "",
                    artists=artists,
                    album=album,
                    album_id=album_id,
                    cover=cover,
                    duration_sec=max(int(duration_sec or 0), 0),
                    loudness_gain_db=gain_db,
                )
            )

        for lk in db.scalars(
            select(Like).where(Like.user_id == user.id).order_by(Like.created_at.desc())
        ).all():
            _consider_unheard(
                lk.deezer_id,
                lk.title,
                lk.artist,
                lk.artists_json,
                lk.album,
                lk.album_id,
                lk.cover_url or "",
                lk.duration_sec,
                lk.loudness_gain_db,
            )

        if len(unheard) < 30:
            pt_rows = db.scalars(
                select(PlaylistTrack)
                .join(Playlist, Playlist.id == PlaylistTrack.playlist_id)
                .where((Playlist.user_id == user.id) | Playlist.is_public.is_(True))
                .order_by(PlaylistTrack.added_at.desc())
                .limit(200)
            ).all()
            for pt in pt_rows:
                _consider_unheard(
                    pt.deezer_id,
                    pt.title,
                    pt.artist,
                    pt.artists_json,
                    pt.album,
                    pt.album_id,
                    pt.cover_url or "",
                    pt.duration_sec,
                    pt.loudness_gain_db,
                )

        if len(unheard) < 30:
            for st in db.scalars(
                select(StoredTrack)
                .where(StoredTrack.status == "ready")
                .order_by(StoredTrack.created_at.desc())
                .limit(200)
            ).all():
                _consider_unheard(
                    st.deezer_id,
                    st.title,
                    st.artist,
                    "[]",
                    st.album,
                    "",
                    st.cover_url or "",
                    st.duration_sec,
                    st.loudness_gain_db,
                )

        if unheard:
            shelves.append(
                Shelf(
                    key="unheard-cuts",
                    title="Ungehörte Tracks deiner Artists",
                    subtitle="Songs von Künstler:innen, denen du folgst – noch nie gespielt",
                    cover=next((t.cover for t in unheard if t.cover), ""),
                    tracks=unheard,
                )
            )

    return _filter_shelves(shelves, hidden_sets(db, user.id))


# Tagesmix: one composition per account, zone, local day, daypart, day class
# and set of hidden artists. The key changes when the daypart ends
# (valid_until), so an entry is never served after it; the TTL only bounds
# memory (the longest daypart, night across a DST fall-back, lasts 8 hours).
# Hidden artist ids are part of the key because they shape the subtitle and
# the fresh half (hidden tracks are filtered per request). The account's
# created_at is part of it because SQLite reuses a deleted user's id; account
# deletion also drops the entries (discard_daypart_mixes). Each entry carries
# the history revision its seeds were loaded at and is served only while that
# history is unchanged (dm.history_unchanged), so history deletes apply at once.
_DAYPART_TTL_SEC = 8 * 3600
_daypart_cache = SingleFlightTtlCache[
    tuple, tuple[dm.DaypartMixResult, dm.HistoryRevision]
](
    ttl_seconds=_DAYPART_TTL_SEC, max_entries=1024, max_inflight=8,
)


def discard_daypart_mixes(user_id: int) -> int:
    """Drop every cached Tagesmix of ``user_id`` (account deletion)."""
    return _daypart_cache.discard_where(lambda key: key[0] == user_id)


def _daypart_now() -> datetime:
    """Aware UTC now (a seam for tests)."""
    return datetime.now(timezone.utc)


def _daypart_response(result: dm.DaypartMixResult, hidden: HiddenSets) -> DaypartMix:
    slot = result.slot
    tracks = filter_tracks(list(result.tracks), hidden)
    return DaypartMix(
        key="daypart",
        title=result.title,
        subtitle=result.subtitle,
        cover=next((t.cover for t in tracks if t.cover), ""),
        tracks=tracks,
        available=result.available,
        reason=result.reason,
        daypart=slot.daypart,
        weekday=slot.weekday,
        day_class=slot.day_class,
        valid_until=slot.valid_until,
    )


@router.get("/daypart-mix", response_model=DaypartMix)
def daypart_mix(
    tz: str | None = Query(
        default=None,
        description="Required. The listener's IANA time zone, e.g. Europe/Berlin; "
        "missing or unknown → 400.",
    ),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DaypartMix:
    """Tagesmix: „Dein Montagmorgen“ … „Deine Samstagnacht“.

    Half the listener's own tracks at this daypart and day class (plays of the
    last 56 days, bucketed in `tz`), half fresh Deezer Track-mix tracks seeded
    from the top three of them, interleaved 1 familiar : 2 fresh (≤ 30).
    Dayparts: Morgen 05–11, Nachmittag 11–17, Abend 17–22, Nacht 22–05 (00–05
    belongs to the previous day's night). Too little history →
    ``available: false``. A Deezer failure is an error response naming the
    cause, never an empty mix.
    """
    try:
        zone = dm.parse_zone(tz)
    except dm.InvalidTimeZone as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if user.id is None:
        raise RuntimeError("Daypart mix needs a persisted user, but user.id is None")

    now = _daypart_now()
    slot = dm.daypart_slot(now, zone)
    hidden = hidden_sets(db, user.id)
    cache_key = (
        user.id,
        user.created_at,
        zone.key,
        slot.day.isoformat(),
        slot.daypart,
        slot.day_class,
        hidden.artist_ids,
    )
    hit, cached = _daypart_cache.peek(cache_key)
    if hit:
        if cached is None:
            raise RuntimeError(f"Daypart mix cache held None for {cache_key!r}")
        cached_result, cached_revision = cached
        if dm.history_unchanged(db, user.id, cached_revision):
            return _daypart_response(cached_result, hidden)
        # History up to the cached revision changed (a delete): recompose.
        _daypart_cache.discard(cache_key)

    revision = dm.history_revision(db, user.id)
    seeds = dm.load_seeds(db, user.id, now, slot, zone, revision=revision)
    usable = dm.usable_seeds(seeds, hidden)
    if len(usable) < dm.MIN_SEED_TRACKS:
        # Not cached: a few more plays at this daypart can make it available.
        return _daypart_response(dm.unavailable(slot), hidden)
    release_connection(db)
    try:
        result, _revision = _daypart_cache.get(
            cache_key,
            lambda: (
                dm.compose(slot, seeds, usable, hidden, deezer_discovery.track_mix_pool),
                revision,
            ),
        )
    except (dc.DeezerClientError, DiscoveryError) as error:
        raise to_http(error) from error
    return _daypart_response(result, hidden)
