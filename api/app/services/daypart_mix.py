"""Tagesmix: a mix for the listener's current weekday and time of day.

„Dein Montagmorgen“, „Dein Freitagabend“, „Deine Samstagnacht“: half of it is
what the listener actually plays at this daypart (their own plays of the last
56 days, bucketed in their local time zone), half fresh Deezer Track-mix
tracks seeded from those plays.

Dayparts in local time (the client computes the same boundaries to know when
to refetch, see ``mobile/src/data/daypart.ts``):

- Morgen      05:00–11:00
- Nachmittag  11:00–17:00
- Abend       17:00–22:00
- Nacht       22:00–05:00; 00:00–05:00 belongs to the *previous* day's night,
  so Saturday 00:30 is still „Freitagnacht“.

The day class (weekday/weekend) follows the daypart's own day, so Friday
night is a weekday night and Saturday night a weekend night.

``played_at`` is stored as naive UTC. Plays are loaded as rows and bucketed in
Python with ``zoneinfo``: SQLite has no time-zone support (``strftime`` would
bucket in UTC and break across DST changes).
"""
from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db.models import Play
from ..schemas.track import Track, load_artists
from .hidden_recommendations import HiddenSets, filter_tracks
from .track_identity import TrackDescriptor, descriptor_from_mapping, same_recording

Daypart = Literal["morning", "afternoon", "evening", "night"]
DayClass = Literal["weekday", "weekend"]

SEED_WINDOW = timedelta(days=56)
# Fewer distinct seed tracks than this at the current daypart → no mix
# (`available: false`), never a mix of random strangers.
MIN_SEED_TRACKS = 6
MAX_FAMILIAR = 12
MAX_FRESH = 18
MAX_TRACKS = 30
TRACK_MIX_SEEDS = 3
NOT_ENOUGH_HISTORY = "Zu wenig Hörverlauf für diese Tageszeit"

# (start hour, end hour) in local time; night wraps past midnight.
_BOUNDS: dict[Daypart, tuple[int, int]] = {
    "morning": (5, 11),
    "afternoon": (11, 17),
    "evening": (17, 22),
    "night": (22, 5),
}
_WEEKDAYS_DE = ("Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag")
# Morgen, Nachmittag, Abend are masculine („Dein“), Nacht is feminine („Deine“).
_DAYPART_DE: dict[Daypart, tuple[str, str]] = {
    "morning": ("Dein", "morgen"),
    "afternoon": ("Dein", "nachmittag"),
    "evening": ("Dein", "abend"),
    "night": ("Deine", "nacht"),
}


class InvalidTimeZone(ValueError):
    """The client sent no or an unknown IANA time zone."""


def parse_zone(tz: str | None) -> ZoneInfo:
    """The listener's zone, or `InvalidTimeZone` naming the bad value."""
    if tz is None or not tz.strip():
        raise InvalidTimeZone(
            "Query parameter 'tz' is required: the listener's IANA time zone, e.g. Europe/Berlin"
        )
    try:
        return ZoneInfo(tz.strip())
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise InvalidTimeZone(f"Unknown IANA time zone tz={tz!r}: {error}") from error


@dataclass(frozen=True)
class DaypartSlot:
    """One daypart of one local day, e.g. Friday evening."""

    daypart: Daypart
    # The daypart's own local day: Friday for Saturday 00:30 (Friday night).
    day: date
    # ISO weekday of `day`: 1 = Monday … 7 = Sunday.
    weekday: int
    day_class: DayClass
    # Aware local datetime when this daypart ends (exclusive).
    valid_until: datetime

    @property
    def bucket(self) -> tuple[Daypart, DayClass]:
        return self.daypart, self.day_class


def daypart_slot(moment: datetime, zone: ZoneInfo) -> DaypartSlot:
    """The daypart `moment` falls into, in `zone`. `moment` must be aware."""
    if moment.tzinfo is None:
        raise ValueError(f"daypart_slot needs an aware datetime, got naive {moment.isoformat()}")
    local = moment.astimezone(zone)
    hour = local.hour
    day = local.date()
    if 5 <= hour < 11:
        part: Daypart = "morning"
    elif 11 <= hour < 17:
        part = "afternoon"
    elif 17 <= hour < 22:
        part = "evening"
    else:
        part = "night"
        if hour < 5:
            day -= timedelta(days=1)
    end_hour = _BOUNDS[part][1]
    end_day = day + timedelta(days=1) if part == "night" else day
    weekday = day.isoweekday()
    return DaypartSlot(
        daypart=part,
        day=day,
        weekday=weekday,
        day_class="weekend" if weekday >= 6 else "weekday",
        valid_until=datetime.combine(end_day, time(end_hour), tzinfo=zone),
    )


