"""Response schemas for personal listening statistics."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

InsightsRange = Literal["7d", "30d", "90d", "year", "all"]

# Older rows and upstream catalog payloads may carry textual or numeric
# references. Text stays intentionally permissive for stored legacy values;
# numeric wire values must still be non-negative and safe to canonicalize.
MAX_SAFE_WIRE_INTEGER = 9_007_199_254_740_991
LegacyDeezerId = str | Annotated[
    int,
    Field(ge=0, le=MAX_SAFE_WIRE_INTEGER),
]
PositiveCount = Annotated[int, Field(gt=0, le=MAX_SAFE_WIRE_INTEGER)]
NonNegativeCount = Annotated[int, Field(ge=0, le=MAX_SAFE_WIRE_INTEGER)]


class StatsArtistRef(BaseModel):
    id: LegacyDeezerId = ""
    name: str = ""


class StatEntry(BaseModel):
    key: LegacyDeezerId
    label: str
    sublabel: str = ""
    # Missing artwork is a valid media state, represented consistently on the
    # API wire as the empty string used by the other catalog responses.
    cover: str = ""
    count: PositiveCount


class RecentPlay(BaseModel):
    """Exact persisted-history projection returned by ``GET /api/me/stats``."""

    id: LegacyDeezerId
    title: str
    artist: str = ""
    artist_id: LegacyDeezerId = ""
    artists: list[StatsArtistRef] = Field(default_factory=list, max_length=100)
    album: str = ""
    album_id: LegacyDeezerId = ""
    cover: str = ""
    duration_sec: NonNegativeCount = 0


class UserStats(BaseModel):
    total_plays: NonNegativeCount
    top_tracks: list[StatEntry] = Field(max_length=10)
    top_artists: list[StatEntry] = Field(max_length=10)
    recent: list[RecentPlay] = Field(max_length=20)
    total_plays_month: NonNegativeCount
    top_tracks_month: list[StatEntry] = Field(max_length=10)
    top_artists_month: list[StatEntry] = Field(max_length=10)

    @model_validator(mode="after")
    def validate_periods(self) -> "UserStats":
        if self.total_plays_month > self.total_plays:
            raise ValueError("total_plays_month must not exceed total_plays")

        self._validate_period(
            "all-time",
            self.total_plays,
            self.top_tracks,
            self.top_artists,
            require_recent=True,
        )
        self._validate_period(
            "last-30-days",
            self.total_plays_month,
            self.top_tracks_month,
            self.top_artists_month,
            require_recent=False,
        )
        if len(self.recent) > self.total_plays:
            raise ValueError("recent must not contain more rows than total_plays")
        return self

    def _validate_period(
        self,
        label: str,
        total: int,
        tracks: list[StatEntry],
        artists: list[StatEntry],
        *,
        require_recent: bool,
    ) -> None:
        collections = [tracks, artists]
        if require_recent:
            collections.append(self.recent)

        if total == 0 and any(collections):
            raise ValueError(
                f"{label} collections must be empty when the total is zero"
            )
        if total > 0 and any(not collection for collection in collections):
            raise ValueError(
                f"{label} collections must be populated when the total is positive"
            )

        for kind, entries in (("track", tracks), ("artist", artists)):
            if sum(entry.count for entry in entries) > total:
                raise ValueError(
                    f"{label} top-{kind} counts must not exceed the period total"
                )


class TimestampedPlay(RecentPlay):
    """A played track entry including the UTC timestamp when it was played."""

    played_at: datetime


class HistoryEntry(RecentPlay):
    """One stored play in the full listening history (``GET /api/me/history``)."""

    play_id: int = Field(ge=1, le=MAX_SAFE_WIRE_INTEGER)
    # Always UTC; the client groups by its own local calendar day.
    played_at: datetime


class HistoryPage(BaseModel):
    """Keyset-paginated listening-history page, newest first."""

    items: list[HistoryEntry] = Field(max_length=100)
    # Opaque cursor for the next (older) page; ``None`` when this is the last page.
    next_cursor: str | None = None


class HistoryRangeDeletion(BaseModel):
    """Result of deleting every own play inside a time window."""

    deleted: NonNegativeCount


class UserStatsInsights(BaseModel):
    """Rich personal listening insights & Wrapped analytics."""

    range: InsightsRange
    listening_sec: NonNegativeCount
    play_count: NonNegativeCount
    unique_tracks: NonNegativeCount
    unique_artists: NonNegativeCount
    top_tracks: list[StatEntry] = Field(default_factory=list, max_length=15)
    top_artists: list[StatEntry] = Field(default_factory=list, max_length=15)
    top_albums: list[StatEntry] = Field(default_factory=list, max_length=10)
    current_streak_days: NonNegativeCount = 0
    longest_streak_days: NonNegativeCount = 0
    hourly_distribution: list[NonNegativeCount] = Field(min_length=24, max_length=24)
    weekday_distribution: list[NonNegativeCount] = Field(min_length=7, max_length=7)
    new_artists_count: NonNegativeCount = 0
    recent_plays: list[TimestampedPlay] = Field(default_factory=list, max_length=50)


# Deezer catalog ids are positive decimal integers (at most int64 digits).
DEEZER_ID_PATTERN = r"^[1-9][0-9]{0,18}$"
PERSONAL_ARTIST_TOP_TRACKS = 10


def _validate_play_window(
    label: str,
    play_count: int,
    first_played_at: datetime | None,
    last_played_at: datetime | None,
) -> None:
    if play_count == 0:
        if first_played_at is not None or last_played_at is not None:
            raise ValueError(f"{label}: dates must be null when play_count is 0")
        return
    if first_played_at is None or last_played_at is None:
        raise ValueError(f"{label}: dates are required when play_count is positive")
    if first_played_at.tzinfo is None or last_played_at.tzinfo is None:
        raise ValueError(f"{label}: dates must be timezone-aware UTC")
    if first_played_at > last_played_at:
        raise ValueError(f"{label}: first_played_at must not be after last_played_at")


class PersonalArtistTrackStat(BaseModel):
    """One of the caller's most played tracks of an artist."""

    # Projected from the most recent stored play of this track.
    track: RecentPlay
    play_count: PositiveCount


