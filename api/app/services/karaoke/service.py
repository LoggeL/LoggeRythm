"""On-demand Karaoke preparation service: job queue, worker subprocess, cache & DB sync.

The API process never imports heavy ML libraries (torch/roformer/Cohere): all
DSP/ML work runs inside a dedicated subprocess (``python -m app.services.karaoke.worker``)
serialized by a single queue thread and the shared ``compute_gate`` lock.

Disk cache layout under ``{STORAGE_DIR}/karaoke/{track_id}/``:
- ``instrumental.m4a`` (192 kbps AAC-LC, ``+faststart``)
- ``vocals.m4a`` (192 kbps AAC-LC, ``+faststart``)
- ``lyrics.json`` (vocal-stem word-timed lyrics)
- ``pitch.json`` (SingStar reference F0 contour + quantized note bars)
- ``manifest.json`` (version, source_binding, timings, summaries, stems)
"""
from __future__ import annotations

import errno
import json
import logging
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ...config import (
    KARAOKE_SEPARATION_OVERLAP,
    KARAOKE_THREADS,
    KARAOKE_TIMEOUT_SEC,
)
from ...db.models import Like, Play, PlaylistTrack, StoredLyrics, StoredTrack
from ...db.session import SessionLocal
from ...schemas.karaoke import (
    KaraokeBatchStatusResponse,
    KaraokeLibraryEntry,
    KaraokeLibraryResponse,
    KaraokeLyricsData,
    KaraokePayloadResponse,
    KaraokePitchData,
    KaraokePitchSummary,
    KaraokeStage,
    KaraokeStatusResponse,
    KaraokeStemName,
    KaraokeStems,
    KaraokeTimings,
    KaraokeWordAlignment,
)
from ...schemas.track import ArtistRef, Track, load_artists
from .. import storage
from ..concurrency import lyrics_write_lock
from . import KARAOKE_VERSION, bus

logger = logging.getLogger(__name__)

_API_ROOT = Path(__file__).resolve().parents[3]  # .../api
_TRACK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_PROGRESS_STAGES: frozenset[str] = frozenset(
    {"downloading", "separating", "transcribing", "extracting_pitch", "encoding"}
)
_STEM_FILENAMES: dict[KaraokeStemName, str] = {
    "instrumental": "instrumental.m4a",
    "vocals": "vocals.m4a",
}
_STDERR_TAIL_LINES = 40
_CANCEL_WAIT_SEC = 5.0
_MAX_STORED_SOURCE_LEN = 40


class KaraokeError(RuntimeError):
    """Base error for Karaoke preparation and cache access."""


class KaraokeInvalidTrackIdError(ValueError):
    """Raised when a track_id is empty or fails path-safe validation."""


class KaraokeNotReadyError(KaraokeError):
    """Raised when karaoke data is requested before preparation completes."""

    def __init__(self, message: str, *, status: str) -> None:
        super().__init__(message)
        self.status = status


class KaraokeStemNotFoundError(KaraokeError):
    """Raised when a requested stem audio file does not exist."""


class KaraokeCorruptCacheError(KaraokeError):
    """Raised when cached karaoke files on disk are missing or malformed."""


class KaraokePreparationError(KaraokeError):
    """Raised when downloading, running the worker, or persisting output fails."""


@dataclass
class _JobState:
    track_id: str
    user_id: int | None
    force: bool
    artist: str | None
    title: str | None
    album: str | None
    duration_sec: int | None
    status: KaraokeStatusResponse
    priority: int = 0
    queue_seq: int = 0
    cancelled: bool = False
    proc: subprocess.Popen[str] | None = None
    created_at: float = field(default_factory=time.monotonic)


_lock = threading.Lock()
_wake = threading.Condition(_lock)
_jobs: dict[str, _JobState] = {}
_queued_ids: set[str] = set()
_active_track_id: str | None = None
_queue_seq_counter: int = 0
_worker_thread: threading.Thread | None = None
_shutdown_requested = False


def _ordered_queued_ids_locked() -> list[str]:
    """Return pending track IDs sorted by ``(priority, queue_seq)``."""
    return sorted(
        (tid for tid in _queued_ids if tid in _jobs and not _jobs[tid].cancelled),
        key=lambda tid: (_jobs[tid].priority, _jobs[tid].queue_seq),
    )


def _sync_queue_positions_locked(*, publish_changes: bool = True) -> list[str]:
    """Recompute 1-based ``queue_position`` for all queued jobs and optionally publish deltas."""
    ordered = _ordered_queued_ids_locked()
    for pos, tid in enumerate(ordered, start=1):
        job = _jobs[tid]
        if job.status.status == "queued" and job.status.queue_position != pos:
            updated = job.status.model_copy(update={"queue_position": pos})
            job.status = updated
            if publish_changes:
                bus.publish(tid, updated.model_dump(mode="json"))
    return ordered


# --------------------------------------------------------------------------- paths & validation


def validate_track_id(track_id: str) -> str:
    """Validate that ``track_id`` is strictly safe for filenames and URLs."""
    if not isinstance(track_id, str) or not _TRACK_ID_RE.fullmatch(track_id):
        raise KaraokeInvalidTrackIdError(
            f"Ungültige track_id {track_id!r}: erwartet werden 1–64 Zeichen [A-Za-z0-9_-]."
        )
    return track_id


def karaoke_root_dir() -> Path:
    return (Path(storage.storage_dir()) / "karaoke").resolve()


def track_dir(track_id: str, *, create: bool = False) -> Path:
    safe_id = validate_track_id(track_id)
    root = karaoke_root_dir()
    target = (root / safe_id).resolve()
    if target.parent != root:
        raise KaraokeInvalidTrackIdError(f"Ungültiger Karaoke-Pfad für track_id {track_id!r}.")
    if create:
        target.mkdir(parents=True, exist_ok=True)
    return target


def stems_for_track(track_id: str) -> KaraokeStems:
    safe_id = validate_track_id(track_id)
    return KaraokeStems(
        instrumental_url=f"/api/karaoke/{safe_id}/stems/instrumental",
        vocals_url=f"/api/karaoke/{safe_id}/stems/vocals",
    )


def vocal_stem_path(track_id: str) -> str | None:
    """Return the prepared isolated vocal stem path on disk if present and non-empty."""
    try:
        path = track_dir(track_id) / _STEM_FILENAMES["vocals"]
    except KaraokeInvalidTrackIdError:
        return None
    if (path.parent / "manifest.json").is_file():
        manifest = _load_ready_manifest(track_id)
        if manifest is None:
            return None
        path = _resolve_manifest_stem(path.parent, manifest, "vocals")
    if path.is_file() and path.stat().st_size > 0:
        return str(path)
    return None