def mix_title(slot: DaypartSlot) -> str:
    """„Dein Montagmorgen“, „Dein Sonntagnachmittag“, „Deine Samstagnacht“."""
    article, part = _DAYPART_DE[slot.daypart]
    return f"{article} {_WEEKDAYS_DE[slot.weekday - 1]}{part}"


def mix_subtitle(artists: Sequence[str]) -> str:
    """„Mit A, B und mehr“ from the top seed artists (at most two named)."""
    names: list[str] = []
    for name in artists:
        clean = name.strip()
        if clean and clean.casefold() not in {n.casefold() for n in names}:
            names.append(clean)
        if len(names) == 2:
            break
    if not names:
        raise ValueError("A daypart mix subtitle needs at least one seed artist name")
    return f"Mit {', '.join(names)} und mehr"


@dataclass(frozen=True)
class DaypartSeeds:
    """The listener's plays at the current daypart, most-played first."""

    # Ranked by play count, then the latest play, then the Deezer id.
    tracks: list[Track]
    # Every track id played in the seed window, at any time of day.
    window_ids: frozenset[str]


@dataclass
class _SeedStats:
    row: object
    plays: int
    latest: datetime


@dataclass(frozen=True)
class HistoryRevision:
    """Fingerprint of a listener's play history up to its newest row.

    A cached Tagesmix stores the revision its seeds were loaded at and is
    served only while :func:`history_unchanged` holds, so a history delete
    (single entry, range, everything) takes effect on the next request. Plays
    recorded *after* the composition do not invalidate it: the mix stays
    stable for the daypart while the listener keeps listening.

    SQLite reuses the highest rowid after a delete, so a deleted newest play
    and a new play can share ``max_play_id``; ``newest`` (track and time of
    that row) tells them apart. ``max_play_id == 0`` means no plays at all.
    """

    max_play_id: int
    plays_up_to_max: int
    newest: tuple[str, datetime] | None


def _plays_up_to(db: Session, user_id: int, max_play_id: int) -> int:
    return int(
        db.execute(
            select(func.count(Play.id)).where(Play.user_id == user_id, Play.id <= max_play_id)
        ).scalar_one()
    )


def _play_fingerprint(db: Session, user_id: int, play_id: int) -> tuple[str, datetime] | None:
    row = db.execute(
        select(Play.deezer_id, Play.played_at).where(Play.user_id == user_id, Play.id == play_id)
    ).first()
    if row is None:
        return None
    return (str(row.deezer_id), row.played_at)


def history_revision(db: Session, user_id: int) -> HistoryRevision:
    """The current revision; read it *before* :func:`load_seeds`."""
    max_play_id = db.execute(
        select(func.max(Play.id)).where(Play.user_id == user_id)
    ).scalar_one()
    if max_play_id is None:
        return HistoryRevision(max_play_id=0, plays_up_to_max=0, newest=None)
    max_play_id = int(max_play_id)
    newest = _play_fingerprint(db, user_id, max_play_id)
    if newest is None:
        # Deleted between the two reads: take the revision again.
        return history_revision(db, user_id)
    return HistoryRevision(
        max_play_id=max_play_id,
        plays_up_to_max=_plays_up_to(db, user_id, max_play_id),
        newest=newest,
    )


def history_unchanged(db: Session, user_id: int, revision: HistoryRevision) -> bool:
    """True while no play up to ``revision.max_play_id`` was deleted or replaced."""
    if revision.max_play_id == 0:
        return _plays_up_to(db, user_id, 0) == 0
    return (
        _play_fingerprint(db, user_id, revision.max_play_id) == revision.newest
        and _plays_up_to(db, user_id, revision.max_play_id) == revision.plays_up_to_max
    )