class PersonalArtistStats(BaseModel):
    """The caller's own listening relationship with one (primary) artist."""

    artist_id: str = Field(pattern=DEEZER_ID_PATTERN)
    play_count: NonNegativeCount
    listening_sec: NonNegativeCount
    # Both null exactly when play_count is 0 (never played is a real state).
    first_played_at: datetime | None
    last_played_at: datetime | None
    top_tracks: list[PersonalArtistTrackStat] = Field(
        max_length=PERSONAL_ARTIST_TOP_TRACKS
    )

    @model_validator(mode="after")
    def validate_totals(self) -> "PersonalArtistStats":
        _validate_play_window(
            "PersonalArtistStats",
            self.play_count,
            self.first_played_at,
            self.last_played_at,
        )
        if self.play_count == 0:
            if self.top_tracks or self.listening_sec != 0:
                raise ValueError(
                    "PersonalArtistStats: no tracks or listening time without plays"
                )
            return self
        if not self.top_tracks:
            raise ValueError("PersonalArtistStats: top_tracks required when played")
        if sum(entry.play_count for entry in self.top_tracks) > self.play_count:
            raise ValueError("PersonalArtistStats: top track counts exceed play_count")
        return self


class PersonalTrackStats(BaseModel):
    """How often and when the caller played one track."""

    deezer_id: str = Field(pattern=DEEZER_ID_PATTERN)
    play_count: NonNegativeCount
    first_played_at: datetime | None
    last_played_at: datetime | None

    @model_validator(mode="after")
    def validate_window(self) -> "PersonalTrackStats":
        _validate_play_window(
            "PersonalTrackStats",
            self.play_count,
            self.first_played_at,
            self.last_played_at,
        )
        return self
