"""Personal listening statistics for the current user."""
import base64
import binascii
from datetime import date, datetime, timedelta, timezone
import re
from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    Header,
    HTTPException,
    Path,
    Query,
    Response,
    status,
)
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BeforeValidator, WithJsonSchema
from sqlalchemy import and_, case, delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from ..auth import get_current_user
from ..db.models import Play, User, WeeklySelection
from ..db.session import SQLITE_CASEFOLD_FUNCTION, begin_read_snapshot, get_db
from ..identifiers import is_row_id
from ..schemas.stats import (
    DEEZER_ID_PATTERN,
    MAX_SAFE_WIRE_INTEGER,
    PERSONAL_ARTIST_TOP_TRACKS,
    HistoryEntry,
    HistoryPage,
    HistoryRangeDeletion,
    InsightsRange,
    PersonalArtistStats,
    PersonalArtistTrackStat,
    PersonalTrackStats,
    RecentPlay,
    StatEntry,
    TimestampedPlay,
    UserStats,
    UserStatsInsights,
)
from ..schemas.track import Track, dump_artists, load_artists
from ..schemas.wrapped import (
    WrappedCardFormat,
    WrappedCardTemplate,
    WrappedCardTheme,
    WrappedReport,
)
from ..schemas.wrapped_exhibition import WrappedExhibition, WrappedYears
from ..services.deezer_client import is_placeholder_cover
from ..services.radar_rotation import prune_sources
from ..services.wrapped_exhibition import (
    PaletteUnavailable,
    get_wrapped_exhibition_json,
    wrapped_years,
)
from ..services import cover_repair
from ..services.private_session import (
    PRIVATE_SESSION_INTERVAL_RETENTION,
    was_private_at,
)
from ..services.wrapped import (
    INSIGHTS_RANGE_DAYS as _INSIGHTS_RANGE_DAYS,
    as_utc as _as_utc,
    build_wrapped_report,
    compute_streaks as _compute_streaks,
    load_wrapped_artwork,
    render_wrapped_card_svg,
)
from ..http_failure import UPSTREAM_FAILURE_STATUS
from . import home as home_router

router = APIRouter(prefix="/api/me", tags=["stats"])