def _binding(audio_path: str) -> dict[str, int]:
    st = os.stat(audio_path)
    return {"size": st.st_size, "mtime_ns": st.st_mtime_ns}


def _read_json(path: Path, label: str) -> dict[str, Any]:
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise KaraokeCorruptCacheError(f"Karaoke {label} konnte nicht gelesen werden ({path.name}): {exc}") from exc
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise KaraokeCorruptCacheError(f"Karaoke {label} enthält ungültiges JSON ({path.name}): {exc}") from exc
    if not isinstance(parsed, dict):
        raise KaraokeCorruptCacheError(f"Karaoke {label} ({path.name}) muss ein JSON-Objekt sein.")
    return parsed


def _resolve_manifest_stem(base_dir: Path, manifest: dict[str, Any], stem: KaraokeStemName) -> Path:
    stems_map = manifest.get("stems")
    filename = _STEM_FILENAMES[stem]
    if isinstance(stems_map, dict) and isinstance(stems_map.get(stem), str) and stems_map[stem].strip():
        filename = stems_map[stem].strip()
    resolved = (base_dir / filename).resolve()
    if resolved.parent != base_dir.resolve():
        raise KaraokeCorruptCacheError(
            f"Karaoke manifest.json enthält ungültigen Stem-Pfad für {stem!r}: {filename!r}"
        )
    return resolved


def _load_ready_manifest(track_id: str) -> dict[str, Any] | None:
    """Load and validate a cached ``manifest.json``, or return None if absent/stale."""
    base_dir = track_dir(track_id)
    manifest_path = base_dir / "manifest.json"
    if not manifest_path.is_file():
        return None

    manifest = _read_json(manifest_path, "manifest")
    if manifest.get("version") != KARAOKE_VERSION:
        return None

    # The stems belong to the quality they were separated from. Another quality
    # stored later is the same recording and must not discard them.
    stored_paths = storage.existing_audio_paths(track_id)
    stored_binding = manifest.get("source_binding")
    if stored_paths and isinstance(stored_binding, dict):
        if all(stored_binding != _binding(path) for path in stored_paths):
            return None

    # A valid manifest must have every companion artifact present and non-empty.
    required_files = (
        ("lyrics.json", base_dir / "lyrics.json"),
        ("pitch.json", base_dir / "pitch.json"),
        ("instrumental", _resolve_manifest_stem(base_dir, manifest, "instrumental")),
        ("vocals", _resolve_manifest_stem(base_dir, manifest, "vocals")),
    )
    missing: list[str] = []
    for label, path in required_files:
        if not path.is_file() or path.stat().st_size <= 0:
            missing.append(label)
    if missing:
        raise KaraokeCorruptCacheError(
            f"Karaoke-Cache für Track {track_id} ist unvollständig (fehlend oder leer: {', '.join(missing)})."
        )

    return manifest


def _status_from_manifest(track_id: str, manifest: dict[str, Any]) -> KaraokeStatusResponse:
    try:
        word_alignment = (
            KaraokeWordAlignment.model_validate(manifest["word_alignment"])
            if manifest.get("word_alignment") is not None
            else None
        )
        pitch_summary = (
            KaraokePitchSummary.model_validate(manifest["pitch_summary"])
            if manifest.get("pitch_summary") is not None
            else None
        )
        timings = (
            KaraokeTimings.model_validate(manifest["timings"])
            if manifest.get("timings") is not None
            else None
        )
        return KaraokeStatusResponse(
            track_id=track_id,
            status="ready",
            stage="ready",
            progress=1.0,
            stage_progress=1.0,
            detail=None,
            eta_s=None,
            error=None,
            prepared_at=manifest.get("prepared_at"),
            duration_s=manifest.get("duration_s"),
            lyrics_source=manifest.get("lyrics_source"),
            word_alignment=word_alignment,
            pitch_summary=pitch_summary,
            timings=timings,
            stems=stems_for_track(track_id),
        )
    except ValidationError as exc:
        raise KaraokeCorruptCacheError(
            f"Karaoke manifest.json für Track {track_id} ist ungültig: {exc}"
        ) from exc


def _not_prepared_status(track_id: str) -> KaraokeStatusResponse:
    return KaraokeStatusResponse(
        track_id=track_id,
        status="not_prepared",
        stage="idle",
        progress=0.0,
        stage_progress=0.0,
    )


def _clamp_unit(value: Any, *, field_name: str) -> float:
    if isinstance(value, bool):
        raise KaraokePreparationError(f"Worker lieferte ungültigen Wert für {field_name}: {value!r}")
    try:
        num = float(value)
    except (TypeError, ValueError) as exc:
        raise KaraokePreparationError(f"Worker lieferte ungültigen Wert für {field_name}: {value!r}") from exc
    if num != num:  # NaN
        raise KaraokePreparationError(f"Worker lieferte NaN für {field_name}.")
    return max(0.0, min(1.0, num))


# --------------------------------------------------------------------------- public reads


def get_status(track_id: str) -> KaraokeStatusResponse:
    safe_id = validate_track_id(track_id)
    with _lock:
        job = _jobs.get(safe_id)
        if job is not None:
            if job.status.status in ("queued", "preparing", "failed"):
                return job.status
            # If the in-memory state says ready, confirm disk cache wasn't evicted.
            try:
                manifest = _load_ready_manifest(safe_id)
            except KaraokeCorruptCacheError:
                _jobs.pop(safe_id, None)
                raise
            if manifest is not None:
                return _status_from_manifest(safe_id, manifest)
            _jobs.pop(safe_id, None)

    manifest = _load_ready_manifest(safe_id)
    if manifest is not None:
        return _status_from_manifest(safe_id, manifest)
    return _not_prepared_status(safe_id)


def get_batch_status(track_ids: list[str]) -> KaraokeBatchStatusResponse:
    """Return status per requested track ID plus active and ordered queued IDs."""
    validated = [validate_track_id(tid) for tid in track_ids]
    deduped = list(dict.fromkeys(validated))
    items: dict[str, KaraokeStatusResponse] = {}
    for tid in deduped:
        items[tid] = get_status(tid)
    with _lock:
        active_id = _active_track_id
        queued_ids = _ordered_queued_ids_locked()
    return KaraokeBatchStatusResponse(
        items=items,
        active_track_id=active_id,
        queued_track_ids=queued_ids,
    )


_DB_CHUNK_SIZE = 500


