"""Home/discovery endpoints: curated mixes, charts collections, mood shelves.

All shelves are built from real sources — Deezer charts/genre-charts and
Last.fm similarity/tag data resolved to playable Deezer tracks, personalised
with the signed-in user's local play/like/follow history. Routes are sync
(`def`) so FastAPI runs them in a threadpool, letting them freely mix the
blocking DB session with blocking network calls.
"""
from __future__ import annotations

import random
from typing import Callable, Generic, Literal, TypeVar
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import get_current_user, get_current_user_optional
from ..db.models import FollowedArtist, Like, Play, Playlist, PlaylistTrack, StoredTrack, User
from ..db.session import get_db
from ..schemas.track import AlbumSummary, RadarTrack, Track, load_artists
from ..services.catalog_snapshot import CatalogSnapshots
from ..services import deezer_client as dc
from ..services import deezer_discovery, radar_preload
from ..services.discovery import DiscoveryError, run_jobs
from ..services.lastfm_client import LastfmError
from ..services.singleflight_cache import SingleFlightTtlCache
from ..services.track_identity import (
    TrackDescriptor,
    descriptor_from_mapping,
    same_recording,
)
from .errors import to_http

router = APIRouter(prefix="/api/home", tags=["home"])


class Shelf(BaseModel):
    key: str
    title: str
    subtitle: str = ""
    cover: str = ""
    tracks: list[Track]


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


def _user_seed_tracks(db: Session, user: User, limit: int = 5) -> list[str]:
    """Deezer ids of the user's most played tracks; falls back to recent likes."""
    rows = db.execute(
        select(Play.deezer_id, func.count().label("c"))
        .where(Play.user_id == user.id, Play.deezer_id != "")
        .group_by(Play.deezer_id)
        .order_by(func.count().desc(), Play.deezer_id)
        .limit(limit)
    ).all()
    seeds = [str(r.deezer_id) for r in rows]
    if seeds:
        return seeds
    likes = db.scalars(
        select(Like)
        .where(Like.user_id == user.id)
        .order_by(Like.created_at.desc())
        .limit(limit)
    ).all()
    return [str(lk.deezer_id) for lk in likes if lk.deezer_id]


def _user_top_artists(db: Session, user: User, limit: int = 3) -> list[tuple[str, str]]:
    """Most played artists as (name, Deezer artist id); falls back to follows.

    Grouped by artist id: similar-artist discovery needs the id, and plays
    without one (old history) cannot seed it.
    """
    rows = db.execute(
        select(Play.artist_id, func.max(Play.artist).label("name"), func.count().label("c"))
        .where(Play.user_id == user.id, Play.artist_id != "", Play.artist != "")
        .group_by(Play.artist_id)
        .order_by(func.count().desc(), Play.artist_id)
        .limit(limit)
    ).all()
    arts = [(str(r.name), str(r.artist_id)) for r in rows]
    if arts:
        return arts
    follows = db.scalars(
        select(FollowedArtist)
        .where(FollowedArtist.user_id == user.id)
        .order_by(FollowedArtist.created_at.desc())
        .limit(limit)
    ).all()
    return [(f.name, str(f.artist_id)) for f in follows if f.name and f.artist_id]


_RADAR_MIN_PLAYS = 2


@dataclass(frozen=True)
class RadarArtist:
    """An artist the radar watches, with the facts that explain why."""

    artist_id: str
    # From the user's own follow/play rows; "" when none of them stored a name.
    name: str
    # The user's plays of this artist in the last 90 days (0 if none).
    play_count: int
    followed: bool


def _radar_artists(db: Session, user: User, limit: int = 60) -> list[RadarArtist]:
    """The artists the radar should watch, in watch order.

    All artists the user played at least twice in the last 90 days (most-played
    first), plus followed artists — capped to bound the per-artist API fan-out.
    Each entry also carries what a client needs to explain the watch: the
    artist's name, the play count in that window, and whether they are followed.
    """
    since = datetime.utcnow() - timedelta(days=90)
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

    # Every follow decides the "followed" flag; only the most recent `limit`
    # follows add artists to the watch list (unchanged fan-out bound).
    follows = db.scalars(
        select(FollowedArtist)
        .where(FollowedArtist.user_id == user.id)
        .order_by(FollowedArtist.created_at.desc(), FollowedArtist.id.desc())
    ).all()
    followed_names = {f.artist_id: f.name.strip() for f in follows if f.artist_id}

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
        )

    ids: list[str] = [
        artist_id
        for artist_id, plays in sorted(
            play_counts.items(), key=lambda item: (-item[1], item[0])
        )
        if plays >= _RADAR_MIN_PLAYS
    ]
    seen: set[str] = set(ids)
    for f in follows[:limit]:
        if f.artist_id and f.artist_id not in seen:
            seen.add(f.artist_id)
            ids.append(f.artist_id)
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