_CANONICAL_UUID_PATTERN = (
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
_CANONICAL_UUID = re.compile(_CANONICAL_UUID_PATTERN)


def _parse_canonical_uuid(value: object) -> UUID:
    """Accept only the standard hyphenated UUID wire representation."""
    if isinstance(value, UUID):
        return value
    if not isinstance(value, str) or _CANONICAL_UUID.fullmatch(value) is None:
        raise ValueError("must be a canonical hyphenated UUID")
    return UUID(value)


PlayIdempotencyKey = Annotated[
    UUID,
    BeforeValidator(_parse_canonical_uuid),
    WithJsonSchema(
        {
            "type": "string",
            "format": "uuid",
            "pattern": _CANONICAL_UUID_PATTERN,
        }
    ),
]


# A late play (Android offline journal, kept up to 7 days on the device clock)
# is accepted within the private-session interval retention; a small future
# skew tolerates device clocks that run ahead.
PLAY_MAX_AGE = PRIVATE_SESSION_INTERVAL_RETENTION
PLAY_MAX_FUTURE_SKEW = timedelta(minutes=10)


def _recent_play_from_row(p: Play) -> RecentPlay:
    """Project one stored play row onto the strict history wire shape."""
    return RecentPlay(
        id=p.deezer_id,
        title=p.title,
        artist=p.artist,
        artist_id=p.artist_id,
        artists=[
            a.model_dump()
            for a in load_artists(p.artists_json, p.artist, p.artist_id)
        ][:100],
        album=p.album,
        album_id=p.album_id,
        cover=p.cover_url or "",
        # Stored rows predate the strict response contract. Preserve the
        # history item without letting a legacy negative or JavaScript-
        # unsafe duration turn a complete history response into a
        # response-validation 500.
        duration_sec=min(
            max(p.duration_sec or 0, 0),
            MAX_SAFE_WIRE_INTEGER,
        ),
    )


def _top_tracks(db: Session, where: ColumnElement[bool]) -> list[StatEntry]:
    count = func.count().label("count")
    rows = db.execute(
        select(
            Play.deezer_id,
            func.max(Play.title).label("title"),
            func.max(Play.artist).label("artist"),
            func.max(Play.cover_url).label("cover_url"),
            count,
        )
        .where(where)
        .group_by(Play.deezer_id)
        .order_by(count.desc())
        .limit(10)
    ).all()
    return [
        StatEntry(
            key=r.deezer_id,
            label=r.title or "",
            sublabel=r.artist or "",
            cover=r.cover_url or "",
            count=r.count,
        )
        for r in rows
    ]


def _top_artists(db: Session, where: ColumnElement[bool]) -> list[StatEntry]:
    count = func.count().label("count")
    rows = db.execute(
        select(
            Play.artist,
            Play.artist_id,
            count,
        )
        .where(where)
        .group_by(Play.artist, Play.artist_id)
        .order_by(count.desc())
        .limit(10)
    ).all()
    return [
        StatEntry(
            key=r.artist_id or "",
            label=r.artist or "",
            count=r.count,
        )
        for r in rows
    ]


@router.post("/plays", status_code=status.HTTP_204_NO_CONTENT)
def record_play(
    track: Track,
    background_tasks: BackgroundTasks,
    idempotency_key: Annotated[
        # Deliberately keep the wire annotation non-null while using ``None`` as
        # FastAPI's default for an omitted header. A present HTTP header is
        # always a string; this prevents OpenAPI and generated clients from
        # advertising an impossible nullable wire value.
        PlayIdempotencyKey,
        Header(
            alias="Idempotency-Key",
            description=(
                "Optional canonical UUID that makes this play event idempotent "
                "for the authenticated user."
            ),
        ),
    ] = None,
    played_at: Annotated[
        AwareDatetime,
        Query(
            description=(
                "When the play happened (timezone-aware ISO 8601). Clients that "
                "deliver plays late (offline journal) must send it: the private "
                "session and the stored play time follow this instant. Omitted "
                "means now. At most "
                f"{PLAY_MAX_AGE.days} days old and {int(PLAY_MAX_FUTURE_SKEW.total_seconds() // 60)} "
                "minutes ahead of the server clock."
            ),
        ),
    ] = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    now = datetime.now(timezone.utc)
    if played_at is None:
        when = now
    else:
        when = played_at.astimezone(timezone.utc)
        if when > now + PLAY_MAX_FUTURE_SKEW:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    f"played_at {when.isoformat()} is more than "
                    f"{PLAY_MAX_FUTURE_SKEW} ahead of the server clock ({now.isoformat()})"
                ),
            )
        if when < now - PLAY_MAX_AGE:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"played_at {when.isoformat()} is older than {PLAY_MAX_AGE.days} days",
            )
        # Within the tolerated clock skew a play is never stored in the future.
        when = min(when, now)
    if was_private_at(db, user, when):
        # Private listening session (services/private_session.py): the user
        # asked for plays during the session to stay out of their history, so
        # this one is accepted and deliberately not stored, even when it
        # arrives after the session ended.
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    cover = None if is_placeholder_cover(track.cover) else track.cover or None
    db.add(
        Play(
            user_id=user.id,
            event_id=idempotency_key,
            deezer_id=track.id,
            title=track.title,
            artist=track.artist,
            artist_id=str(track.artist_id or ""),
            artists_json=dump_artists(track),
            album=track.album,
            album_id=str(track.album_id or ""),
            cover_url=cover,
            duration_sec=track.duration_sec,
            played_at=when,
        )
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        if idempotency_key is None:
            raise
        existing_id = db.scalar(
            select(Play.id)
            .where(
                Play.user_id == user.id,
                Play.event_id == idempotency_key,
            )
            .limit(1)
        )
        if existing_id is None:
            raise
    else:
        # The Android play journal carries no cover address. Looking it up
        # after the response keeps a Deezer outage from losing the play.
        album_id = cover_repair.album_needing_cover(cover, track.album_id)
        if album_id is not None:
            background_tasks.add_task(cover_repair.repair_covers, db.get_bind().engine, (album_id,))
        elif not cover and not track.album_id:
            key = cover_repair.TrackCoverKey(track.id, track.title, track.artist, track.album, "")
            if key.eligible():
                background_tasks.add_task(cover_repair.repair_track_covers, db.get_bind().engine, (key,))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/stats", response_model=UserStats)
def get_stats(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserStats:
    begin_read_snapshot(db)
    total_plays = db.scalar(
        select(func.count()).select_from(Play).where(Play.user_id == user.id)
    ) or 0

    all_time = Play.user_id == user.id
    top_tracks = _top_tracks(db, all_time)
    top_artists = _top_artists(db, all_time)

    # Last-30-days view (purely additive).
    month_cutoff = datetime.now(timezone.utc) - timedelta(days=30)
    month_where = (Play.user_id == user.id) & (Play.played_at >= month_cutoff)
    total_plays_month = db.scalar(
        select(func.count()).select_from(Play).where(month_where)
    ) or 0
    top_tracks_month = _top_tracks(db, month_where)
    top_artists_month = _top_artists(db, month_where)

    recent_rows = db.scalars(
        select(Play)
        .where(Play.user_id == user.id)
        .order_by(Play.played_at.desc())
        .limit(20)
    ).all()
    recent = [_recent_play_from_row(p) for p in recent_rows]

    return UserStats(
        total_plays=total_plays,
        top_tracks=top_tracks,
        top_artists=top_artists,
        recent=recent,
        total_plays_month=total_plays_month,
        top_tracks_month=top_tracks_month,
        top_artists_month=top_artists_month,
    )


_HISTORY_CURSOR_SEPARATOR = "|"


def _encode_history_cursor(played_at: datetime, play_id: int) -> str:
    raw = f"{_as_utc(played_at).isoformat()}{_HISTORY_CURSOR_SEPARATOR}{play_id}"
    return base64.urlsafe_b64encode(raw.encode("utf-8")).decode("ascii")


def _invalid_cursor(reason: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail=f"Ungültiger Verlaufs-Cursor: {reason}",
    )


def _decode_history_cursor(cursor: str) -> tuple[datetime, int]:
    """Decode an opaque cursor into ``(naive UTC played_at, play id)``.

    A malformed cursor is a client bug; it must fail with 422 instead of
    silently restarting at the first page or returning an empty page.
    """
    try:
        raw = base64.b64decode(cursor.encode("ascii"), altchars=b"-_", validate=True).decode("utf-8")
    except (UnicodeError, binascii.Error, ValueError) as exc:
        raise _invalid_cursor("kein gültiges Base64") from exc
    played_at_raw, sep, play_id_raw = raw.rpartition(_HISTORY_CURSOR_SEPARATOR)
    if not sep or not played_at_raw or not is_row_id(play_id_raw):
        raise _invalid_cursor("erwartet Zeitstempel und Play-ID")
    try:
        played_at = datetime.fromisoformat(played_at_raw)
    except ValueError as exc:
        raise _invalid_cursor("Zeitstempel unlesbar") from exc
    if played_at.tzinfo is None:
        raise _invalid_cursor("Zeitstempel ohne Zeitzone")
    try:
        utc = played_at.astimezone(timezone.utc).replace(tzinfo=None)
    except OverflowError as exc:
        raise _invalid_cursor("Zeitstempel außerhalb des gültigen Bereichs") from exc
    return utc, int(play_id_raw)


def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _casefold_sql(db: Session):
    """Unicode case-folding SQL function for the session's database dialect.

    SQLite's own lower() only folds ASCII (so "Ärzte" would never match
    "ärzte"); its connections carry the Unicode ``lr_casefold`` registered in
    ``db/session.py``. PostgreSQL's lower() is Unicode-aware. Any other dialect
    is unsupported rather than silently searched ASCII-only.
    """
    dialect = db.get_bind().dialect.name
    if dialect == "sqlite":
        return getattr(func, SQLITE_CASEFOLD_FUNCTION)
    if dialect == "postgresql":
        return func.lower
    raise RuntimeError(
        f"History search has no Unicode case folding for database dialect {dialect!r}"
    )


def _history_entry_from_row(p: Play) -> HistoryEntry:
    return HistoryEntry(
        **_recent_play_from_row(p).model_dump(),
        play_id=p.id,
        played_at=_as_utc(p.played_at),
    )


def _require_aware_utc(value: datetime, name: str) -> datetime:
    if value.tzinfo is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"{name} braucht eine Zeitzonenangabe (z. B. 'Z').",
        )
    return value.astimezone(timezone.utc).replace(tzinfo=None)


@router.get("/history", response_model=HistoryPage)
def get_history(
    limit: int = Query(default=50, ge=1, le=100),
    cursor: str | None = Query(default=None, min_length=1, max_length=200),
    q: str | None = Query(default=None, min_length=1, max_length=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> HistoryPage:
    """Full listening history, newest first, keyset-paginated over (played_at, id)."""
    where: ColumnElement[bool] = Play.user_id == user.id
    if cursor is not None:
        cursor_at, cursor_id = _decode_history_cursor(cursor)
        where = where & or_(
            Play.played_at < cursor_at,
            and_(Play.played_at == cursor_at, Play.id < cursor_id),
        )
    if q is not None:
        needle = q.strip()
        if needle:
            fold = _casefold_sql(db)
            pattern = fold(f"%{_escape_like(needle)}%")
            where = where & or_(
                fold(Play.title).like(pattern, escape="\\"),
                fold(Play.artist).like(pattern, escape="\\"),
                fold(Play.album).like(pattern, escape="\\"),
            )

    rows = db.scalars(
        select(Play)
        .where(where)
        .order_by(Play.played_at.desc(), Play.id.desc())
        .limit(limit + 1)
    ).all()
    page = rows[:limit]
    next_cursor = (
        _encode_history_cursor(page[-1].played_at, page[-1].id)
        if len(rows) > limit
        else None
    )
    return HistoryPage(
        items=[_history_entry_from_row(p) for p in page],
        next_cursor=next_cursor,
    )


@router.delete(
    "/history/{play_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        404: {
            "description": "No play with this id exists in the user's history.",
            "content": {
                "application/json": {
                    "schema": {
                        "type": "object",
                        "properties": {"detail": {"type": "string"}},
                        "required": ["detail"],
                    }
                }
            },
        },
    },
)
def delete_history_entry(
    play_id: int = Path(ge=1, le=MAX_SAFE_WIRE_INTEGER),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Remove exactly one of the user's own plays from their history."""
    result = db.execute(
        delete(Play).where(Play.id == play_id, Play.user_id == user.id)
    )
    if result.rowcount != 1:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Dieser Eintrag ist nicht in deinem Hörverlauf.",
        )
    db.execute(delete(WeeklySelection).where(WeeklySelection.user_id == user.id))
    prune_sources(db, user.id)
    db.commit()
    # „Mix der Woche“/„Entdecke Neues“ are seeded from the plays: recompose.
    home_router.discard_personal_mixes(user.id)
    home_router.discard_release_radar(user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/history", response_model=HistoryRangeDeletion)
def delete_history_range(
    since: datetime = Query(...),
    until: datetime = Query(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> HistoryRangeDeletion:
    """Delete every own play with ``since <= played_at < until``."""
    since_utc = _require_aware_utc(since, "since")
    until_utc = _require_aware_utc(until, "until")
    if until_utc <= since_utc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="until muss nach since liegen.",
        )
    result = db.execute(
        delete(Play).where(
            Play.user_id == user.id,
            Play.played_at >= since_utc,
            Play.played_at < until_utc,
        )
    )
    deleted = int(result.rowcount)
    if deleted > 0:
        db.execute(delete(WeeklySelection).where(WeeklySelection.user_id == user.id))
        prune_sources(db, user.id)
    db.commit()
    if deleted > 0:
        # „Mix der Woche“/„Entdecke Neues“ are seeded from the plays: recompose.
        home_router.discard_personal_mixes(user.id)
        home_router.discard_release_radar(user.id)
    return HistoryRangeDeletion(deleted=deleted)


@router.get("/stats/insights", response_model=UserStatsInsights)
def get_stats_insights(
    range: InsightsRange = Query(default="30d"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserStatsInsights:
    """Rich personal listening insights (hours, top albums, streaks, heatmaps, discovery)."""
    begin_read_snapshot(db)
    now = datetime.now(timezone.utc)
    days = _INSIGHTS_RANGE_DAYS[range]
    cutoff = (now - timedelta(days=days)).replace(tzinfo=None) if days is not None else None

    where: ColumnElement[bool] = Play.user_id == user.id
    if cutoff is not None:
        where = where & (Play.played_at >= cutoff)

    dur_expr = case((Play.duration_sec > 0, Play.duration_sec), else_=0)
    summary = db.execute(
        select(
            func.count(Play.id).label("play_count"),
            func.coalesce(func.sum(dur_expr), 0).label("listening_sec"),
            func.count(func.distinct(Play.deezer_id)).label("unique_tracks"),
            func.count(func.distinct(Play.artist)).label("unique_artists"),
        ).where(where)
    ).one()

    play_count = int(summary.play_count or 0)
    listening_sec = min(int(summary.listening_sec or 0), MAX_SAFE_WIRE_INTEGER)
    unique_tracks = int(summary.unique_tracks or 0)
    unique_artists = int(summary.unique_artists or 0)

    count_col = func.count().label("count")
    top_tracks_rows = db.execute(
        select(
            Play.deezer_id,
            func.max(Play.title).label("title"),
            func.max(Play.artist).label("artist"),
            func.max(Play.cover_url).label("cover_url"),
            count_col,
        )
        .where(where)
        .group_by(Play.deezer_id)
        .order_by(count_col.desc())
        .limit(15)
    ).all()
    top_tracks = [
        StatEntry(
            key=r.deezer_id,
            label=r.title or "",
            sublabel=r.artist or "",
            cover=r.cover_url or "",
            count=r.count,
        )
        for r in top_tracks_rows
    ]

    top_artists_rows = db.execute(
        select(
            Play.artist,
            Play.artist_id,
            func.max(Play.cover_url).label("cover_url"),
            count_col,
        )
        .where(where, Play.artist != "")
        .group_by(Play.artist, Play.artist_id)
        .order_by(count_col.desc())
        .limit(15)
    ).all()
    top_artists = [
        StatEntry(
            key=r.artist_id or "",
            label=r.artist or "",
            cover=r.cover_url or "",
            count=r.count,
        )
        for r in top_artists_rows
    ]

    top_albums_rows = db.execute(
        select(
            Play.album_id,
            Play.album,
            func.max(Play.artist).label("artist"),
            func.max(Play.cover_url).label("cover_url"),
            count_col,
        )
        .where(where, Play.album != "")
        .group_by(Play.album_id, Play.album)
        .order_by(count_col.desc())
        .limit(10)
    ).all()
    top_albums = [
        StatEntry(
            key=r.album_id or "",
            label=r.album or "",
            sublabel=r.artist or "",
            cover=r.cover_url or "",
            count=r.count,
        )
        for r in top_albums_rows
    ]

    timestamps = db.scalars(select(Play.played_at).where(where)).all()
    hourly = [0] * 24
    weekday = [0] * 7
    play_dates: set[date] = set()
    for ts in timestamps:
        if ts is None:
            continue
        utc_ts = _as_utc(ts)
        hourly[utc_ts.hour] += 1
        weekday[utc_ts.weekday()] += 1
        play_dates.add(utc_ts.date())

    current_streak, longest_streak = _compute_streaks(play_dates, now.date())

    if cutoff is None:
        new_artists_count = unique_artists
    else:
        first_plays = db.execute(
            select(Play.artist, func.min(Play.played_at).label("first_at"))
            .where(Play.user_id == user.id, Play.artist != "")
            .group_by(Play.artist)
        ).all()
        cutoff_utc = _as_utc(cutoff)
        new_artists_count = sum(
            1 for r in first_plays if r.first_at is not None and _as_utc(r.first_at) >= cutoff_utc
        )

    recent_rows = db.scalars(
        select(Play).where(where).order_by(Play.played_at.desc()).limit(50)
    ).all()
    recent_plays = [
        TimestampedPlay(
            **_recent_play_from_row(p).model_dump(),
            played_at=_as_utc(p.played_at),
        )
        for p in recent_rows
    ]

    return UserStatsInsights(
        range=range,
        listening_sec=listening_sec,
        play_count=play_count,
        unique_tracks=unique_tracks,
        unique_artists=unique_artists,
        top_tracks=top_tracks,
        top_artists=top_artists,
        top_albums=top_albums,
        current_streak_days=current_streak,
        longest_streak_days=longest_streak,
        hourly_distribution=hourly,
        weekday_distribution=weekday,
        new_artists_count=new_artists_count,
        recent_plays=recent_plays,
    )


def _optional_utc(value: datetime | None) -> datetime | None:
    return None if value is None else _as_utc(value)


@router.get("/stats/artists/{artist_id}", response_model=PersonalArtistStats)
def get_personal_artist_stats(
    artist_id: str = Path(
        pattern=DEEZER_ID_PATTERN,
        max_length=19,
        description="Deezer artist id; matched against the primary artist of each play.",
    ),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PersonalArtistStats:
    """The caller's own plays of one artist: totals and most played tracks.

    Plays are matched by their primary ``artist_id`` (the convention of the
    Insights top artists), so both screens report the same numbers. Never
    having played the artist is a valid state: zero, null dates, no tracks.
    """
    begin_read_snapshot(db)
    where = and_(Play.user_id == user.id, Play.artist_id == artist_id)
    dur_expr = case((Play.duration_sec > 0, Play.duration_sec), else_=0)
    summary = db.execute(
        select(
            func.count(Play.id).label("play_count"),
            func.coalesce(func.sum(dur_expr), 0).label("listening_sec"),
            func.min(Play.played_at).label("first_at"),
            func.max(Play.played_at).label("last_at"),
        ).where(where)
    ).one()
    play_count = int(summary.play_count)
    if play_count == 0:
        return PersonalArtistStats(
            artist_id=artist_id,
            play_count=0,
            listening_sec=0,
            first_played_at=None,
            last_played_at=None,
            top_tracks=[],
        )

    count_col = func.count(Play.id).label("count")
    last_col = func.max(Play.played_at).label("last_at")
    ranked = db.execute(
        select(Play.deezer_id, count_col, last_col)
        .where(where)
        .group_by(Play.deezer_id)
        .order_by(count_col.desc(), last_col.desc(), Play.deezer_id.asc())
        .limit(PERSONAL_ARTIST_TOP_TRACKS)
    ).all()
    top_tracks: list[PersonalArtistTrackStat] = []
    for row in ranked:
        latest = db.scalars(
            select(Play)
            .where(where, Play.deezer_id == row.deezer_id)
            .order_by(Play.played_at.desc(), Play.id.desc())
            .limit(1)
        ).first()
        if latest is None:
            raise RuntimeError(
                f"Play rows of track {row.deezer_id!r} vanished while building "
                f"artist {artist_id} stats for user {user.id}"
            )
        top_tracks.append(
            PersonalArtistTrackStat(
                track=_recent_play_from_row(latest),
                play_count=int(row.count),
            )
        )

    return PersonalArtistStats(
        artist_id=artist_id,
        play_count=play_count,
        listening_sec=min(int(summary.listening_sec), MAX_SAFE_WIRE_INTEGER),
        first_played_at=_optional_utc(summary.first_at),
        last_played_at=_optional_utc(summary.last_at),
        top_tracks=top_tracks,
    )


@router.get("/stats/tracks/{deezer_id}", response_model=PersonalTrackStats)
def get_personal_track_stats(
    deezer_id: str = Path(
        pattern=DEEZER_ID_PATTERN,
        max_length=19,
        description="Deezer track id.",
    ),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PersonalTrackStats:
    """How often and when the caller played one track (zero is a valid answer)."""
    summary = db.execute(
        select(
            func.count(Play.id).label("play_count"),
            func.min(Play.played_at).label("first_at"),
            func.max(Play.played_at).label("last_at"),
        ).where(Play.user_id == user.id, Play.deezer_id == deezer_id)
    ).one()
    return PersonalTrackStats(
        deezer_id=deezer_id,
        play_count=int(summary.play_count),
        first_played_at=_optional_utc(summary.first_at),
        last_played_at=_optional_utc(summary.last_at),
    )


@router.get("/stats/wrapped", response_model=WrappedReport, deprecated=True)
def get_stats_wrapped(
    range: InsightsRange = Query(default="30d"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WrappedReport:
    """Rich LoggeRythm Wrapped report for interactive stories and share cards."""
    return build_wrapped_report(db, user, range)


@router.get(
    "/stats/wrapped/artwork",
    response_class=Response,
    description=(
        "Same-origin allowlisted image proxy for Canvas share-card rendering. "
        "Only serves URLs present in the authenticated user's play covers or avatar."
    ),
    responses={
        200: {
            "description": "Allowlisted cover or avatar image bytes.",
            "content": {
                "image/jpeg": {"schema": {"type": "string", "format": "binary"}},
                "image/png": {"schema": {"type": "string", "format": "binary"}},
                "image/webp": {"schema": {"type": "string", "format": "binary"}},
                "image/gif": {"schema": {"type": "string", "format": "binary"}},
            },
            "headers": {
                "Cache-Control": {"schema": {"type": "string"}},
            },
        },
        403: {
            "description": (
                "The authenticated account is pending approval or the requested artwork "
                "URL is not allowlisted for this user."
            ),
            "content": {
                "application/json": {
                    "schema": {"$ref": "#/components/schemas/AuthError"},
                }
            },
        },
        404: {
            "description": "Allowlisted local artwork file does not exist on disk.",
            "content": {
                "application/json": {
                    "schema": {
                        "type": "object",
                        "properties": {"detail": {"type": "string"}},
                        "required": ["detail"],
                    }
                }
            },
        },
        UPSTREAM_FAILURE_STATUS: {
            "description": "Upstream artwork fetch failed, returned non-image content, or exceeded 5 MB.",
            "content": {
                "application/json": {
                    "schema": {
                        "type": "object",
                        "properties": {"detail": {"type": "string"}},
                        "required": ["detail"],
                    }
                }
            },
        },
    },
)
def get_wrapped_artwork(
    url: str = Query(..., min_length=1, max_length=1000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Proxy allowlisted cover or avatar artwork with private caching."""
    data, media_type = load_wrapped_artwork(db, user, url)
    return Response(
        content=data,
        media_type=media_type,
        headers={"Cache-Control": "private, max-age=3600"},
    )


_DETAIL_SCHEMA = {
    "type": "object",
    "properties": {"detail": {"type": "string"}},
    "required": ["detail"],
}
_EXHIBITION_422 = {
    "description": "Unknown IANA timezone, year outside 2000..current year, or malformed parameters.",
    "content": {
        "application/json": {
            "schema": {
                "anyOf": [
                    _DETAIL_SCHEMA,
                    {"$ref": "#/components/schemas/HTTPValidationError"},
                ]
            }
        }
    },
}


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match:
        return False
    candidates = [tag.strip() for tag in if_none_match.split(",")]
    return any(tag == "*" or tag == etag or tag == f"W/{etag}" for tag in candidates)


@router.get(
    "/stats/wrapped/exhibition",
    response_model=WrappedExhibition,
    description=(
        "„Hörjahr – Die Ausstellung“: one calendar year (local IANA timezone) as 16 exhibits. "
        "Unavailable exhibits carry a reason and DE/EN detail; enrichment failures are listed "
        "in diagnostics. Responses carry an ETag (the snapshot id); If-None-Match answers 304."
    ),
    responses={
        200: {
            "description": "The exhibition payload.",
            "headers": {
                "ETag": {"schema": {"type": "string"}},
                "Cache-Control": {"schema": {"type": "string"}},
            },
        },
        304: {
            "description": "If-None-Match matched the current snapshot id; no body.",
            "headers": {
                "ETag": {"schema": {"type": "string"}},
                "Cache-Control": {"schema": {"type": "string"}},
            },
        },
        409: {
            "description": "No plays in the requested year.",
            "content": {"application/json": {"schema": _DETAIL_SCHEMA}},
        },
        422: _EXHIBITION_422,
        UPSTREAM_FAILURE_STATUS: {
            "description": (
                "More than 20 % of the year's 50 most-heard covers could not be loaded, so the "
                "pigments cannot be determined; every failed cover is listed."
            ),
            "content": {
                "application/json": {
                    "schema": {
                        "type": "object",
                        "properties": {
                            "detail": {"type": "string"},
                            "failures": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "url": {"type": "string"},
                                        "title": {"type": "string"},
                                        "artist": {"type": "string"},
                                        "error": {"type": "string"},
                                    },
                                    "required": ["url", "title", "artist", "error"],
                                },
                            },
                        },
                        "required": ["detail"],
                    }
                }
            },
        },
    },
)
def get_stats_wrapped_exhibition(
    year: int = Query(..., description="Calendar year in the given timezone (2000..current)."),
    tz: str = Query(..., max_length=64, description="IANA timezone, e.g. Europe/Berlin."),
    if_none_match: str | None = Header(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """The user's Hörjahr exhibition, served from a watermarked snapshot when unchanged."""
    try:
        body, snapshot_id = get_wrapped_exhibition_json(db, user, year, tz)
    except PaletteUnavailable as exc:
        return JSONResponse(
            status_code=UPSTREAM_FAILURE_STATUS,
            content={"detail": exc.detail, "failures": exc.failures},
        )
    etag = f'"{snapshot_id}"'
    headers = {"ETag": etag, "Cache-Control": "private, no-cache"}
    if _etag_matches(if_none_match, etag):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(content=body.encode("utf-8"), media_type="application/json", headers=headers)


@router.get(
    "/stats/wrapped/years",
    response_model=WrappedYears,
    responses={422: _EXHIBITION_422},
)
def get_stats_wrapped_years(
    tz: str = Query(..., max_length=64, description="IANA timezone, e.g. Europe/Berlin."),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WrappedYears:
    """Years (descending, local timezone) that have at least one play, plus the current year."""
    return wrapped_years(db, user, tz)


@router.get(
    "/stats/wrapped/card.svg",
    deprecated=True,
    response_class=Response,
    description="Server-rendered pure-Python SVG Wrapped share card (1080x1920 or 1080x1080).",
    responses={
        200: {
            "description": "Rendered SVG share card.",
            "content": {
                "image/svg+xml": {"schema": {"type": "string"}},
            },
            "headers": {
                "Cache-Control": {"schema": {"type": "string"}},
                "Content-Disposition": {"schema": {"type": "string"}},
            },
        },
        409: {
            "description": "No plays available in the selected range.",
            "content": {
                "application/json": {
                    "schema": {
                        "type": "object",
                        "properties": {"detail": {"type": "string"}},
                        "required": ["detail"],
                    }
                }
            },
        },
    },
)
def get_wrapped_card_svg(
    range: InsightsRange = Query(default="30d"),
    template: WrappedCardTemplate = Query(default="summary"),
    theme: WrappedCardTheme = Query(default="signal"),
    format: WrappedCardFormat = Query(default="story"),
    show_user: bool = Query(default=True),
    show_counts: bool = Query(default=True),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Render and return a pure-Python SVG Wrapped share card."""
    report = build_wrapped_report(db, user, range)
    svg = render_wrapped_card_svg(
        report,
        template,
        theme,
        format,
        show_user=show_user,
        show_counts=show_counts,
    )
    filename = f"loggerythm-wrapped-{range}-{template}-{format}.svg"
    return Response(
        content=svg.encode("utf-8"),
        media_type="image/svg+xml",
        headers={
            "Cache-Control": "private, no-store",
            "Content-Disposition": f'inline; filename="{filename}"',
        },
    )