def _scan_ready_manifests() -> list[tuple[str, dict[str, Any]]]:
    """Scan ``{storage_dir}/karaoke/*/manifest.json`` for valid ready tracks.

    Active (queued/preparing/failed) jobs are excluded; corrupt or incomplete
    on-disk cache directories are logged loudly and skipped so one broken entry
    cannot take down bulk library or badge queries.
    """
    root = karaoke_root_dir()
    if not root.is_dir():
        return []

    with _lock:
        non_ready_active = {
            tid
            for tid, job in _jobs.items()
            if not job.cancelled and job.status.status in ("queued", "preparing", "failed")
        }

    ready: list[tuple[str, dict[str, Any]]] = []
    for entry in root.iterdir():
        if not entry.is_dir():
            continue
        tid = entry.name
        try:
            validate_track_id(tid)
        except KaraokeInvalidTrackIdError:
            continue
        if tid in non_ready_active:
            continue
        if not (entry / "manifest.json").is_file():
            continue
        try:
            manifest = _load_ready_manifest(tid)
        except KaraokeCorruptCacheError as exc:
            logger.error("Skipping corrupt karaoke cache entry %s during ready scan: %s", tid, exc)
            continue
        if manifest is not None:
            ready.append((tid, manifest))
    return ready


def list_ready_track_ids() -> list[str]:
    """Scan ``{storage_dir}/karaoke/*/manifest.json`` and return sorted valid ready track IDs."""
    return sorted(tid for tid, _ in _scan_ready_manifests())


def _first_non_empty_str(*values: Any) -> str:
    for value in values:
        if isinstance(value, str):
            stripped = value.strip()
            if stripped:
                return stripped
        elif isinstance(value, int) and not isinstance(value, bool):
            return str(value)
    return ""


def _first_positive_int(*values: Any) -> int:
    for value in values:
        if value is None or isinstance(value, bool):
            continue
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(parsed):
            continue
        rounded = int(round(parsed))
        if rounded > 0:
            return rounded
    return 0


def _first_finite_float(*values: Any) -> float | None:
    for value in values:
        if value is None or isinstance(value, bool):
            continue
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(parsed):
            return parsed
    return None


def _prepared_at_sort_key(entry: KaraokeLibraryEntry) -> tuple[int, float, str]:
    raw = entry.prepared_at
    if isinstance(raw, str) and raw.strip():
        text = raw.strip()
        iso = f"{text[:-1]}+00:00" if text.endswith(("Z", "z")) else text
        try:
            dt = datetime.fromisoformat(iso)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return (0, -dt.timestamp(), entry.track.id)
        except ValueError:
            return (1, 0.0, entry.track.id)
    return (2, 0.0, entry.track.id)


def _load_track_metadata_rows(
    db: Session,
    track_ids: list[str],
) -> tuple[
    dict[str, StoredTrack],
    dict[str, Play],
    dict[str, Like],
    dict[str, PlaylistTrack],
]:
    stored_by_id: dict[str, StoredTrack] = {}
    play_by_id: dict[str, Play] = {}
    like_by_id: dict[str, Like] = {}
    playlist_by_id: dict[str, PlaylistTrack] = {}

    for start in range(0, len(track_ids), _DB_CHUNK_SIZE):
        chunk = track_ids[start : start + _DB_CHUNK_SIZE]
        for row in db.scalars(select(StoredTrack).where(StoredTrack.deezer_id.in_(chunk))):
            stored_by_id[row.deezer_id] = row

        latest_play_ids = (
            select(func.max(Play.id))
            .where(Play.deezer_id.in_(chunk))
            .group_by(Play.deezer_id)
        )
        for row in db.scalars(select(Play).where(Play.id.in_(latest_play_ids))):
            play_by_id[row.deezer_id] = row

        latest_like_ids = (
            select(func.max(Like.id))
            .where(Like.deezer_id.in_(chunk))
            .group_by(Like.deezer_id)
        )
        for row in db.scalars(select(Like).where(Like.id.in_(latest_like_ids))):
            like_by_id[row.deezer_id] = row

        latest_pl_ids = (
            select(func.max(PlaylistTrack.id))
            .where(PlaylistTrack.deezer_id.in_(chunk))
            .group_by(PlaylistTrack.deezer_id)
        )
        for row in db.scalars(select(PlaylistTrack).where(PlaylistTrack.id.in_(latest_pl_ids))):
            playlist_by_id[row.deezer_id] = row

    return stored_by_id, play_by_id, like_by_id, playlist_by_id


def _hydrate_library_track(
    track_id: str,
    *,
    stored: StoredTrack | None,
    sidecar: dict[str, Any] | None,
    play: Play | None,
    like: Like | None,
    playlist_track: PlaylistTrack | None,
    manifest_duration_s: float | None,
) -> Track:
    meta = sidecar if isinstance(sidecar, dict) else {}
    title = _first_non_empty_str(
        stored.title if stored is not None else None,
        meta.get("title"),
        play.title if play is not None else None,
        like.title if like is not None else None,
        playlist_track.title if playlist_track is not None else None,
    )
    artist = _first_non_empty_str(
        stored.artist if stored is not None else None,
        meta.get("artist"),
        play.artist if play is not None else None,
        like.artist if like is not None else None,
        playlist_track.artist if playlist_track is not None else None,
    )
    artist_id = _first_non_empty_str(
        meta.get("artist_id"),
        play.artist_id if play is not None else None,
    )

    artists: list[ArtistRef] = []
    fallback_artists: list[ArtistRef] = []
    for raw_artists in (
        play.artists_json if play is not None else None,
        like.artists_json if like is not None else None,
        playlist_track.artists_json if playlist_track is not None else None,
    ):
        parsed = load_artists(raw_artists)
        if not parsed:
            continue
        if not fallback_artists:
            fallback_artists = parsed
        if any(str(ref.id or "").strip() for ref in parsed):
            artists = parsed
            break
    if not artists:
        artists = fallback_artists
    if not artist_id and artists:
        artist_id = _first_non_empty_str(artists[0].id)
    if not artists and artist:
        artists = load_artists(None, fallback_name=artist, fallback_id=artist_id)

    album = _first_non_empty_str(
        stored.album if stored is not None else None,
        meta.get("album"),
        play.album if play is not None else None,
        like.album if like is not None else None,
        playlist_track.album if playlist_track is not None else None,
    )
    album_id = _first_non_empty_str(
        meta.get("album_id"),
        play.album_id if play is not None else None,
        like.album_id if like is not None else None,
        playlist_track.album_id if playlist_track is not None else None,
    )
    cover = _first_non_empty_str(
        stored.cover_url if stored is not None else None,
        meta.get("cover"),
        play.cover_url if play is not None else None,
        like.cover_url if like is not None else None,
        playlist_track.cover_url if playlist_track is not None else None,
    )
    duration_sec = _first_positive_int(
        stored.duration_sec if stored is not None else None,
        meta.get("duration_sec"),
        play.duration_sec if play is not None else None,
        like.duration_sec if like is not None else None,
        playlist_track.duration_sec if playlist_track is not None else None,
        manifest_duration_s,
    )
    isrc = _first_non_empty_str(
        meta.get("isrc"),
        like.isrc if like is not None else None,
        playlist_track.isrc if playlist_track is not None else None,
    )
    loudness_gain_db = _first_finite_float(
        stored.loudness_gain_db if stored is not None else None,
        meta.get("loudness_gain_db"),
        like.loudness_gain_db if like is not None else None,
        playlist_track.loudness_gain_db if playlist_track is not None else None,
    )
    loudness_lufs = _first_finite_float(
        stored.loudness_lufs if stored is not None else None,
        meta.get("loudness_lufs"),
    )
    loudness_peak = _first_finite_float(
        stored.loudness_peak if stored is not None else None,
        meta.get("loudness_peak"),
    )
    bpm = _first_finite_float(
        stored.bpm if stored is not None else None,
        meta.get("bpm"),
    )
    return Track(
        id=track_id,
        title=title,
        artist=artist,
        artist_id=artist_id,
        artists=artists,
        album=album,
        album_id=album_id,
        cover=cover,
        duration_sec=duration_sec,
        isrc=isrc,
        loudness_gain_db=loudness_gain_db,
        loudness_lufs=loudness_lufs,
        loudness_peak=loudness_peak,
        bpm=bpm,
    )