def load_seeds(
    db: Session,
    user_id: int,
    now_utc: datetime,
    slot: DaypartSlot,
    zone: ZoneInfo,
    *,
    revision: HistoryRevision,
) -> DaypartSeeds:
    """Plays of the last 56 days, bucketed by local daypart and day class.

    Only plays up to ``revision.max_play_id`` count, so the seeds never
    include a play the revision (and thus the cache check) does not cover.
    """
    if now_utc.tzinfo is None:
        raise ValueError("load_seeds needs an aware UTC `now_utc`")
    since = (now_utc - SEED_WINDOW).astimezone(timezone.utc).replace(tzinfo=None)
    rows = db.execute(
        select(
            Play.deezer_id,
            Play.title,
            Play.artist,
            Play.artist_id,
            Play.artists_json,
            Play.album,
            Play.album_id,
            Play.cover_url,
            Play.duration_sec,
            Play.played_at,
        ).where(
            Play.user_id == user_id,
            Play.id <= revision.max_play_id,
            Play.deezer_id != "",
            Play.played_at >= since,
        )
    ).all()
    window_ids: set[str] = set()
    stats: dict[str, _SeedStats] = {}
    for row in rows:
        if row.played_at is None:
            raise ValueError(f"Play of track {row.deezer_id} for user {user_id} has no played_at")
        track_id = str(row.deezer_id)
        window_ids.add(track_id)
        played = row.played_at.replace(tzinfo=timezone.utc)
        if daypart_slot(played, zone).bucket != slot.bucket:
            continue
        current = stats.get(track_id)
        if current is None:
            stats[track_id] = _SeedStats(row=row, plays=1, latest=played)
            continue
        current.plays += 1
        if played > current.latest:
            current.latest = played
            current.row = row
    ranked = sorted(stats.items(), key=lambda item: (-item[1].plays, -item[1].latest.timestamp(), item[0]))
    return DaypartSeeds(
        tracks=[_track_from_play(entry.row) for _id, entry in ranked],
        window_ids=frozenset(window_ids),
    )


def _track_from_play(row) -> Track:
    return Track(
        id=str(row.deezer_id),
        title=row.title or "",
        artist=row.artist or "",
        artist_id=row.artist_id or "",
        artists=load_artists(row.artists_json, row.artist or "", row.artist_id or ""),
        album=row.album or "",
        album_id=row.album_id or "",
        cover=row.cover_url or "",
        duration_sec=max(int(row.duration_sec or 0), 0),
    )


def _descriptor(track: Track) -> TrackDescriptor:
    return descriptor_from_mapping(track.model_dump())


def _distinct(tracks: Sequence[Track], taken: list[TrackDescriptor], limit: int) -> list[Track]:
    """Up to `limit` tracks, none the same recording as one already taken."""
    out: list[Track] = []
    for track in tracks:
        if len(out) >= limit:
            break
        desc = _descriptor(track)
        if any(same_recording(existing, desc) for existing in taken):
            continue
        taken.append(desc)
        out.append(track)
    return out


def interleave(familiar: Sequence[Track], fresh: Sequence[Track], limit: int = MAX_TRACKS) -> list[Track]:
    """1 familiar : 2 fresh; whichever runs out first leaves the rest to the other."""
    out: list[Track] = []
    f, n = 0, 0
    while len(out) < limit and (f < len(familiar) or n < len(fresh)):
        if f < len(familiar):
            out.append(familiar[f])
            f += 1
        for _ in range(2):
            if len(out) < limit and n < len(fresh):
                out.append(fresh[n])
                n += 1
    return out


@dataclass(frozen=True)
class DaypartMixResult:
    slot: DaypartSlot
    title: str
    subtitle: str
    tracks: list[Track]
    available: bool
    reason: str | None


def usable_seeds(seeds: DaypartSeeds, hidden: HiddenSets) -> list[Track]:
    """The daypart's seed tracks without hidden ones and repeated recordings."""
    return _distinct(filter_tracks(list(seeds.tracks), hidden), [], len(seeds.tracks))


def unavailable(slot: DaypartSlot) -> DaypartMixResult:
    return DaypartMixResult(
        slot=slot, title=mix_title(slot), subtitle="", tracks=[], available=False,
        reason=NOT_ENOUGH_HISTORY,
    )


def compose(
    slot: DaypartSlot,
    seeds: DaypartSeeds,
    usable: list[Track],
    hidden: HiddenSets,
    track_mix_pool: Callable[..., list[dict]],
) -> DaypartMixResult:
    """Familiar seeds + fresh Track-mix tracks. Provider errors propagate."""
    if len(usable) < MIN_SEED_TRACKS:
        raise ValueError(
            f"compose needs at least {MIN_SEED_TRACKS} usable seeds, got {len(usable)}"
        )
    taken: list[TrackDescriptor] = []
    familiar = _distinct(usable, taken, MAX_FAMILIAR)
    pool = track_mix_pool(
        [t.id for t in usable[:TRACK_MIX_SEEDS]],
        exclude=set(seeds.window_ids),
    )
    if not isinstance(pool, list):
        raise ValueError(f"track_mix_pool returned {type(pool).__name__}, expected a list")
    fresh_candidates = filter_tracks([Track.model_validate(t) for t in pool], hidden)
    fresh = _distinct(fresh_candidates, taken, MAX_FRESH)
    tracks = interleave(familiar, fresh)
    return DaypartMixResult(
        slot=slot,
        title=mix_title(slot),
        subtitle=mix_subtitle([t.artist for t in usable]),
        tracks=tracks,
        available=True,
        reason=None,
    )
