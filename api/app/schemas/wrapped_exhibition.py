"""Wire schema for „Hörjahr – Die Ausstellung“ (GET /api/me/stats/wrapped/exhibition).

A calendar year in the user's local IANA timezone, presented as 16 exhibits.
Every field is required unless typed ``| None``; ``None`` serialises as JSON
``null``. Track and artist references are integer indices into
``WrappedExhibition.tracks`` / ``WrappedExhibition.artists``.

The model validator on :class:`WrappedExhibition` enforces the cross-field
invariants (exhibit order, available ⇔ payload, reference ranges, matrix
shapes). Violations raise; nothing is coerced.
"""
from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

from .wrapped import WrappedUser

EXHIBITION_SCHEMA_VERSION = 1
# Payload revision: additive changes within schema_version 1. Old clients
# ignore the extra fields; new clients require at least this revision. It is
# also the snapshot cache key (stored in WrappedSnapshot.schema_version), so
# rows built by an older revision are never served again.
EXHIBITION_REVISION = 2

ExhibitId = Literal[
    "vernissage",
    "erster_ton",
    "pigment",
    "bohrkern",
    "jahresuhr",
    "webteppich",
    "fries",
    "fluss",
    "sternbild",
    "plattenregal",
    "salon",
    "relief",
    "die_fuenf",
    "ohrwurm",
    "selbstportraet",
    "finissage",
]
HallId = Literal["saal_1", "saal_2", "saal_3"]
UnavailableReason = Literal[
    "too_few_plays",
    "too_few_active_days",
    "too_few_months",
    "too_few_artists",
    "too_few_albums",
    "too_few_tracks",
    "too_few_edges",
    "tempo_coverage_low",
    "no_covers",
]
WallId = Literal["nacht", "tag", "pigment"]
PigmentRole = Literal["leit", "gegen", "akzent", "tiefe", "licht"]
Hex = Annotated[str, Field(pattern=r"^#[0-9A-F]{6}$")]
LocalDate = Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")]
# ISO 8601 with offset, whole seconds: "2026-03-14T02:41:07+01:00".
LocalDateTime = Annotated[
    str, Field(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$")
]
DayIndex = Annotated[int, Field(ge=0, le=365)]
Pct = Annotated[int, Field(ge=0, le=100)]
PigmentIdx = Annotated[int, Field(ge=0, le=5)]  # 5 = Grisaille (cover not measured)
TrackRef = Annotated[int, Field(ge=0)]  # index into WrappedExhibition.tracks
ArtistRef = Annotated[int, Field(ge=0)]  # index into WrappedExhibition.artists
Sec = Annotated[int, Field(ge=0)]
Month = Annotated[int, Field(ge=1, le=12)]
Hour = Annotated[int, Field(ge=0, le=23)]

# Fixed exhibit order (§2): (id, number, hall).
EXHIBIT_ORDER: tuple[tuple[str, int, str | None], ...] = (
    ("vernissage", 1, None),
    ("erster_ton", 2, "saal_1"),
    ("pigment", 3, "saal_1"),
    ("bohrkern", 4, "saal_1"),
    ("jahresuhr", 5, "saal_1"),
    ("webteppich", 6, "saal_1"),
    ("fries", 7, "saal_1"),
    ("fluss", 8, "saal_2"),
    ("sternbild", 9, "saal_2"),
    ("plattenregal", 10, "saal_2"),
    ("salon", 11, "saal_2"),
    ("relief", 12, "saal_3"),
    ("die_fuenf", 13, "saal_3"),
    ("ohrwurm", 14, "saal_3"),
    ("selbstportraet", 15, "saal_3"),
    ("finissage", 16, None),
)
ALWAYS_AVAILABLE = frozenset({"vernissage", "erster_ton", "finissage"})


class ExTrack(BaseModel):
    key: str
    deezer_id: str
    deezer_ids: list[str] = Field(min_length=1)
    title: str
    artist: str
    artist_id: str
    album: str
    album_id: str
    cover: str | None
    duration_sec: Sec
    pigment: PigmentIdx


class ExArtist(BaseModel):
    key: str
    artist_id: str
    name: str
    pigment: PigmentIdx


class ExMoment(BaseModel):
    at_local: LocalDateTime
    date: LocalDate
    day_index: DayIndex
    minute_of_day: int = Field(ge=0, le=1439)
    track: TrackRef


class ExDayCell(BaseModel):
    day_index: DayIndex
    sec: Sec
    plays: int = Field(ge=0)
    pigment: PigmentIdx | None
    top_track: TrackRef | None


class ExRankedPlays(BaseModel):
    track: TrackRef
    plays: int = Field(ge=1)


class ExMonth(BaseModel):
    month: Month
    elapsed: bool
    sec: Sec
    plays: int = Field(ge=0)
    active_days: int = Field(ge=0, le=31)
    pigment: PigmentIdx | None
    top: list[ExRankedPlays] = Field(max_length=3)
    new_artists: int = Field(ge=0)


class ExPerWall(BaseModel):
    nacht: Hex
    tag: Hex
    pigment: Hex


class ExWallColors(BaseModel):
    bg: Hex
    ink: Hex
    muted: Hex
    grisaille: Hex


class ExWalls(BaseModel):
    nacht: ExWallColors
    tag: ExWallColors
    pigment: ExWallColors


class ExPigment(BaseModel):
    idx: int = Field(ge=0, le=4)
    role: PigmentRole
    pigment_id: str
    name_de: str
    name_en: str
    # Everyday colour word („Blau“, „Hellblau“), unique across the five pigments.
    plain_de: str = Field(min_length=1)
    plain_en: str = Field(min_length=1)
    hex: Hex
    # [L, C, h°]; a fixed-length list (wire-identical to a 3-tuple) because the
    # Android contract generator does not support prefixItems.
    oklch: list[float] = Field(min_length=3, max_length=3)
    on_wall: ExPerWall
    text: ExPerWall
    clamped: bool
    share: float = Field(ge=0, le=1)
    share_pct: Pct
    dominant_month: Month | None
    top_cover_track: TrackRef | None


class ExPalette(BaseModel):
    source: Literal["covers", "monochrome"]
    default_wall: Literal["nacht", "tag"]
    walls: ExWalls
    gold: list[Hex] = Field(min_length=3, max_length=3)
    pigments: list[ExPigment] = Field(min_length=5, max_length=5)
    covers_sampled: int = Field(ge=0)


class ExTempoClock(BaseModel):
    bpm: float = Field(ge=40, le=220)
    source: Literal["measured", "default"]
    coverage_pct: Pct


class ExTotals(BaseModel):
    play_count: int = Field(ge=1)
    listening_sec: Sec
    unique_recordings: int = Field(ge=1)
    unique_artists: int = Field(ge=1)
    unique_albums: int = Field(ge=1)
    new_artists: int = Field(ge=0)
    active_days: int = Field(ge=1, le=366)
    total_days: int = Field(ge=1, le=366)
    days_in_year: Literal[365, 366]
    avg_active_day_sec: Sec
    sessions: int = Field(ge=1)
    avg_session_sec: Sec
    sessions_over_3h: int = Field(ge=0)
    jan1_weekday: int = Field(ge=0, le=6)


class ExSpan(BaseModel):
    days: int = Field(ge=1)
    start: LocalDate
    end: LocalDate
    start_index: DayIndex
    end_index: DayIndex


class ExGap(ExSpan):
    """Silent stretch between two active days; start/end = first/last silent day."""

    comeback: ExMoment


class ExStreaks(BaseModel):
    longest: ExSpan | None
    current: ExSpan | None
    longest_gap: ExGap | None


class ExhibitState(BaseModel):
    id: ExhibitId
    number: int = Field(ge=1, le=16)
    hall: HallId | None
    available: bool
    # All three are None iff available.
    reason: UnavailableReason | None
    detail_de: str | None
    detail_en: str | None


# --- per exhibit -----------------------------------------------------------


class ExVernissage(BaseModel):
    # Flat: [day_index, minute_of_day, pigment(0..5), weight(0..3), ...].
    points: list[int]
    point_count: int = Field(ge=1, le=6000)
    sampled: bool
    plays_per_point: float = Field(ge=1)
    grisaille_pct: Pct


class ExLike(BaseModel):
    at_local: LocalDateTime
    date: LocalDate
    deezer_id: str
    title: str
    artist: str
    cover: str | None


class ExErsterTon(BaseModel):
    first: ExMoment
    first_track_plays_in_year: int = Field(ge=1)
    last: ExMoment
    first_is_last: bool
    first_like: ExLike | None


class ExTile(BaseModel):
    track: TrackRef
    sec: Sec
    pigment: int = Field(ge=0, le=4)


class ExPigmentExhibit(BaseModel):
    tiles: list[ExTile] = Field(min_length=1, max_length=50)


class ExDay(BaseModel):
    date: LocalDate
    day_index: DayIndex
    sec: Sec
    plays: int = Field(ge=1)
    top_track: TrackRef


class ExSession(BaseModel):
    start_local: LocalDateTime
    end_local: LocalDateTime
    date: LocalDate
    duration_sec: Sec
    track_count: int = Field(ge=1)
    tracks: list[TrackRef] = Field(min_length=1, max_length=60)


class ExEquivalent(BaseModel):
    kind: Literal["top_track_loops", "top_album_runs"]
    times: int = Field(ge=1)
    unit_sec: int = Field(ge=1)
    track: TrackRef | None
    album_title: str | None
    album_artist: str | None


class ExBohrkern(BaseModel):
    heaviest_day: ExDay
    longest_session: ExSession | None
    equivalents: list[ExEquivalent] = Field(max_length=2)


class ExJahresuhr(BaseModel):
    matrix: list[list[int]]  # 12×24 sec, [month-1][hour]
    hour_top_track: list[TrackRef | None]  # 24
    peak_hour: Hour
    night_share_pct: Pct
    weekend_share_pct: Pct
    latest_night: ExMoment | None
    earliest_morning: ExMoment | None
    weekday_top_track: TrackRef | None
    weekend_top_track: TrackRef | None


class ExBusiestMonth(BaseModel):
    month: Month
    active_days: int = Field(ge=1, le=31)


class ExWebteppich(BaseModel):
    busiest_month: ExBusiestMonth
    weeks: int = Field(ge=53, le=54)


class ExSeason(BaseModel):
    season: Literal["winter", "fruehling", "sommer", "herbst"]
    months: list[Month] = Field(min_length=3, max_length=3)
    top_track: TrackRef | None
    sec: Sec


class ExDiscoveryMonth(BaseModel):
    month: Month
    new_artists: int = Field(ge=1)


class ExFries(BaseModel):
    seasons: list[ExSeason] = Field(min_length=1, max_length=4)
    busiest_month: Month
    discovery_month: ExDiscoveryMonth | None


class ExLayer(BaseModel):
    artist: ArtistRef
    values: list[int]  # 12, minutes per month
    y0: list[float]  # 12, stacked baseline per month


class ExShift(BaseModel):
    artist: ArtistRef
    h1_share_pct: Pct
    h2_share_pct: Pct


class ExStrohfeuer(BaseModel):
    artist: ArtistRef
    plays: int = Field(ge=1)
    window_plays: int = Field(ge=1)
    share_pct: Pct
    start: LocalDate
    end: LocalDate


class ExLoyal(BaseModel):
    artist: ArtistRef
    months: int = Field(ge=1, le=12)


class ExFluss(BaseModel):
    layers: list[ExLayer] = Field(min_length=3, max_length=8)  # stacked order, bottom → top
    y_min: float
    y_max: float
    months_elapsed: int = Field(ge=1, le=12)
    loyal: ExLoyal
    riser: ExShift | None
    fader: ExShift | None
    halves_comparable: bool
    strohfeuer: ExStrohfeuer | None


class ExStar(BaseModel):
    artist: ArtistRef
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    plays: int = Field(ge=1)
    sec: Sec
    first_ever: LocalDate
    is_new: bool
    discovery_month: Month | None
    recency: float = Field(ge=0, le=1)
    constellation: int | None


class ExEdge(BaseModel):
    a: int = Field(ge=0)  # index into nodes
    b: int = Field(ge=0)
    w: int = Field(ge=1)


class ExConstellation(BaseModel):
    id: int = Field(ge=0)
    name_artist: ArtistRef
    members: list[int] = Field(min_length=3)  # indices into nodes


class ExBreakout(BaseModel):
    artist: ArtistRef
    first_local: LocalDateTime
    first_track: TrackRef
    rank: int = Field(ge=1, le=10)
    days_to_top10: int = Field(ge=0)


class ExCollaborator(BaseModel):
    name: str
    artist_id: str
    plays: int = Field(ge=5)


class ExSternbild(BaseModel):
    nodes: list[ExStar] = Field(max_length=60)
    edges: list[ExEdge] = Field(max_length=150)
    constellations: list[ExConstellation] = Field(max_length=6)
    unique_artists: int = Field(ge=1)
    new_artists: int = Field(ge=0)
    new_per_month: list[int]  # 12
    klangvielfalt: Pct
    top10_share_pct: Pct
    breakout: ExBreakout | None
    collaborator: ExCollaborator | None


class ExAlbum(BaseModel):
    album_id: str
    title: str
    artist: str
    cover: str | None
    plays: int = Field(ge=1)
    sec: Sec
    distinct_played: int = Field(ge=1)
    track_count: int | None
    track_count_source: Literal["saved", "deezer"] | None
    complete: bool | None
    release_year: int | None
    pigment: PigmentIdx
    top_track: TrackRef


class ExRun(BaseModel):
    album: int = Field(ge=0)  # index into ExPlattenregal.albums
    runs: int = Field(ge=1)


class ExDecade(BaseModel):
    decade: int
    albums: int = Field(ge=1)


class ExEra(BaseModel):
    decades: list[ExDecade] = Field(min_length=1)
    oldest: int


class ExPlattenregal(BaseModel):
    albums: list[ExAlbum] = Field(min_length=3, max_length=12)
    albums_count: int = Field(ge=3)
    complete_count: int = Field(ge=0)
    durchgehoert: ExRun | None
    era: ExEra | None


class ExPortrait(BaseModel):
    artist: ArtistRef
    rank: int = Field(ge=1, le=9)
    plays: int = Field(ge=1)
    sec: Sec
    share_pct: Pct
    distinct_tracks: int = Field(ge=1)
    top_track: TrackRef
    first_local: LocalDateTime
    picture: str | None
    picture_error: str | None
    frame: Literal["gold", "lack", "eiche", "zinn"]


class ExSalon(BaseModel):
    artists: list[ExPortrait] = Field(min_length=3, max_length=9)
    deepest: int = Field(ge=0)  # index into artists


class ExBpmTrack(BaseModel):
    track: TrackRef
    bpm: int = Field(ge=1)


class ExDayparts(BaseModel):
    morgens: int | None
    tags: int | None
    abends: int | None
    nachts: int | None


class ExPeakCell(BaseModel):
    month: Month
    hour: Hour
    bpm: int = Field(ge=1)


class ExRelief(BaseModel):
    coverage_pct: Pct
    measured_plays: int = Field(ge=1)
    median_bpm: int = Field(ge=1)
    min_bpm: int = Field(ge=1)
    max_bpm: int = Field(ge=1)
    slowest: ExBpmTrack
    fastest: ExBpmTrack
    grid: list[list[float | None]]  # 12×24 mean bpm
    counts: list[list[int]]  # 12×24 measured plays
    dayparts: ExDayparts
    fastest_month: Month | None
    peak: ExPeakCell


class ExBinge(BaseModel):
    date: LocalDate
    plays: int = Field(ge=1)


class ExFiveEntry(BaseModel):
    track: TrackRef
    rank: int = Field(ge=1, le=5)
    plays: int = Field(ge=2)
    sec: Sec
    share_pct: Pct
    first_local: LocalDateTime
    binge: ExBinge
    daily: list[int]  # flat sparse [day_index, plays, ...], ascending


class ExDieFuenf(BaseModel):
    entries: list[ExFiveEntry] = Field(min_length=3, max_length=5)
    guess_ranks: list[int] = Field(min_length=3, max_length=3)


class ExWeek(BaseModel):
    start: LocalDate
    plays: int = Field(ge=1)


class ExPause(BaseModel):
    days: int = Field(ge=1)
    start: LocalDate
    end: LocalDate


class ExOhrwurm(BaseModel):
    track: TrackRef
    plays: int = Field(ge=5)
    sec: Sec
    share_pct: Pct
    days_played: int = Field(ge=1)
    first_ever_local: LocalDateTime
    first_in_year_local: LocalDateTime
    last_in_year_local: LocalDateTime
    peak_week: ExWeek
    longest_pause: ExPause | None
    top_hour: Hour
    session_opener_days: int = Field(ge=0)
    binge: ExBinge
    outplayed_artists: int = Field(ge=0)
    loops: int = Field(ge=0)
    daily: list[int]  # flat sparse [day_index, plays, ...], ascending


AxisId = Literal["nacht", "treue", "entdeckung", "vielfalt", "tempo", "wochenende"]
AXIS_ORDER: tuple[str, ...] = ("nacht", "treue", "entdeckung", "vielfalt", "tempo", "wochenende")


class ExAxis(BaseModel):
    axis: AxisId
    value: Pct | None
    raw: float | None
    raw_label_de: str
    raw_label_en: str


class ExArchetype(BaseModel):
    id: str
    name_de: str
    name_en: str
    meaning_de: str
    meaning_en: str
    distance: float = Field(ge=0)


class ExNeighbour(BaseModel):
    id: str
    name_de: str
    name_en: str
    distance: float = Field(ge=0)


class ExTrait(BaseModel):
    axis: AxisId
    text_de: str
    text_en: str


class ExSelbstportraet(BaseModel):
    axes: list[ExAxis] = Field(min_length=6, max_length=6)
    archetype: ExArchetype
    neighbour: ExNeighbour
    traits: list[ExTrait] = Field(min_length=3, max_length=3)


class ExSummaryArtist(BaseModel):
    artist: ArtistRef
    rank: int = Field(ge=1, le=5)
    sec: Sec
    plays: int = Field(ge=1)
    # Exactly one of picture and picture_error is set.
    picture: str | None
    picture_error: str | None


class ExSummaryTrack(BaseModel):
    track: TrackRef
    rank: int = Field(ge=1, le=5)
    plays: int = Field(ge=1)
    sec: Sec


class ExSummary(BaseModel):
    """The at-a-glance year card (Finissage), available for every user."""

    listening_min: int = Field(ge=0)  # totals.listening_sec // 60
    peak_hour: Hour
    # Salon order (sec desc, plays desc): the first five artists.
    top_artists: list[ExSummaryArtist] = Field(min_length=1, max_length=5)
    # Die Fünf / Ohrwurm order (plays desc, sec desc), without the ≥2-plays filter.
    top_tracks: list[ExSummaryTrack] = Field(min_length=1, max_length=5)


class ExFinissage(BaseModel):
    last: ExMoment
    summary: ExSummary


class ExCoverFailure(BaseModel):
    url: str
    track: TrackRef | None
    error: str


class ExArtistFailure(BaseModel):
    artist_id: str
    name: str
    error: str


class ExAlbumFailure(BaseModel):
    album_id: str
    title: str
    error: str


class ExSnapshotInfo(BaseModel):
    cache_hit: bool
    built_ms: int = Field(ge=0)
    watermark_max_id: int = Field(ge=0)
    watermark_count: int = Field(ge=0)
    built_at: datetime


class ExDiagnostics(BaseModel):
    tz: str
    cutoff_local: LocalDateTime
    signatur_sampled: bool
    plays_per_point: float = Field(ge=1)
    grisaille_pct: Pct
    covers_considered: int = Field(ge=0)
    covers_failed: list[ExCoverFailure]
    plays_without_cover: int = Field(ge=0)
    artist_pictures_failed: list[ExArtistFailure]
    album_meta_failed: list[ExAlbumFailure]
    bpm_coverage_pct: Pct
    snapshot: ExSnapshotInfo


class WrappedExhibition(BaseModel):
    schema_version: Literal[1]
    revision: Literal[2]
    snapshot_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    year: int = Field(ge=2000)
    tz: str = Field(min_length=1, max_length=64)
    edition: Literal["vorpremiere", "jahresausgabe"]
    period_start: datetime
    period_end: datetime
    generated_at: datetime
    cutoff_local: LocalDateTime
    unikat: str = Field(pattern=r"^[0-9A-F]{4}$")
    seed: int = Field(ge=0, le=4294967295)
    user: WrappedUser
    palette: ExPalette
    tempo_clock: ExTempoClock
    totals: ExTotals
    streaks: ExStreaks
    tracks: list[ExTrack] = Field(min_length=1)
    artists: list[ExArtist] = Field(min_length=1)
    calendar: list[ExDayCell] = Field(min_length=1, max_length=366)
    months: list[ExMonth] = Field(min_length=12, max_length=12)
    exhibits: list[ExhibitState] = Field(min_length=16, max_length=16)
    vernissage: ExVernissage
    erster_ton: ExErsterTon
    pigment: ExPigmentExhibit | None
    bohrkern: ExBohrkern | None
    jahresuhr: ExJahresuhr | None
    webteppich: ExWebteppich | None
    fries: ExFries | None
    fluss: ExFluss | None
    sternbild: ExSternbild | None
    plattenregal: ExPlattenregal | None
    salon: ExSalon | None
    relief: ExRelief | None
    die_fuenf: ExDieFuenf | None
    ohrwurm: ExOhrwurm | None
    selbstportraet: ExSelbstportraet | None
    finissage: ExFinissage
    diagnostics: ExDiagnostics

    @model_validator(mode="after")
    def _check_invariants(self) -> "WrappedExhibition":
        _validate_exhibition(self)
        return self


class WrappedYears(BaseModel):
    years: list[int]
    current_year: int


# --- invariant checks --------------------------------------------------------


def _fail(path: str, problem: str) -> None:
    raise ValueError(f"WrappedExhibition.{path}: {problem}")


def _check_shape(path: str, matrix: list[list], rows: int, cols: int) -> None:
    if len(matrix) != rows:
        _fail(path, f"expected {rows} rows, got {len(matrix)}")
    for i, row in enumerate(matrix):
        if len(row) != cols:
            _fail(f"{path}[{i}]", f"expected {cols} columns, got {len(row)}")


def _check_len(path: str, values: list, expected: int) -> None:
    if len(values) != expected:
        _fail(path, f"expected {expected} entries, got {len(values)}")


def _validate_exhibition(ex: WrappedExhibition) -> None:
    n_tracks = len(ex.tracks)
    n_artists = len(ex.artists)

    def track(path: str, ref: int | None) -> None:
        if ref is not None and not 0 <= ref < n_tracks:
            _fail(path, f"track ref {ref} outside 0..{n_tracks - 1}")

    def artist(path: str, ref: int | None) -> None:
        if ref is not None and not 0 <= ref < n_artists:
            _fail(path, f"artist ref {ref} outside 0..{n_artists - 1}")

    def moment(path: str, m: ExMoment | None) -> None:
        if m is not None:
            track(f"{path}.track", m.track)

    # Exhibit order, halls and the available ⇔ payload invariant.
    for i, (state, (eid, number, hall)) in enumerate(zip(ex.exhibits, EXHIBIT_ORDER)):
        path = f"exhibits[{i}]"
        if state.id != eid or state.number != number or state.hall != hall:
            _fail(
                path,
                f"expected ({eid}, {number}, {hall}), got ({state.id}, {state.number}, {state.hall})",
            )
        detail_fields = (state.reason, state.detail_de, state.detail_en)
        if state.available and any(v is not None for v in detail_fields):
            _fail(path, "available exhibit must not carry reason/detail")
        if not state.available and any(v is None for v in detail_fields):
            _fail(path, "unavailable exhibit needs reason, detail_de and detail_en")
        if eid in ALWAYS_AVAILABLE and not state.available:
            _fail(path, f"{eid} is always available")
        payload = getattr(ex, eid)
        if state.available and payload is None:
            _fail(eid, "payload missing although the exhibit is available")
        if not state.available and payload is not None:
            _fail(eid, "payload present although the exhibit is unavailable")

    # Shared blocks.
    for i, t in enumerate(ex.tracks):
        if t.deezer_ids[0] != t.deezer_id:
            _fail(f"tracks[{i}].deezer_ids", "representative deezer_id must come first")
    if not 1 <= len(ex.calendar) <= ex.totals.days_in_year:
        _fail("calendar", f"length {len(ex.calendar)} outside 1..{ex.totals.days_in_year}")
    for i, cell in enumerate(ex.calendar):
        if cell.day_index != i:
            _fail(f"calendar[{i}].day_index", f"expected {i}, got {cell.day_index}")
        if (cell.plays == 0) != (cell.top_track is None) or (cell.plays == 0) != (cell.pigment is None):
            _fail(f"calendar[{i}]", "top_track/pigment must be null exactly on days without plays")
        track(f"calendar[{i}].top_track", cell.top_track)
    for i, month in enumerate(ex.months):
        if month.month != i + 1:
            _fail(f"months[{i}].month", f"expected {i + 1}, got {month.month}")
        for j, ranked in enumerate(month.top):
            track(f"months[{i}].top[{j}].track", ranked.track)
    for i, pig in enumerate(ex.palette.pigments):
        if pig.idx != i:
            _fail(f"palette.pigments[{i}].idx", f"expected {i}, got {pig.idx}")
        track(f"palette.pigments[{i}].top_cover_track", pig.top_cover_track)
    expected_roles = ("leit", "gegen", "akzent", "tiefe", "licht")
    roles = tuple(p.role for p in ex.palette.pigments)
    if roles != expected_roles:
        _fail("palette.pigments", f"roles must be {expected_roles}, got {roles}")
    share_sum = sum(p.share_pct for p in ex.palette.pigments)
    if share_sum != 100:
        _fail("palette.pigments", f"share_pct must sum to 100, got {share_sum}")
    streaks = ex.streaks
    if streaks.longest_gap is not None:
        moment("streaks.longest_gap.comeback", streaks.longest_gap.comeback)

    # Exhibits.
    v = ex.vernissage
    _check_len("vernissage.points", v.points, 4 * v.point_count)
    for j in range(v.point_count):
        day, minute, pig, weight = v.points[4 * j : 4 * j + 4]
        if not (0 <= day <= 365 and 0 <= minute <= 1439 and 0 <= pig <= 5 and 0 <= weight <= 3):
            _fail(f"vernissage.points[{j}]", f"out of range: {[day, minute, pig, weight]}")
    e = ex.erster_ton
    moment("erster_ton.first", e.first)
    moment("erster_ton.last", e.last)
    moment("finissage.last", ex.finissage.last)
    _validate_summary(ex, track, artist)
    if ex.pigment is not None:
        for i, tile in enumerate(ex.pigment.tiles):
            track(f"pigment.tiles[{i}].track", tile.track)
    if ex.bohrkern is not None:
        b = ex.bohrkern
        track("bohrkern.heaviest_day.top_track", b.heaviest_day.top_track)
        if b.longest_session is not None:
            for i, ref in enumerate(b.longest_session.tracks):
                track(f"bohrkern.longest_session.tracks[{i}]", ref)
        for i, eq in enumerate(b.equivalents):
            track(f"bohrkern.equivalents[{i}].track", eq.track)
    if ex.jahresuhr is not None:
        j = ex.jahresuhr
        _check_shape("jahresuhr.matrix", j.matrix, 12, 24)
        _check_len("jahresuhr.hour_top_track", j.hour_top_track, 24)
        for h, ref in enumerate(j.hour_top_track):
            track(f"jahresuhr.hour_top_track[{h}]", ref)
        moment("jahresuhr.latest_night", j.latest_night)
        moment("jahresuhr.earliest_morning", j.earliest_morning)
        track("jahresuhr.weekday_top_track", j.weekday_top_track)
        track("jahresuhr.weekend_top_track", j.weekend_top_track)
    if ex.fries is not None:
        for i, season in enumerate(ex.fries.seasons):
            track(f"fries.seasons[{i}].top_track", season.top_track)
    if ex.fluss is not None:
        f = ex.fluss
        for i, layer in enumerate(f.layers):
            artist(f"fluss.layers[{i}].artist", layer.artist)
            _check_len(f"fluss.layers[{i}].values", layer.values, 12)
            _check_len(f"fluss.layers[{i}].y0", layer.y0, 12)
        artist("fluss.loyal.artist", f.loyal.artist)
        for name in ("riser", "fader"):
            shift = getattr(f, name)
            if shift is not None:
                artist(f"fluss.{name}.artist", shift.artist)
        if not f.halves_comparable and (f.riser is not None or f.fader is not None):
            _fail("fluss", "riser/fader require halves_comparable")
        if f.strohfeuer is not None:
            artist("fluss.strohfeuer.artist", f.strohfeuer.artist)
    if ex.sternbild is not None:
        s = ex.sternbild
        n_nodes = len(s.nodes)
        for i, node in enumerate(s.nodes):
            artist(f"sternbild.nodes[{i}].artist", node.artist)
            if node.constellation is not None and not 0 <= node.constellation < len(s.constellations):
                _fail(f"sternbild.nodes[{i}].constellation", f"{node.constellation} out of range")
        for i, edge in enumerate(s.edges):
            if not (0 <= edge.a < n_nodes and 0 <= edge.b < n_nodes) or edge.a == edge.b:
                _fail(f"sternbild.edges[{i}]", f"invalid node pair ({edge.a}, {edge.b}) for {n_nodes} nodes")
        for i, con in enumerate(s.constellations):
            if con.id != i:
                _fail(f"sternbild.constellations[{i}].id", f"expected {i}, got {con.id}")
            artist(f"sternbild.constellations[{i}].name_artist", con.name_artist)
            for member in con.members:
                if not 0 <= member < n_nodes:
                    _fail(f"sternbild.constellations[{i}].members", f"node {member} out of range")
        _check_len("sternbild.new_per_month", s.new_per_month, 12)
        if s.breakout is not None:
            artist("sternbild.breakout.artist", s.breakout.artist)
            track("sternbild.breakout.first_track", s.breakout.first_track)
    if ex.plattenregal is not None:
        p = ex.plattenregal
        for i, album in enumerate(p.albums):
            track(f"plattenregal.albums[{i}].top_track", album.top_track)
            if (album.track_count is None) != (album.track_count_source is None):
                _fail(f"plattenregal.albums[{i}]", "track_count and track_count_source must be null together")
            if (album.track_count is None) != (album.complete is None):
                _fail(f"plattenregal.albums[{i}]", "complete must be null exactly when track_count is")
        if p.durchgehoert is not None and not 0 <= p.durchgehoert.album < len(p.albums):
            _fail("plattenregal.durchgehoert.album", f"{p.durchgehoert.album} out of range")
    if ex.salon is not None:
        sa = ex.salon
        for i, portrait in enumerate(sa.artists):
            artist(f"salon.artists[{i}].artist", portrait.artist)
            track(f"salon.artists[{i}].top_track", portrait.top_track)
            if portrait.rank != i + 1:
                _fail(f"salon.artists[{i}].rank", f"expected {i + 1}, got {portrait.rank}")
            if (portrait.picture is None) == (portrait.picture_error is None):
                _fail(f"salon.artists[{i}]", "exactly one of picture and picture_error must be set")
        if sa.artists[0].frame != "gold" or any(p.frame == "gold" for p in sa.artists[1:]):
            _fail("salon.artists", "only rank 1 hangs in the gold frame")
        if not 0 <= sa.deepest < len(sa.artists):
            _fail("salon.deepest", f"{sa.deepest} out of range")
    if ex.relief is not None:
        r = ex.relief
        track("relief.slowest.track", r.slowest.track)
        track("relief.fastest.track", r.fastest.track)
        _check_shape("relief.grid", r.grid, 12, 24)
        _check_shape("relief.counts", r.counts, 12, 24)
        for m in range(12):
            for h in range(24):
                if (r.grid[m][h] is None) != (r.counts[m][h] == 0):
                    _fail(f"relief.grid[{m}][{h}]", "must be null exactly when counts is 0")
    if ex.die_fuenf is not None:
        d = ex.die_fuenf
        for i, entry in enumerate(d.entries):
            track(f"die_fuenf.entries[{i}].track", entry.track)
            if entry.rank != i + 1:
                _fail(f"die_fuenf.entries[{i}].rank", f"expected {i + 1}, got {entry.rank}")
            if len(entry.daily) % 2:
                _fail(f"die_fuenf.entries[{i}].daily", "flat [day, plays] list must have even length")
        ranks = {e.rank for e in d.entries}
        if len(set(d.guess_ranks)) != 3 or not set(d.guess_ranks) <= ranks or not {1, 2} <= set(d.guess_ranks):
            _fail("die_fuenf.guess_ranks", f"must be 3 distinct entry ranks incl. 1 and 2, got {d.guess_ranks}")
    if ex.ohrwurm is not None:
        track("ohrwurm.track", ex.ohrwurm.track)
        if len(ex.ohrwurm.daily) % 2:
            _fail("ohrwurm.daily", "flat [day, plays] list must have even length")
    if ex.selbstportraet is not None:
        axes = tuple(a.axis for a in ex.selbstportraet.axes)
        if axes != AXIS_ORDER:
            _fail("selbstportraet.axes", f"order must be {AXIS_ORDER}, got {axes}")
    for i, failure in enumerate(ex.diagnostics.covers_failed):
        track(f"diagnostics.covers_failed[{i}].track", failure.track)
    plain = [p.plain_de for p in ex.palette.pigments]
    if len(set(plain)) != len(plain):
        _fail("palette.pigments", f"plain_de must be unique, got {plain}")
    plain_en = [p.plain_en for p in ex.palette.pigments]
    if len(set(plain_en)) != len(plain_en):
        _fail("palette.pigments", f"plain_en must be unique, got {plain_en}")
    if ex.streaks.longest is None:
        _fail("streaks.longest", "missing although the year has plays")


def _validate_summary(ex: WrappedExhibition, track, artist) -> None:
    s = ex.finissage.summary
    if s.listening_min != ex.totals.listening_sec // 60:
        _fail(
            "finissage.summary.listening_min",
            f"expected {ex.totals.listening_sec // 60}, got {s.listening_min}",
        )
    want_artists = min(5, ex.totals.unique_artists)
    if len(s.top_artists) != want_artists:
        _fail("finissage.summary.top_artists", f"expected {want_artists} entries, got {len(s.top_artists)}")
    want_tracks = min(5, ex.totals.unique_recordings)
    if len(s.top_tracks) != want_tracks:
        _fail("finissage.summary.top_tracks", f"expected {want_tracks} entries, got {len(s.top_tracks)}")
    for i, a in enumerate(s.top_artists):
        path = f"finissage.summary.top_artists[{i}]"
        artist(f"{path}.artist", a.artist)
        if a.rank != i + 1:
            _fail(f"{path}.rank", f"expected {i + 1}, got {a.rank}")
        if (a.picture is None) == (a.picture_error is None):
            _fail(path, "exactly one of picture and picture_error must be set")
    for i, t in enumerate(s.top_tracks):
        path = f"finissage.summary.top_tracks[{i}]"
        track(f"{path}.track", t.track)
        if t.rank != i + 1:
            _fail(f"{path}.rank", f"expected {i + 1}, got {t.rank}")
    if ex.salon is not None:
        for i, a in enumerate(s.top_artists):
            if i >= len(ex.salon.artists):
                _fail(f"finissage.summary.top_artists[{i}]", "salon has fewer artists than the summary")
            if a.artist != ex.salon.artists[i].artist:
                _fail(
                    f"finissage.summary.top_artists[{i}].artist",
                    f"must match salon.artists[{i}].artist ({ex.salon.artists[i].artist}), got {a.artist}",
                )
    if ex.die_fuenf is not None:
        for i, entry in enumerate(ex.die_fuenf.entries):
            if i >= len(s.top_tracks) or entry.track != s.top_tracks[i].track:
                _fail(
                    f"finissage.summary.top_tracks[{i}].track",
                    f"must match die_fuenf.entries[{i}].track ({entry.track})",
                )
    if ex.ohrwurm is not None and ex.ohrwurm.track != s.top_tracks[0].track:
        _fail(
            "finissage.summary.top_tracks[0].track",
            f"must match ohrwurm.track ({ex.ohrwurm.track}), got {s.top_tracks[0].track}",
        )
    if ex.jahresuhr is not None and ex.jahresuhr.peak_hour != s.peak_hour:
        _fail(
            "finissage.summary.peak_hour",
            f"must match jahresuhr.peak_hour ({ex.jahresuhr.peak_hour}), got {s.peak_hour}",
        )