def _track_storage_bytes(track_id: str) -> int:
    """Return total size in bytes of regular files inside ``{storage_dir}/karaoke/{track_id}/``."""
    base_dir = track_dir(track_id)
    try:
        entries = list(base_dir.iterdir())
    except FileNotFoundError:
        return 0
    total = 0
    for entry in entries:
        try:
            if entry.is_file():
                total += entry.stat().st_size
        except FileNotFoundError:
            continue
    return total


def list_library(*, db: Session | None = None) -> KaraokeLibraryResponse:
    """Return all prepared Karaoke tracks enriched with canonical ``Track`` metadata.

    Sorted newest ``prepared_at`` first (deterministic tie-break by ``track.id``).
    """
    ready_manifests = _scan_ready_manifests()
    if not ready_manifests:
        return KaraokeLibraryResponse(tracks=[])

    parsed_manifests: list[
        tuple[
            str,
            str | None,
            float | None,
            str | None,
            KaraokeWordAlignment | None,
            KaraokePitchSummary | None,
        ]
    ] = []
    for tid, manifest in ready_manifests:
        try:
            status_obj = _status_from_manifest(tid, manifest)
        except KaraokeCorruptCacheError as exc:
            logger.error(
                "Skipping karaoke cache entry %s with invalid manifest schema during library scan: %s",
                tid,
                exc,
            )
            continue
        parsed_manifests.append(
            (
                tid,
                status_obj.prepared_at,
                status_obj.duration_s,
                status_obj.lyrics_source,
                status_obj.word_alignment,
                status_obj.pitch_summary,
            )
        )

    if not parsed_manifests:
        return KaraokeLibraryResponse(tracks=[])

    track_ids = [item[0] for item in parsed_manifests]
    if db is not None:
        stored_by_id, play_by_id, like_by_id, playlist_by_id = _load_track_metadata_rows(
            db, track_ids
        )
    else:
        with SessionLocal() as session:
            stored_by_id, play_by_id, like_by_id, playlist_by_id = _load_track_metadata_rows(
                session, track_ids
            )

    entries: list[KaraokeLibraryEntry] = []
    for (
        tid,
        prepared_at,
        duration_s,
        lyrics_source,
        word_alignment,
        pitch_summary,
    ) in parsed_manifests:
        sidecar: dict[str, Any] | None = None
        try:
            sidecar = storage.get_meta(tid)
        except (ValueError, OSError) as exc:
            logger.error(
                "Failed to read sidecar metadata for karaoke track %s during library scan: %s",
                tid,
                exc,
            )

        track = _hydrate_library_track(
            tid,
            stored=stored_by_id.get(tid),
            sidecar=sidecar,
            play=play_by_id.get(tid),
            like=like_by_id.get(tid),
            playlist_track=playlist_by_id.get(tid),
            manifest_duration_s=duration_s,
        )
        entries.append(
            KaraokeLibraryEntry(
                track=track,
                prepared_at=prepared_at,
                duration_s=duration_s,
                lyrics_source=lyrics_source,
                word_alignment=word_alignment,
                pitch_summary=pitch_summary,
                storage_bytes=_track_storage_bytes(tid),
            )
        )

    entries.sort(key=_prepared_at_sort_key)
    return KaraokeLibraryResponse(tracks=entries)


def get_active_snapshot() -> dict[str, Any]:
    """Snapshot of currently preparing + queued jobs and ready IDs for global SSE ``snapshot``."""
    with _lock:
        active_id = _active_track_id
        queued_ids = _ordered_queued_ids_locked()
        items: dict[str, KaraokeStatusResponse] = {}
        if active_id is not None:
            active_job = _jobs.get(active_id)
            if active_job is not None and not active_job.cancelled:
                items[active_id] = active_job.status
        for tid in queued_ids:
            job = _jobs.get(tid)
            if job is not None and not job.cancelled:
                items[tid] = job.status
    base = KaraokeBatchStatusResponse(
        items=items,
        active_track_id=active_id,
        queued_track_ids=queued_ids,
    ).model_dump(mode="json")
    base["ready_track_ids"] = list_ready_track_ids()
    return base


def get_data(track_id: str) -> KaraokePayloadResponse:
    safe_id = validate_track_id(track_id)
    with _lock:
        job = _jobs.get(safe_id)
        if job is not None and job.status.status in ("queued", "preparing"):
            raise KaraokeNotReadyError(
                f"Karaoke-Daten für Track {safe_id} werden noch vorbereitet ({job.status.stage}).",
                status=job.status.status,
            )
        failed_error = job.status.error if job is not None and job.status.status == "failed" else None

    manifest = _load_ready_manifest(safe_id)
    if manifest is None:
        if failed_error is not None:
            raise KaraokeNotReadyError(
                f"Karaoke-Vorbereitung für Track {safe_id} ist fehlgeschlagen: {failed_error}",
                status="failed",
            )
        raise KaraokeNotReadyError(
            f"Track {safe_id} ist noch nicht für Karaoke vorbereitet.",
            status="not_prepared",
        )

    base_dir = track_dir(safe_id)
    raw_lyrics = _read_json(base_dir / "lyrics.json", "lyrics")
    raw_pitch = _read_json(base_dir / "pitch.json", "pitch")

    try:
        lyrics = KaraokeLyricsData.model_validate(raw_lyrics)
        pitch = KaraokePitchData.model_validate(raw_pitch)
        timings = KaraokeTimings.model_validate(manifest.get("timings") or {})
        duration_s = manifest.get("duration_s")
        prepared_at = manifest.get("prepared_at")
        if duration_s is None or not isinstance(prepared_at, str) or not prepared_at.strip():
            raise KaraokeCorruptCacheError(
                f"Karaoke manifest.json für Track {safe_id} fehlen Pflichtfelder duration_s/prepared_at."
            )
        return KaraokePayloadResponse(
            track_id=safe_id,
            duration_s=float(duration_s),
            prepared_at=prepared_at,
            lyrics=lyrics,
            pitch=pitch,
            stems=stems_for_track(safe_id),
            timings=timings,
        )
    except ValidationError as exc:
        raise KaraokeCorruptCacheError(
            f"Karaoke-Artefakte für Track {safe_id} entsprechen nicht dem Schema: {exc}"
        ) from exc


