"""One bounded batch, one retained result per source. Never use a request Session on a worker."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, select, union
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from ..db.models import (
    FollowedArtist, Play, RadarArtistLabel, RadarExcludedAlbum, RadarFollowOverride, RadarSource, User,
)
from ..db.session import begin_sqlite_write

BATCH = 60
FOLLOW_SLOTS = 45
MIN_PLAYS = 2
PLAY_WINDOW = timedelta(days=90)
RELEASE_WINDOW = timedelta(days=90)
RETRY = timedelta(minutes=5)


@dataclass(frozen=True)
class RadarArtist:
    artist_id: str
    name: str
    play_count: int
    followed: bool
    follow_order: int = field(default=0, compare=False)
    labels: frozenset[str] = frozenset()
    excluded_albums: frozenset[str] = frozenset()


@dataclass(frozen=True)
class Previous:
    checked_at: datetime | None
    retry_after: datetime | None
    tracks: list[dict]


def choose(artists: list[RadarArtist], previous: dict[str, Previous],
           now: datetime) -> tuple[list[RadarArtist], list[RadarArtist]]:
    """Least recently successful first within each group. Borrow unused slots."""
    waiting = [a for a in artists if (p := previous.get(a.artist_id))
               and p.retry_after is not None and p.retry_after > now]
    skipped = {a.artist_id for a in waiting}
    ready = [a for a in artists if a.artist_id not in skipped]
    if len(ready) <= BATCH:
        return ready, waiting

    def last(a: RadarArtist) -> datetime:
        p = previous.get(a.artist_id)
        return p.checked_at if p and p.checked_at else datetime.min

    followed = sorted((a for a in ready if a.followed), key=lambda a: (last(a), a.follow_order))
    others = sorted((a for a in ready if not a.followed), key=last)
    n = min(len(followed), max(FOLLOW_SLOTS, BATCH - len(others)))
    return followed[:n] + others[:BATCH - n], waiting


def followed_sources(uid: int):
    """One view of corrected follows for scheduling, pruning and late writes."""
    override = RadarFollowOverride
    return (
        select(
            func.coalesce(override.target_id, FollowedArtist.artist_id).label("artist_id"),
            func.coalesce(override.target_name, FollowedArtist.name).label("name"),
        )
        .select_from(FollowedArtist).outerjoin(override)
        .where(
            FollowedArtist.user_id == uid,
            override.artist_id.is_(None) | override.target_id.is_not(None),
        )
    )


def excluded_albums(db: Session, uid: int) -> dict[str, frozenset[str]]:
    grouped: dict[str, set[str]] = {}
    rows = select(RadarExcludedAlbum.artist_id, RadarExcludedAlbum.album_id).where(
        RadarExcludedAlbum.user_id == uid,
    )
    for aid, album in db.execute(rows):
        grouped.setdefault(aid, set()).add(album)
    return {aid: frozenset(albums) for aid, albums in grouped.items()}


def artist_labels(db: Session, uid: int) -> dict[str, frozenset[str]]:
    grouped: dict[str, set[str]] = {}
    for aid, label in db.execute(select(RadarArtistLabel.artist_id, RadarArtistLabel.label)
                                 .where(RadarArtistLabel.user_id == uid)):
        grouped.setdefault(aid, set()).add(label)
    return {aid: frozenset(labels) for aid, labels in grouped.items()}


class SourcesChanged(RuntimeError):
    """The watch list or its catalog selection changed during a remote lookup."""


def eligible_artists(uid: int, now: datetime):
    return union(
        select(followed_sources(uid).subquery().c.artist_id),
        select(Play.artist_id)
        .where(Play.user_id == uid, Play.artist_id != "", Play.played_at >= now - PLAY_WINDOW)
        .group_by(Play.artist_id).having(func.count() >= MIN_PLAYS),
    )


def prune_sources(db: Session, uid: int) -> None:
    """Forget obsolete sources in the same transaction as the play or follow deletion."""
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    db.execute(delete(RadarSource).where(
        RadarSource.user_id == uid, RadarSource.artist_id.not_in(eligible_artists(uid, now)),
    ))


@dataclass(frozen=True)
class RadarStore:
    engine: Engine
    user_id: int
    created_at: datetime

    def load(self) -> dict[str, Previous]:
        with Session(self.engine) as db:
            rows = db.scalars(select(RadarSource).join(User).where(
                RadarSource.user_id == self.user_id, User.created_at == self.created_at,
            ))
            result = {}
            for row in rows:
                tracks = json.loads(row.tracks_json)
                if not isinstance(tracks, list) or not all(isinstance(t, dict) for t in tracks):
                    raise ValueError(f"Invalid radar tracks for artist {row.artist_id}")
                result[row.artist_id] = Previous(row.checked_at, row.retry_after, tracks)
            return result

    def save(self, pool: list[RadarArtist], updates: dict[str, list[dict]],
             failed: set[str], now: datetime) -> None:
        with Session(self.engine) as db:
            begin_sqlite_write(db)
            owner = select(User.id).where(User.id == self.user_id, User.created_at == self.created_at)
            if db.scalar(owner.with_for_update()) is None:
                raise RuntimeError("Release radar owner changed during refresh")
            # A correction replaces the cached source under this same lock.
            # An earlier lookup must not put another performer's tracks back.
            scope = artist_labels(db, self.user_id)
            if any(a.labels != scope.get(a.artist_id, frozenset()) for a in pool):
                raise SourcesChanged("Release radar artist labels changed during refresh")
            excluded = excluded_albums(db, self.user_id)
            if any(a.excluded_albums != excluded.get(a.artist_id, frozenset()) for a in pool):
                raise SourcesChanged("Release radar album exclusions changed during refresh")
            active = {a.artist_id for a in pool}
            # A history deletion or unfollow may have finished while the
            # catalog was responding. Do not write a deleted source back.
            if active and not active.issubset(set(db.scalars(eligible_artists(self.user_id, now)))):
                raise SourcesChanged("Release radar sources changed during refresh")
            db.execute(delete(RadarSource).where(
                RadarSource.user_id == self.user_id,
                RadarSource.artist_id.not_in(active),
                RadarSource.checked_at.is_(None) | (RadarSource.checked_at <= now),
            ))
            rows = {r.artist_id: r for r in db.scalars(select(RadarSource).where(
                RadarSource.user_id == self.user_id, RadarSource.artist_id.in_(set(updates) | failed),
            ))}
            for aid in set(updates) | failed:
                row = rows.get(aid)
                if row is None:
                    row = RadarSource(user_id=self.user_id, artist_id=aid)
                    db.add(row)
                if row.checked_at is not None and row.checked_at > now:
                    continue  # Another worker has already committed a newer answer.
                if aid in failed:
                    row.retry_after = now + RETRY
                else:
                    row.tracks_json = json.dumps(updates[aid], ensure_ascii=False, allow_nan=False)
                    row.checked_at = now
                    row.retry_after = None
            db.commit()