def _artist_new_tracks(
    artist_id: str,
    cutoff: str,
    *,
    refresh: bool = False,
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
        # Full albums can have dozens of songs. Only the remaining radar slots
        # need performer-credit lookups, so trim before normalizing metadata.
        detail = dc.album_detail(al["id"], track_limit=_RADAR_TRACKS_PER_ARTIST - len(tracks))
        for t in detail.get("tracks", []):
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


@router.get("/release-radar", response_model=list[RadarTrack])
def release_radar(
    refresh: bool = False,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
) -> list[dict]:
    """Recent songs (last 90 days), at most two per followed/top artist.

    Fans out per artist over the 24h-cached album lists, then pulls the newest
    release's tracks. Any per-artist failure aborts the response after all
    lookups finish so clients never accept a partial radar as a successful
    refresh. Signed-out or no artist history → empty list, frontend hides the
    section.

    Every track carries `radar_reason`: the watched artist whose release list
    produced it and why that artist is watched. That source artist can differ
    from the track's primary artist (Deezer lists releases an artist merely
    contributes to), which is what lets a client explain an unfamiliar name.
    """
    if user is None:
        return []
    artists = _radar_artists(db, user)
    return _assemble_radar(user.id, artists, refresh)


def _assemble_radar(user_id: int, artists: list[RadarArtist], refresh: bool,
                    progressed: Callable[[], None] | None = None) -> list[dict]:
    if not artists:
        return []

    cutoff = (date.today() - timedelta(days=90)).isoformat()
    produced: dict[int, list[dict]] = {}
    failures: list[tuple[str, dc.DeezerClientError]] = []
    with ThreadPoolExecutor(max_workers=_RADAR_MAX_WORKERS) as ex:
        futures = {
            ex.submit(
                _artist_new_tracks, artist.artist_id, cutoff, refresh=refresh
            ): index
            for index, artist in enumerate(artists)
        }
        for fut in as_completed(futures):
            index = futures[fut]
            try:
                produced[index] = fut.result()
            except dc.DeezerClientError as e:
                failures.append((artists[index].artist_id, e))
            finally:
                if progressed is not None:
                    progressed()

    if failures:
        details = "; ".join(
            f"artist {artist_id}: {error}" for artist_id, error in failures
        )
        error = DiscoveryError(
            f"Release Radar failed for {len(failures)} of "
            f"{len(artists)} artists: {details}",
            failures=tuple(error for _, error in failures),
        )
        raise to_http(error) from failures[0][1]

    # Merge in watch order rather than lookup-completion order. The sort below
    # is stable, so when several watched artists produce the same track the
    # dedupe keeps the first watched artist's copy — and with it a reason that
    # is the same on every request.
    tracks: list[dict] = []
    for index, artist in enumerate(artists):
        reason = _radar_reason(artist)
        for t in produced[index]:
            tracks.append({**t, "radar_reason": dict(reason)})

    tracks.sort(key=lambda t: t.get("release_date", ""), reverse=True)
    valid_tracks = [t for t in tracks if t.get("id", "")]
    # Merge identical recordings across Single / EP / Album releases (preferring
    # Album > EP > Single) while keeping the first watched artist's radar_reason.
    deduped = dc.dedupe_public_tracks(valid_tracks, preserve_fields=("radar_reason",))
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
    if user_id is None:
        raise RuntimeError(
            "Release Radar preload requires a persisted user, but user.id is None"
        )
    # Warm the server cache for the newest releases. This only queues work for
    # a background worker and returns; download failures are reported by that
    # worker (services/radar_preload.py), never through this response.
    radar_preload.schedule(radar, user_id=user_id)
    return radar


T = TypeVar("T")


class CatalogState(BaseModel, Generic[T]):
    state: Literal["loading", "ready", "failed"]
    completed: int
    total: int
    items: list[T] | None
    updated_at: datetime | None
    error: str | None


_snapshots = CatalogSnapshots()


@router.get("/release-radar/state", response_model=CatalogState[RadarTrack])
def radar_state(refresh: bool = False, user: User = Depends(get_current_user),
                db: Session = Depends(get_db)):
    artists = _radar_artists(db, user)
    user_id = user.id
    return _snapshots.read(("radar", user_id), (date.today(), tuple(artists)), len(artists),
                           lambda progress: _assemble_radar(user_id, artists, refresh, progress), refresh=refresh)


@router.get("/new-releases/state", response_model=CatalogState[AlbumSummary])
def releases_state(refresh: bool = False):
    return _snapshots.read("new-releases", date.today(), dc.new_release_source_count(),
                           lambda progress: dc.new_releases(refresh=refresh, progressed=progress),
                           refresh=refresh)


@router.get("/charts-collections", response_model=list[Shelf])
def charts_collections() -> list[Shelf]:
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


@router.get("/mood/{tag}", response_model=list[Track])
def mood(tag: str) -> list[dict]:
    tags = _MOODS.get(tag, [tag])
    try:
        return deezer_discovery.mood_tracks(tags, 40)
    except (dc.DeezerClientError, LastfmError, DiscoveryError) as error:
        raise to_http(error) from error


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
    simply won't render the section.
    """
    if user is None:
        return []

    # Read seeds on the request thread before provider work starts. SQLAlchemy
    # sessions must not be passed to these concurrent jobs.
    artists = _user_top_artists(db, user, limit=3)

    if key is not None:
        artists = [artist for artist in artists if _because_key(artist[0]) == key]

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
_mixes_cache = SingleFlightTtlCache[str, list[Shelf]](
    ttl_seconds=_MIXES_TTL_SEC, max_entries=_MIXES_CACHE_MAX, max_inflight=6,
)


@router.get("/mixes", response_model=list[Shelf])
def mixes(
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
) -> list[Shelf]:
    cache_key = str(user.id) if user is not None else "anon"
    try:
        return _mixes_cache.get(cache_key, lambda: _build_mixes(user, db))
    except (dc.DeezerClientError, LastfmError, DiscoveryError) as error:
        raise to_http(error) from error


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


def _build_mixes(user: User | None, db: Session, key: str | None = None) -> list[Shelf]:
    seeds = _user_seed_tracks(db, user)[:3] if user is not None and key in (None, "weekly") else []
    artists = _user_top_artists(db, user)[:2] if user is not None and key in (None, "discover") else []
    # Server-local date, like the release radar. Read here on the request
    # thread, where the user object belongs, not inside a provider job.
    chill_seed = _chill_draw_seed(user, date.today())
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
    results = run_jobs(jobs)
    shelves: list[Shelf] = []

    # 1) Dein Mix der Woche — similar to the user's most-played seeds.
    if user is not None:
        pool = _dedupe(results.get("weekly", []))
        if pool:
            random.shuffle(pool)
            shelves.append(
                Shelf(
                    key="weekly",
                    title="Dein Mix der Woche",
                    subtitle="Frische Tracks, handverlesen für deinen Geschmack",
                    cover=_cover_of(pool),
                    tracks=pool[:30],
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
    return [_because_key(name) for name, _id in _user_top_artists(db, user, limit=3)] if user else []


@router.get("/sections/{group}/items", response_model=list[Shelf])
def section_items(group: ShelfGroup, key: str, user: User | None = Depends(get_current_user_optional),
                  db: Session = Depends(get_db)) -> list[Shelf]:
    def load() -> list[Shelf]:
        if group == "charts":
            chart = next((item for item in _CHART_COLLECTIONS if item["key"] == key), None)
            if chart is None:
                raise HTTPException(404, f"Unknown chart {key}")
            tracks = _chart_tracks(chart["id"])[:50]
            return [Shelf(key=key, title=chart["title"], subtitle=chart["subtitle"],
                          cover=_cover_of(tracks), tracks=tracks)] if tracks else []
        if group == "because":
            return because_you_listened(user, db, key)
        if key not in ("weekly", "chill", "discover", "top"):
            return []
        return _build_mixes(user, db, key)

    owner = user.id if user and group != "charts" else None
    try:
        return _section_cache.get((owner, group, key, date.today()), load)
    except (dc.DeezerClientError, LastfmError, DiscoveryError) as error:
        raise to_http(error) from error


@router.get("/personal-mixes", response_model=list[Shelf])
def personal_mixes(
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
) -> list[Shelf]:
    """Zero-latency SQL personal mixes built purely from local history (no external API calls).

    Produces up to three shelves:
    - ``on-repeat``: most-played tracks over the last 30 days
    - ``forgotten-favorites``: liked or heavily played >90d ago with 0 plays in the last 60d
    - ``unheard-cuts``: tracks by followed artists in the local library/cache never played yet
    """
    if user is None:
        return []

    now = datetime.utcnow()
    since_30d = now - timedelta(days=30)
    since_60d = now - timedelta(days=60)
    before_90d = now - timedelta(days=90)
    shelves: list[Shelf] = []

    # 1) On Repeat — top played tracks in the last 30 days.
    repeat_rows = db.execute(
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
        .where(Play.user_id == user.id, Play.played_at >= since_30d, Play.deezer_id != "")
        .group_by(Play.deezer_id)
        .order_by(func.count(Play.id).desc(), func.max(Play.played_at).desc())
        .limit(30)
    ).all()
    multi_play = [r for r in repeat_rows if int(r.plays) >= 2]
    chosen_repeat = multi_play if multi_play else repeat_rows
    if chosen_repeat:
        on_repeat_tracks = [
            Track(
                id=r.deezer_id,
                title=r.title or "",
                artist=r.artist or "",
                artist_id=r.artist_id or "",
                artists=load_artists(r.artists_json, r.artist or "", r.artist_id or ""),
                album=r.album or "",
                album_id=r.album_id or "",
                cover=r.cover_url or "",
                duration_sec=max(int(r.duration_sec or 0), 0),
            )
            for r in chosen_repeat
        ]
        shelves.append(
            Shelf(
                key="on-repeat",
                title="Auf Dauerschleife",
                subtitle="Deine meistgehörten Songs der letzten 30 Tage",
                cover=next((t.cover for t in on_repeat_tracks if t.cover), ""),
                tracks=on_repeat_tracks,
            )
        )

    # 2) Forgotten Favorites — liked or >=2 plays older than 90d, 0 plays in last 60d.
    recent_played_ids = set(
        db.scalars(
            select(Play.deezer_id)
            .where(Play.user_id == user.id, Play.played_at >= since_60d)
            .distinct()
        ).all()
    )
    forgotten_tracks: list[Track] = []
    seen_forgotten: set[str] = set()

    old_heavy_rows = db.execute(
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
        .where(Play.user_id == user.id, Play.played_at <= before_90d, Play.deezer_id != "")
        .group_by(Play.deezer_id)
        .having(func.count(Play.id) >= 2)
        .order_by(func.count(Play.id).desc())
        .limit(40)
    ).all()
    for r in old_heavy_rows:
        if r.deezer_id in recent_played_ids or r.deezer_id in seen_forgotten:
            continue
        seen_forgotten.add(r.deezer_id)
        forgotten_tracks.append(
            Track(
                id=r.deezer_id,
                title=r.title or "",
                artist=r.artist or "",
                artist_id=r.artist_id or "",
                artists=load_artists(r.artists_json, r.artist or "", r.artist_id or ""),
                album=r.album or "",
                album_id=r.album_id or "",
                cover=r.cover_url or "",
                duration_sec=max(int(r.duration_sec or 0), 0),
            )
        )
        if len(forgotten_tracks) >= 30:
            break

    if len(forgotten_tracks) < 30:
        old_likes = db.scalars(
            select(Like)
            .where(Like.user_id == user.id, Like.created_at <= before_90d)
            .order_by(Like.created_at.desc())
            .limit(40)
        ).all()
        for lk in old_likes:
            if lk.deezer_id in recent_played_ids or lk.deezer_id in seen_forgotten:
                continue
            seen_forgotten.add(lk.deezer_id)
            artists = load_artists(lk.artists_json, lk.artist)
            forgotten_tracks.append(
                Track(
                    id=lk.deezer_id,
                    title=lk.title,
                    artist=lk.artist,
                    artist_id=artists[0].id if artists else "",
                    artists=artists,
                    album=lk.album,
                    album_id=lk.album_id,
                    cover=lk.cover_url or "",
                    duration_sec=lk.duration_sec,
                    isrc=lk.isrc or "",
                    loudness_gain_db=lk.loudness_gain_db,
                )
            )
            if len(forgotten_tracks) >= 30:
                break

    if forgotten_tracks:
        shelves.append(
            Shelf(
                key="forgotten-favorites",
                title="Wiederentdeckt",
                subtitle="Frühere Favoriten, die du lange nicht gehört hast",
                cover=next((t.cover for t in forgotten_tracks if t.cover), ""),
                tracks=forgotten_tracks,
            )
        )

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

    return shelves