def get_stem_path(track_id: str, stem: KaraokeStemName) -> str:
    safe_id = validate_track_id(track_id)
    if stem not in _STEM_FILENAMES:
        raise ValueError(f"Unbekannter Karaoke-Stem {stem!r}; erwartet 'instrumental' oder 'vocals'.")
    base_dir = track_dir(safe_id)
    manifest_path = base_dir / "manifest.json"
    if manifest_path.is_file():
        manifest = _read_json(manifest_path, "manifest")
        path = _resolve_manifest_stem(base_dir, manifest, stem)
    else:
        path = base_dir / _STEM_FILENAMES[stem]
    if not path.is_file() or path.stat().st_size <= 0:
        raise KaraokeStemNotFoundError(
            f"Karaoke-Stem {stem!r} für Track {safe_id} ist nicht vorhanden."
        )
    return str(path)


# --------------------------------------------------------------------------- DB lyrics upgrade


def _serialize_lyrics_lines(lyrics: KaraokeLyricsData) -> list[dict[str, Any]]:
    serialized: list[dict[str, Any]] = []
    for line in lyrics.lines:
        entry: dict[str, Any] = {"t": round(float(line.t), 3), "text": line.text}
        if line.words is not None:
            entry["words"] = [
                {
                    "t": round(float(word.t), 3),
                    "end": round(float(word.end), 3),
                    "text": word.text,
                }
                for word in line.words
            ]
        serialized.append(entry)
    return serialized


def _normalize_lyrics_source(raw_source: str | None, *, ai_generated: bool) -> str:
    source = (raw_source or "").strip()
    if not source:
        source = "karaoke-vocal-asr" if ai_generated else "karaoke-ref-aligned"
    if not source.startswith("karaoke"):
        source = f"karaoke-{source}"
    return source[:_MAX_STORED_SOURCE_LEN]


def _upgrade_stored_lyrics(track_id: str, lyrics: KaraokeLyricsData) -> None:
    """Persist Karaoke's vocal-stem word-timed lyrics into ``StoredLyrics``."""
    serialized = _serialize_lyrics_lines(lyrics)
    if not lyrics.synced or not serialized:
        return

    lines_json = json.dumps(serialized, ensure_ascii=False)
    source = _normalize_lyrics_source(lyrics.source, ai_generated=lyrics.ai_generated)

    with lyrics_write_lock(track_id), SessionLocal() as db:
        row = db.get(StoredLyrics, track_id)
        if not lyrics.ai_generated:
            if row is None:
                db.add(
                    StoredLyrics(
                        deezer_id=track_id,
                        lines_json=lines_json,
                        synced=True,
                        source=source,
                        ai_generated=False,
                        instrumental=False,
                    )
                )
            else:
                if row.ai_generated:
                    row.whisper_lines_json = row.lines_json
                    row.whisper_source = row.source
                row.lines_json = lines_json
                row.synced = True
                row.source = source
                row.ai_generated = False
                row.instrumental = False
        else:
            existing_has_provider = False
            if row is not None and not row.ai_generated and not row.instrumental:
                existing_lines = json.loads(row.lines_json)
                existing_has_provider = any(line.get("text", "").strip() for line in existing_lines)

            if existing_has_provider and row is not None:
                row.whisper_lines_json = lines_json
                row.whisper_source = source
            elif row is None:
                db.add(
                    StoredLyrics(
                        deezer_id=track_id,
                        lines_json=lines_json,
                        synced=True,
                        source=source,
                        ai_generated=True,
                        instrumental=False,
                    )
                )
            else:
                row.lines_json = lines_json
                row.synced = True
                row.source = source
                row.ai_generated = True
                row.instrumental = False
        db.commit()


# --------------------------------------------------------------------------- subprocess execution


def worker_environment(*, reference_lookup: bool) -> dict[str, str]:
    """Pass the native runtimes and model paths without API or DB credentials."""
    allowed = {
        "HOME", "PATH", "LANG", "TMPDIR", "TMP", "TEMP", "USERPROFILE", "SYSTEMROOT",
        "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "TRANSCRIBE_LIBRARY", "VK_DRIVER_FILES",
        "KARAOKE_ASR_MODEL", "KARAOKE_ASR_BACKEND", "KARAOKE_LYRICS_SEPARATOR",
        "KARAOKE_LYRICS_NCNN",
        "LGR_ASR_DISABLE_VNNI", "LGR_ASR_DISABLE_ATTENTION", "LGR_ASR_DISABLE_CTC",
        "LGR_ASR_DISABLE_CONV", "LGR_ASR_DISABLE_SUBSAMPLE",
        "KARAOKE_SEPARATION_DEVICE", "TORCH_HOME",
        "TURBO_ROFORMER_HOME", "XDG_CACHE_HOME", "PYTORCH_ENABLE_MPS_FALLBACK",
        "CUDA_VISIBLE_DEVICES", "ROCR_VISIBLE_DEVICES", "HIP_VISIBLE_DEVICES",
    }
    if reference_lookup:
        # Full karaoke can ask the provider for a text reference. The
        # local lyrics-only process does no HTTP and needs no proxy.
        allowed.update({
            "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "SSL_CERT_FILE",
            "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "all_proxy", "no_proxy",
        })
    env = {
        k: v
        for k, v in os.environ.items()
        if k in allowed or k.startswith(("PYTHON", "OMP_", "OPENBLAS_", "MKL_", "LC_"))
    }
    env["PYTHONPATH"] = str(_API_ROOT) + (
        os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else ""
    )
    env["PYTHONUNBUFFERED"] = "1"
    env["OPENVINO_TELEMETRY_OPTOUT"] = "1"
    return env


