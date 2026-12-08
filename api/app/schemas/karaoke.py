"""Wire schemas for the Web Beta Karaoke Mode API (/api/karaoke)."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from .track import Track

KaraokeStatus = Literal["not_prepared", "queued", "preparing", "ready", "failed"]
KaraokeStage = Literal[
    "idle",
    "downloading",
    "separating",
    "transcribing",
    "extracting_pitch",
    "encoding",
    "ready",
    "failed",
]
KaraokeStemName = Literal["instrumental", "vocals"]


class KaraokeWordAlignment(BaseModel):
    """How many lyric lines carry word-level timings."""

    aligned_lines: int = Field(ge=0)
    text_lines: int = Field(ge=0)


class KaraokePitchSummary(BaseModel):
    """Compact summary of extracted SingStar reference vocal notes."""

    note_count: int = Field(ge=0)
    golden_count: int = Field(ge=0)
    min_midi: int
    max_midi: int
    median_midi: float


class KaraokeTimings(BaseModel):
    """Wall-clock seconds spent in each preparation phase."""

    separation_s: float | None = None
    transcription_s: float | None = None
    pitch_s: float | None = None
    encode_s: float | None = None
    total_s: float | None = None


class KaraokeStems(BaseModel):
    """Authenticated stream URLs for the separated audio stems."""

    instrumental_url: str
    vocals_url: str


class KaraokeStatusResponse(BaseModel):
    """Current preparation state for one track (REST + SSE `status` event)."""

    track_id: str
    status: KaraokeStatus
    stage: KaraokeStage
    progress: float = Field(ge=0.0, le=1.0)
    stage_progress: float = Field(ge=0.0, le=1.0)
    detail: str | None = None
    eta_s: float | None = None
    error: str | None = None
    queue_position: int | None = None
    prepared_at: str | None = None
    duration_s: float | None = None
    lyrics_source: str | None = None
    word_alignment: KaraokeWordAlignment | None = None
    pitch_summary: KaraokePitchSummary | None = None
    timings: KaraokeTimings | None = None
    stems: KaraokeStems | None = None


class KaraokePrepareRequest(BaseModel):
    """Optional metadata hints, priority & force flag for POST /api/karaoke/{track_id}/prepare."""

    force: bool = False
    priority: int = Field(default=0, ge=0, le=1000)
    artist: str | None = None
    title: str | None = None
    album: str | None = None
    duration_sec: int | None = Field(default=None, ge=0)


class KaraokeBatchStatusRequest(BaseModel):
    """Track IDs to inspect via POST /api/karaoke/status/batch."""

    track_ids: list[str] = Field(default_factory=list, max_length=100)


class KaraokeQueueReorderRequest(BaseModel):
    """Desired pending Karaoke queue order for POST /api/karaoke/queue/reorder."""

    track_ids: list[str] = Field(default_factory=list, max_length=100)


class KaraokeBatchStatusResponse(BaseModel):
    """Batch Karaoke status lookup / queue snapshot payload."""

    items: dict[str, KaraokeStatusResponse] = Field(default_factory=dict)
    active_track_id: str | None = None
    queued_track_ids: list[str] = Field(default_factory=list)


class KaraokeReadyListResponse(BaseModel):
    """Sorted list of track IDs currently cached and ready for Karaoke playback."""

    track_ids: list[str] = Field(default_factory=list)


class KaraokeLibraryEntry(BaseModel):
    """Prepared Karaoke track enriched with canonical Track metadata for the Karaoke Hub."""

    track: Track
    prepared_at: str | None = None
    duration_s: float | None = None
    lyrics_source: str | None = None
    word_alignment: KaraokeWordAlignment | None = None
    pitch_summary: KaraokePitchSummary | None = None
    storage_bytes: int | None = Field(default=None, ge=0)


class KaraokeLibraryResponse(BaseModel):
    """All prepared Karaoke tracks sorted newest prepared_at first."""

    tracks: list[KaraokeLibraryEntry] = Field(default_factory=list)


class KaraokeLyricsWord(BaseModel):
    """Single word timing inside a karaoke lyric line."""

    t: float
    end: float
    text: str


class KaraokeLyricsLine(BaseModel):
    """One timed karaoke lyric line with optional per-word timestamps."""

    t: float
    text: str
    words: list[KaraokeLyricsWord] | None = None


class KaraokeLyricsData(BaseModel):
    """Vocal-stem-aligned lyrics payload served to the karaoke stage."""

    lines: list[KaraokeLyricsLine]
    synced: bool
    source: str | None = None
    ai_generated: bool
    word_alignment: KaraokeWordAlignment | None = None


class KaraokePitchNote(BaseModel):
    """One quantized SingStar target note bar."""

    start: float
    end: float
    midi: int
    midi_float: float
    confidence: float
    golden: bool
    rap: bool | None = None
    text: str | None = None


class KaraokePitchData(BaseModel):
    """Reference vocal F0 contour and SingStar note bars."""

    version: int
    hop_ms: int
    min_midi: int
    max_midi: int
    median_midi: float
    notes: list[KaraokePitchNote]
    contour_midi: list[float | None]


class KaraokePayloadResponse(BaseModel):
    """Complete prepared karaoke bundle (lyrics, pitch track, stems, timings)."""

    track_id: str
    duration_s: float
    prepared_at: str
    lyrics: KaraokeLyricsData
    pitch: KaraokePitchData
    stems: KaraokeStems
    timings: KaraokeTimings