def _spawn_worker(cmd: list[str], env: dict[str, str]) -> subprocess.Popen[str]:
    return subprocess.Popen(
        cmd,
        cwd=str(_API_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )


def _terminate_process(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    try:
        proc.terminate()
    except OSError:
        return
    try:
        proc.wait(timeout=_CANCEL_WAIT_SEC)
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
        except OSError:
            return
        try:
            proc.wait(timeout=_CANCEL_WAIT_SEC)
        except subprocess.TimeoutExpired:
            logger.error("Karaoke worker pid=%s did not exit after SIGKILL", proc.pid)


def _cleanup_partial_files(
    track_id: str,
    *,
    owner_job: _JobState | None = None,
) -> None:
    """Remove ``.part`` files (and orphan incomplete artifacts if no manifest exists).

    Serialized with ``storage.lock_for(track_id)`` so concurrent ``cancel()``,
    exiting worker cleanup, and storage eviction cannot race on directory removal.
    """
    with storage.lock_for(track_id):
        with _lock:
            active = _jobs.get(track_id)
            if (
                active is not None
                and active is not owner_job
                and not active.cancelled
                and active.status.status in ("queued", "preparing")
            ):
                return
        base_dir = track_dir(track_id)
        try:
            entries = list(base_dir.iterdir())
        except FileNotFoundError:
            return
        has_manifest = (base_dir / "manifest.json").is_file()
        for entry in entries:
            if not entry.is_file():
                continue
            if entry.name.endswith(".part") or ".part." in entry.name or not has_manifest:
                try:
                    entry.unlink()
                except FileNotFoundError:
                    continue
        if not has_manifest:
            try:
                base_dir.rmdir()
            except FileNotFoundError:
                return
            except OSError as exc:
                if exc.errno != errno.ENOTEMPTY:
                    raise


def _publish_status_locked(job: _JobState, status: KaraokeStatusResponse) -> None:
    """Update ``job.status`` and publish under ``_lock`` so frame order is monotonic."""
    job.status = status
    bus.publish(job.track_id, status.model_dump(mode="json"))


def _resolve_audio_and_meta(job: _JobState) -> tuple[str, str | None, str | None, str | None, int | None]:
    track_id = job.track_id
    audio_path = storage.existing_audio_path(track_id)
    if audio_path is None:
        if not track_id.isdigit():
            raise KaraokePreparationError(
                f"Audiodatei für Track {track_id!r} ist nicht im lokalen Speicher vorhanden."
            )
        audio_path = storage.materialize(
            track_id,
            requested_by_user_id=job.user_id,
            source="karaoke",
        )

    artist = job.artist
    title = job.title
    album = job.album
    duration_sec = job.duration_sec

    meta = storage.get_meta(track_id)
    if isinstance(meta, dict):
        if not artist and isinstance(meta.get("artist"), str) and meta["artist"].strip():
            artist = meta["artist"].strip()
        if not title and isinstance(meta.get("title"), str) and meta["title"].strip():
            title = meta["title"].strip()
        if not album and isinstance(meta.get("album"), str) and meta["album"].strip():
            album = meta["album"].strip()
        if (duration_sec is None or duration_sec <= 0) and meta.get("duration_sec"):
            try:
                parsed_dur = int(meta["duration_sec"])
                if parsed_dur > 0:
                    duration_sec = parsed_dur
            except (TypeError, ValueError):
                pass

    return audio_path, artist, title, album, duration_sec


def _run_job(job: _JobState) -> None:
    track_id = job.track_id

    def _is_cancelled() -> bool:
        with _lock:
            return job.cancelled or _shutdown_requested

    try:
        with _lock:
            if job.cancelled or _shutdown_requested:
                return
            if job.status.status != "preparing":
                _publish_status_locked(
                    job,
                    KaraokeStatusResponse(
                        track_id=track_id,
                        status="preparing",
                        stage="downloading",
                        progress=0.02,
                        stage_progress=0.0,
                        detail="Audiodatei wird bereitgestellt…",
                        queue_position=None,
                    ),
                )

        audio_path, artist, title, album, duration_sec = _resolve_audio_and_meta(job)
        if _is_cancelled():
            _cleanup_partial_files(track_id)
            return

        out_dir = track_dir(track_id, create=True)
        if job.force:
            manifest_path = out_dir / "manifest.json"
            if manifest_path.is_file():
                manifest_path.unlink()

        cmd: list[str] = [
            sys.executable,
            "-m",
            "app.services.karaoke.worker",
            "--input",
            audio_path,
            "--out-dir",
            str(out_dir),
            "--track-id",
            track_id,
            "--overlap",
            str(KARAOKE_SEPARATION_OVERLAP),
            "--threads",
            str(KARAOKE_THREADS),
            "--storage-dir",
            storage.storage_dir(),
        ]
        if artist:
            cmd.extend(["--artist", artist])
        if title:
            cmd.extend(["--title", title])
        if album:
            cmd.extend(["--album", album])
        if duration_sec is not None and duration_sec > 0:
            cmd.extend(["--duration-sec", str(duration_sec)])

        proc = _spawn_worker(cmd, worker_environment(reference_lookup=True))
        with _lock:
            if job.cancelled or _shutdown_requested:
                job.proc = None
                should_kill = True
            else:
                job.proc = proc
                should_kill = False
        if should_kill:
            _terminate_process(proc)
            _cleanup_partial_files(track_id)
            return

        stderr_tail: deque[str] = deque(maxlen=_STDERR_TAIL_LINES)

        def _drain_stderr() -> None:
            assert proc.stderr is not None
            try:
                for line in proc.stderr:
                    stripped = line.rstrip()
                    if stripped:
                        stderr_tail.append(stripped)
            finally:
                proc.stderr.close()

        stderr_thread = threading.Thread(
            target=_drain_stderr, name=f"karaoke-stderr-{track_id}", daemon=True
        )
        stderr_thread.start()

        timed_out = threading.Event()

        def _on_timeout() -> None:
            timed_out.set()
            _terminate_process(proc)

        watchdog = threading.Timer(float(KARAOKE_TIMEOUT_SEC), _on_timeout)
        watchdog.daemon = True
        watchdog.start()

        worker_error: str | None = None
        completed_manifest: str | None = None

        try:
            assert proc.stdout is not None
            try:
                for raw_line in proc.stdout:
                    line = raw_line.strip()
                    if not line:
                        continue
                    try:
                        event = json.loads(line)
                    except json.JSONDecodeError:
                        logger.warning("Karaoke worker emitted non-JSON stdout for %s: %s", track_id, line[:200])
                        continue
                    if not isinstance(event, dict):
                        logger.warning("Karaoke worker emitted non-object JSON for %s: %r", track_id, event)
                        continue

                    kind = event.get("event")
                    if kind == "progress":
                        raw_stage = event.get("stage")
                        if raw_stage not in _PROGRESS_STAGES:
                            raise KaraokePreparationError(
                                f"Karaoke-Worker meldete unbekannte Phase: {raw_stage!r}"
                            )
                        stage: KaraokeStage = raw_stage  # type: ignore[assignment]
                        progress = _clamp_unit(event.get("progress", 0.0), field_name="progress")
                        stage_progress = _clamp_unit(
                            event.get("stage_progress", 0.0), field_name="stage_progress"
                        )
                        raw_eta = event.get("eta_s")
                        eta_s: float | None = None
                        if raw_eta is not None and not isinstance(raw_eta, bool):
                            parsed_eta = float(raw_eta)
                            if parsed_eta == parsed_eta and parsed_eta >= 0:
                                eta_s = round(parsed_eta, 1)
                        detail = event.get("detail")
                        with _lock:
                            if not job.cancelled and not _shutdown_requested:
                                _publish_status_locked(
                                    job,
                                    KaraokeStatusResponse(
                                        track_id=track_id,
                                        status="preparing",
                                        stage=stage,
                                        progress=progress,
                                        stage_progress=stage_progress,
                                        detail=str(detail) if detail is not None else None,
                                        eta_s=eta_s,
                                    ),
                                )
                    elif kind == "error":
                        msg = event.get("message")
                        worker_error = str(msg).strip() if msg else "Unbekannter Worker-Fehler"
                    elif kind == "complete":
                        mpath = event.get("manifest_path")
                        completed_manifest = str(mpath) if mpath else str(out_dir / "manifest.json")
            finally:
                proc.stdout.close()

            returncode = proc.wait()
        finally:
            watchdog.cancel()
            stderr_thread.join(timeout=5.0)
            with _lock:
                if job.proc is proc:
                    job.proc = None

        if _is_cancelled():
            _cleanup_partial_files(track_id, owner_job=job)
            return

        if timed_out.is_set():
            _cleanup_partial_files(track_id, owner_job=job)
            raise KaraokePreparationError(
                f"Karaoke-Vorbereitung für Track {track_id} nach {KARAOKE_TIMEOUT_SEC}s abgebrochen (Zeitüberschreitung)."
            )

        if returncode != 0:
            _cleanup_partial_files(track_id, owner_job=job)
            parts: list[str] = []
            if worker_error:
                parts.append(worker_error)
            if stderr_tail:
                parts.append(" | ".join(list(stderr_tail)[-12:]))
            detail = " — ".join(parts) if parts else f"Exit-Code {returncode}"
            raise KaraokePreparationError(f"Karaoke-Worker fehlgeschlagen (Exit {returncode}): {detail}")

        if completed_manifest is None:
            _cleanup_partial_files(track_id, owner_job=job)
            raise KaraokePreparationError(
                f"Karaoke-Worker für Track {track_id} beendete ohne Abschluss-Event."
            )

        # Validate every generated file before marking ready and upgrading StoredLyrics.
        manifest = _load_ready_manifest(track_id)
        if manifest is None:
            raise KaraokePreparationError(
                f"Karaoke-Worker meldete Fertigstellung, aber manifest.json für Track {track_id} fehlt oder ist veraltet."
            )
        payload = _validate_artifacts_for_ready(track_id, manifest)
        _upgrade_stored_lyrics(track_id, payload.lyrics)

        ready_status = _status_from_manifest(track_id, manifest)
        with _lock:
            if job.cancelled or _shutdown_requested:
                return
            _publish_status_locked(job, ready_status)
        logger.info("Karaoke preparation complete for track %s (source=%s)", track_id, ready_status.lyrics_source)

    except Exception as exc:  # noqa: BLE001 — surfaced loudly via status + SSE + logs
        if _is_cancelled():
            _cleanup_partial_files(track_id)
            return
        logger.exception("Karaoke preparation failed for track %s", track_id)
        error_text = str(exc) or type(exc).__name__
        failed_status = KaraokeStatusResponse(
            track_id=track_id,
            status="failed",
            stage="failed",
            progress=0.0,
            stage_progress=0.0,
            detail="Vorbereitung fehlgeschlagen",
            error=error_text,
        )
        with _lock:
            if not job.cancelled and not _shutdown_requested and _jobs.get(track_id) is job:
                _publish_status_locked(job, failed_status)


def _validate_artifacts_for_ready(track_id: str, manifest: dict[str, Any]) -> KaraokePayloadResponse:
    base_dir = track_dir(track_id)
    raw_lyrics = _read_json(base_dir / "lyrics.json", "lyrics")
    raw_pitch = _read_json(base_dir / "pitch.json", "pitch")
    try:
        lyrics = KaraokeLyricsData.model_validate(raw_lyrics)
        pitch = KaraokePitchData.model_validate(raw_pitch)
        timings = KaraokeTimings.model_validate(manifest.get("timings") or {})
        duration_s = manifest.get("duration_s")
        prepared_at = manifest.get("prepared_at")
        if duration_s is None or not isinstance(prepared_at, str) or not prepared_at.strip():
            raise KaraokeCorruptCacheError(
                f"Karaoke manifest.json für Track {track_id} fehlen Pflichtfelder duration_s/prepared_at."
            )
        return KaraokePayloadResponse(
            track_id=track_id,
            duration_s=float(duration_s),
            prepared_at=prepared_at,
            lyrics=lyrics,
            pitch=pitch,
            stems=stems_for_track(track_id),
            timings=timings,
        )
    except ValidationError as exc:
        raise KaraokeCorruptCacheError(
            f"Karaoke-Artefakte für Track {track_id} entsprechen nicht dem Schema: {exc}"
        ) from exc


def _worker_loop() -> None:
    global _active_track_id
    while True:
        with _wake:
            while not _queued_ids and not _shutdown_requested:
                _wake.wait()
            if _shutdown_requested:
                return
            ordered = _ordered_queued_ids_locked()
            if not ordered:
                _queued_ids.clear()
                continue
            track_id = ordered[0]
            _queued_ids.discard(track_id)
            job = _jobs.get(track_id)
            if job is None or job.cancelled:
                _sync_queue_positions_locked(publish_changes=True)
                continue
            _active_track_id = track_id
            _publish_status_locked(
                job,
                KaraokeStatusResponse(
                    track_id=track_id,
                    status="preparing",
                    stage="downloading",
                    progress=0.02,
                    stage_progress=0.0,
                    detail="Audiodatei wird bereitgestellt…",
                    queue_position=None,
                ),
            )
            _sync_queue_positions_locked(publish_changes=True)
        try:
            _run_job(job)
        finally:
            with _lock:
                if _active_track_id == track_id:
                    _active_track_id = None


# --------------------------------------------------------------------------- public mutations


def prepare(
    track_id: str,
    *,
    user_id: int | None = None,
    force: bool = False,
    priority: int = 0,
    artist: str | None = None,
    title: str | None = None,
    album: str | None = None,
    duration_sec: int | None = None,
) -> KaraokeStatusResponse:
    global _worker_thread, _queue_seq_counter
    safe_id = validate_track_id(track_id)
    if priority < 0 or priority > 1000:
        raise ValueError(f"Ungültige Priorität {priority!r}; erwartet 0..1000.")

    clean_artist = artist.strip() if isinstance(artist, str) and artist.strip() else None
    clean_title = title.strip() if isinstance(title, str) and title.strip() else None
    clean_album = album.strip() if isinstance(album, str) and album.strip() else None

    with _wake:
        if _shutdown_requested:
            raise KaraokePreparationError("Karaoke wird gerade beendet.")
        existing = _jobs.get(safe_id)
        if existing is not None and not existing.cancelled and existing.status.status in ("queued", "preparing"):
            if existing.status.status == "queued":
                if clean_artist and not existing.artist:
                    existing.artist = clean_artist
                if clean_title and not existing.title:
                    existing.title = clean_title
                if clean_album and not existing.album:
                    existing.album = clean_album
                if duration_sec is not None and duration_sec > 0 and not existing.duration_sec:
                    existing.duration_sec = duration_sec
                promoted = min(existing.priority, priority)
                if promoted != existing.priority:
                    existing.priority = promoted
                    _sync_queue_positions_locked(publish_changes=True)
            return existing.status

        if not force:
            manifest = _load_ready_manifest(safe_id)
            if manifest is not None:
                _jobs.pop(safe_id, None)
                return _status_from_manifest(safe_id, manifest)

        # A failed Thread.start() must not publish an unserviceable queued
        # status. The new worker waits for this same lock before taking work.
        if _worker_thread is None or not _worker_thread.is_alive():
            worker = threading.Thread(target=_worker_loop, name="karaoke-worker", daemon=True)
            worker.start()
            _worker_thread = worker

        _queue_seq_counter += 1
        seq_no = _queue_seq_counter
        queued_status = KaraokeStatusResponse(
            track_id=safe_id,
            status="queued",
            stage="idle",
            progress=0.0,
            stage_progress=0.0,
            detail="In der Warteschlange…",
            queue_position=None,
        )
        job = _JobState(
            track_id=safe_id,
            user_id=user_id,
            force=force,
            artist=clean_artist,
            title=clean_title,
            album=clean_album,
            duration_sec=duration_sec,
            status=queued_status,
            priority=priority,
            queue_seq=seq_no,
        )
        _jobs[safe_id] = job
        _queued_ids.add(safe_id)
        ordered = _ordered_queued_ids_locked()
        pos = ordered.index(safe_id) + 1
        job.status = queued_status.model_copy(update={"queue_position": pos})
        bus.publish(safe_id, job.status.model_dump(mode="json"))
        _sync_queue_positions_locked(publish_changes=True)

        _wake.notify()
        return job.status


def reorder_queue(ordered_track_ids: list[str]) -> KaraokeBatchStatusResponse:
    """Re-prioritize currently queued jobs to match ``ordered_track_ids``.

    Interactive jobs (``priority == 0``) remain ahead of queued items; matching
    queued jobs get priorities ``1..N`` in the given order, and any unlisted
    queued jobs follow in their previous relative order.
    """
    validated = [validate_track_id(tid) for tid in ordered_track_ids]
    deduped = list(dict.fromkeys(validated))

    with _wake:
        current_ordered = _ordered_queued_ids_locked()
        in_requested = set(deduped)
        next_priority = 1
        for tid in deduped:
            job = _jobs.get(tid)
            if job is not None and tid in _queued_ids and not job.cancelled and job.priority > 0:
                job.priority = next_priority
                next_priority += 1
        for tid in current_ordered:
            if tid in in_requested:
                continue
            job = _jobs.get(tid)
            if job is not None and tid in _queued_ids and not job.cancelled and job.priority > 0:
                job.priority = next_priority
                next_priority += 1
        _sync_queue_positions_locked(publish_changes=True)

    return get_batch_status(deduped)


def _cancel_job(safe_id: str) -> None:
    """Remove any queued/active/failed job state for ``safe_id`` and terminate its worker."""
    global _active_track_id
    proc: subprocess.Popen[str] | None = None

    with _wake:
        _queued_ids.discard(safe_id)
        if _active_track_id == safe_id:
            _active_track_id = None
        job = _jobs.pop(safe_id, None)
        if job is not None:
            job.cancelled = True
            proc = job.proc
            job.proc = None
        _sync_queue_positions_locked(publish_changes=True)

    if proc is not None:
        _terminate_process(proc)


def cancel(track_id: str) -> KaraokeStatusResponse:
    safe_id = validate_track_id(track_id)
    _cancel_job(safe_id)
    _cleanup_partial_files(safe_id)
    status = _not_prepared_status(safe_id)
    bus.publish(safe_id, status.model_dump(mode="json"))
    return status


def delete_prepared(track_id: str) -> KaraokeStatusResponse:
    """Cancel any active/queued job and delete the entire prepared cache directory for ``track_id``."""
    safe_id = validate_track_id(track_id)
    _cancel_job(safe_id)

    with storage.lock_for(safe_id):
        # Re-cancel in case a new job was submitted while waiting for the lock.
        _cancel_job(safe_id)
        base_dir = track_dir(safe_id)
        try:
            shutil.rmtree(base_dir)
        except FileNotFoundError:
            pass

    status = _not_prepared_status(safe_id)
    bus.publish(safe_id, status.model_dump(mode="json"))
    return status


def startup() -> None:
    """Reopen the scheduler for a new application lifespan."""
    global _shutdown_requested
    with _wake:
        if _worker_thread is not None and _worker_thread.is_alive():
            raise RuntimeError("The previous karaoke worker has not stopped")
        _shutdown_requested = False


def shutdown() -> None:
    """Stop the queue worker and terminate any in-flight karaoke subprocesses."""
    global _shutdown_requested, _worker_thread, _active_track_id
    procs: list[subprocess.Popen[str]] = []
    with _wake:
        _shutdown_requested = True
        _queued_ids.clear()
        _active_track_id = None
        for job in _jobs.values():
            job.cancelled = True
            if job.proc is not None:
                procs.append(job.proc)
                job.proc = None
        _jobs.clear()
        worker = _worker_thread
        _wake.notify_all()

    for proc in procs:
        _terminate_process(proc)
    if worker is not None and worker.is_alive():
        worker.join(timeout=5.0)
    with _wake:
        if worker is None or not worker.is_alive():
            _worker_thread = None


def reset_state_for_tests() -> None:
    """Reset in-memory scheduler state cleanly between test cases."""
    global _shutdown_requested, _queue_seq_counter
    shutdown()
    with _wake:
        _shutdown_requested = False
        _queue_seq_counter = 0
