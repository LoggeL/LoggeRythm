"""Track storage with a play-based retention window.

Each Deezer track is downloaded + decrypted exactly once via MelodAI's deezer.py
and stored on disk. A StoredTrack DB row mirrors each file and carries a
``last_accessed`` timestamp that is bumped on every play. A periodic cleanup
evicts tracks not played within ``STORAGE_RETENTION_DAYS`` days, except tracks
that any user has liked or put into a playlist.

Correctness guarantees:
- one in-flight download per (id, quality) (``_downloads``), shared by every
  caller
- per-track lock -> sidecar writes, publishing a finished download and eviction
  serialize; the transfer itself runs outside it, so one quality can be played
  while another one downloads
- a track with a download in flight is not evicted
- atomic rename (.part -> final) -> the stored file is never half-written

A cache miss on ``open_stream`` does not wait for the whole download: the
growing ``.part`` file is streamed while Deezer delivers it (``Download``).
Its final size is known before the first audio byte, so clients still get an
exact Content-Length and can seek.
"""
import glob
import json
import logging
import math
import os
import stat
import threading
from collections.abc import Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from sqlalchemy import exists, select, update

from ..config import STORAGE_RETENTION_DAYS
from ..db.models import Like, PartyTrack, PlaylistTrack, StoredTrack, TrackRequest
from ..db.session import SessionLocal
from . import audio_analysis, deezer
from .loudness import gain_db_for_lufs
from .singleflight_cache import SingleFlightTtlCache

logger = logging.getLogger(__name__)

VALID_QUALITIES = ("lossless", "high", "saver")
_QUALITY_TO_DEEZER_FORMAT = {
    "lossless": "FLAC",
    "high": "MP3_320",
    "saver": "MP3_128",
}
_QUALITY_RANK = {
    "saver": 1,
    "high": 2,
    "lossless": 3,
}


def _quality_rank_for_path(path: str) -> int:
    lower = (path or "").lower()
    if lower.endswith(".flac"):
        return _QUALITY_RANK["lossless"]
    if lower.endswith(".saver.mp3"):
        return _QUALITY_RANK["saver"]
    return _QUALITY_RANK["high"]

VALID_REQUEST_SOURCES = frozenset(
    {
        "stream",
        "preload",
        "playlist_export",
        "party_preload",
        "radar_preload",
        "lyrics_ai",
        "karaoke",
    }
)
# Browsers often issue a byte-0 probe (e.g. bytes=0-1) immediately followed by
# bytes=0- when starting playback; deduplicate cache-hit stream logs in this window.
_STREAM_HIT_DEDUP_SEC = 30

_locks_guard = threading.Lock()
_locks: dict[str, threading.Lock] = {}

_preload_lock = threading.Lock()
_preload_inflight: set[str] = set()
_preload_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="track-preload")

# Set once when the periodic cleanup daemon dies, so admins see that automatic
# eviction has stopped until the next restart (the thread does not retry).
_daemon_failure_guard = threading.Lock()
_daemon_failure: tuple[datetime, str] | None = None


def record_cleanup_daemon_failure(exc: BaseException) -> None:
    """Remember why the periodic cleanup daemon stopped."""
    global _daemon_failure
    with _daemon_failure_guard:
        _daemon_failure = (_now(), f"{type(exc).__name__}: {exc}")


def clear_cleanup_daemon_failure() -> None:
    """A new lifespan starts a new cleanup worker."""
    global _daemon_failure
    with _daemon_failure_guard:
        _daemon_failure = None


def cleanup_daemon_failure() -> tuple[datetime, str] | None:
    """When and why the periodic cleanup daemon stopped, or None if running."""
    with _daemon_failure_guard:
        return _daemon_failure


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _validate_request_source(source: str | None) -> None:
    if source is not None and source not in VALID_REQUEST_SOURCES:
        raise ValueError(
            f"Unsupported track request source {source!r}; expected one of "
            f"{sorted(VALID_REQUEST_SOURCES)}"
        )


def _record_track_request(
    db,
    *,
    user_id: int | None,
    deezer_id: str,
    source: str,
    materialized: bool,
    size_bytes: int,
    title: str,
    artist: str,
    cover_url: str | None,
    now: datetime,
) -> None:
    _validate_request_source(source)
    if source == "stream" and not materialized:
        cutoff = now - timedelta(seconds=_STREAM_HIT_DEDUP_SEC)
        user_filter = (
            TrackRequest.user_id.is_(None)
            if user_id is None
            else TrackRequest.user_id == user_id
        )
        recent = db.scalar(
            select(TrackRequest.id)
            .where(
                user_filter,
                TrackRequest.deezer_id == deezer_id,
                TrackRequest.source == "stream",
                TrackRequest.requested_at >= cutoff,
            )
            .limit(1)
        )
        if recent is not None:
            return
    db.add(
        TrackRequest(
            user_id=user_id,
            deezer_id=deezer_id,
            source=source,
            materialized=materialized,
            size_bytes=size_bytes,
            title=title,
            artist=artist,
            cover_url=cover_url or None,
            requested_at=now,
        )
    )


def _deezer_loudness(song: dict) -> tuple[float | None, float | None]:
    """Return ``(lufs, gain_db)`` from Deezer's ``GAIN`` (integrated loudness)."""
    lufs = _optional_float(song.get("GAIN"))
    return lufs, (None if lufs is None else gain_db_for_lufs(lufs))


def _optional_float(value: object) -> float | None:
    if value in (None, ""):
        return None
    try:
        parsed = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _looks_like_real_audio(path: str, size: int) -> bool:
    if size < 1024:
        return False
    with open(path, "rb") as fh:
        head = fh.read(4)
    if head[:3] == b"ID3" or head[:4] == b"fLaC":
        return True
    return len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0


def looks_like_mp3(path: str) -> bool:
    with open(path, "rb") as fh:
        head = fh.read(4)
    if head[:3] == b"ID3":
        return True
    return len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0


def media_type_for_path(path: str) -> str:
    """Return authoritative audio MIME type by inspecting file header bytes."""
    with open(path, "rb") as fh:
        head = fh.read(12)
    if head[:4] == b"fLaC":
        return "audio/flac"
    if len(head) >= 8 and head[4:8] == b"ftyp":
        return "audio/mp4"
    lower = path.lower()
    if lower.endswith(".flac"):
        return "audio/flac"
    if lower.endswith((".m4a", ".mp4")):
        return "audio/mp4"
    return "audio/mpeg"


def validate_quality(quality: str) -> str:
    if quality not in VALID_QUALITIES:
        raise ValueError(
            f"Unsupported audio quality {quality!r}; expected one of {VALID_QUALITIES}"
        )
    return quality


def is_track_id(value: object) -> bool:
    """Track IDs used for storage and filenames fit the 32-character DB key."""
    return isinstance(value, str) and 0 < len(value) <= 32 and value.isascii() and value.isdecimal()


def _require_track_id(value: str) -> None:
    if not is_track_id(value):
        raise ValueError("A stored track needs a numeric Deezer ID (1-32 digits)")


def path_for_quality(deezer_id: str, quality: str = "high") -> str:
    validate_quality(quality)
    _require_track_id(deezer_id)
    if quality == "lossless":
        return os.path.join(_storage_dir(), f"{deezer_id}.flac")
    suffix = "saver.mp3" if quality == "saver" else "mp3"
    return os.path.join(_storage_dir(), f"{deezer_id}.{suffix}")


def _file_size(path: str) -> int | None:
    try:
        info = os.stat(path)
    except FileNotFoundError:
        return None
    return info.st_size if stat.S_ISREG(info.st_mode) and info.st_size > 0 else None


def _cached_files(deezer_id: str) -> Iterator[tuple[str, int]]:
    for quality in VALID_QUALITIES:
        path = path_for_quality(deezer_id, quality)
        size = _file_size(path)
        if size is not None:
            yield path, size


def cached_size(deezer_id: str) -> int | None:
    """Size of the highest available quality, independent of the DB index."""
    return next((size for _, size in _cached_files(deezer_id)), None)


def existing_audio_paths(deezer_id: str) -> list[str]:
    """Every stored audio file of ``deezer_id``, best quality first."""
    return [path for path, _ in _cached_files(deezer_id)]


def existing_audio_path(deezer_id: str) -> str | None:
    """Return any cached audio path on disk for ``deezer_id``, preferring best quality."""
    return next((path for path, _ in _cached_files(deezer_id)), None)


def _upsert_record(
    deezer_id: str,
    song: dict,
    final: str,
    *,
    requested_by_user_id: int | None = None,
    request_source: str | None = None,
    audio_format: str = "mp3",
    quality: str = "high",
) -> None:
    """Create/refresh the StoredTrack DB row for a freshly stored file."""
    _validate_request_source(request_source)
    lufs, gain_db = _deezer_loudness(song)
    raw_bpm = _optional_float(song.get("BPM"))
    bpm = round(raw_bpm, 2) if raw_bpm is not None and raw_bpm > 0 else None
    try:
        now = _now()
        with SessionLocal() as db:
            row = db.get(StoredTrack, deezer_id)
            cover = (
                f"https://e-cdns-images.dzcdn.net/images/cover/{song['ALB_PICTURE']}/500x500.jpg"
                if song.get("ALB_PICTURE")
                else ""
            )
            title = song.get("SNG_TITLE", "") or ""
            artist = song.get("ART_NAME", "") or ""
            size = os.path.getsize(final)
            if row is None:
                db.add(
                    StoredTrack(
                        deezer_id=deezer_id,
                        file_path=final,
                        title=title,
                        artist=artist,
                        album=song.get("ALB_TITLE", "") or "",
                        cover_url=cover or None,
                        duration_sec=int(song.get("DURATION", 0) or 0),
                        size_bytes=size,
                        status="ready",
                        audio_format=audio_format,
                        loudness_gain_db=gain_db,
                        loudness_lufs=lufs,
                        bpm=bpm,
                        requested_by_user_id=requested_by_user_id,
                        request_source=request_source,
                        last_accessed=now,
                    )
                )
            else:
                incoming_rank = _QUALITY_RANK.get(quality, _QUALITY_RANK["high"])
                existing_rank = _quality_rank_for_path(row.file_path)
                if not os.path.exists(row.file_path) or incoming_rank >= existing_rank:
                    row.file_path = final
                    row.size_bytes = size
                    row.audio_format = audio_format
                row.last_accessed = now
                if gain_db is not None and row.loudness_gain_db is None:
                    row.loudness_gain_db = gain_db
                    row.loudness_lufs = lufs
                if bpm is not None and row.bpm is None:
                    row.bpm = bpm
                if row.requested_by_user_id is None and requested_by_user_id is not None:
                    row.requested_by_user_id = requested_by_user_id
                    row.request_source = request_source
            if gain_db is not None:
                db.execute(
                    update(Like)
                    .where(Like.deezer_id == deezer_id, Like.loudness_gain_db.is_(None))
                    .values(loudness_gain_db=gain_db)
                )
                db.execute(
                    update(PlaylistTrack)
                    .where(
                        PlaylistTrack.deezer_id == deezer_id,
                        PlaylistTrack.loudness_gain_db.is_(None),
                    )
                    .values(loudness_gain_db=gain_db)
                )
                db.execute(
                    update(PartyTrack)
                    .where(
                        PartyTrack.deezer_id == deezer_id,
                        PartyTrack.loudness_gain_db.is_(None),
                    )
                    .values(loudness_gain_db=gain_db)
                )
            if request_source is not None:
                _record_track_request(
                    db,
                    user_id=requested_by_user_id,
                    deezer_id=deezer_id,
                    source=request_source,
                    materialized=True,
                    size_bytes=size,
                    title=title,
                    artist=artist,
                    cover_url=cover or None,
                    now=now,
                )
            db.commit()
    except Exception as exc:
        raise RuntimeError(
            f"Could not record stored track {deezer_id}: {exc}"
        ) from exc


def _row_from_disk(deezer_id: str, when: datetime) -> StoredTrack | None:
    """Build a StoredTrack from the best on-disk audio variant + sidecar."""
    final = existing_audio_path(deezer_id)
    if final is None:
        return None
    meta = get_meta(deezer_id) or {}
    audio_format = "flac" if media_type_for_path(final) == "audio/flac" else "mp3"
    gain_db = _optional_float(meta.get("loudness_gain_db"))
    lufs = _optional_float(meta.get("loudness_lufs"))
    if lufs is not None:
        # One rule for every source: the gain follows the integrated loudness.
        # Re-downloads before 2026-11-30 could leave a measured LUFS next to
        # Deezer's raw GAIN in the gain field.
        gain_db = gain_db_for_lufs(lufs)
    elif gain_db is not None:
        # Sidecars written before 2026-11-30 stored Deezer's GAIN — which is
        # integrated loudness, not a gain — under loudness_gain_db. Every
        # writer since stores both fields together.
        lufs, gain_db = gain_db, gain_db_for_lufs(gain_db)
    return StoredTrack(
        deezer_id=deezer_id,
        file_path=final,
        title=meta.get("title", "") or "",
        artist=meta.get("artist", "") or "",
        album=meta.get("album", "") or "",
        cover_url=meta.get("cover") or None,
        duration_sec=int(meta.get("duration_sec", 0) or 0),
        size_bytes=os.path.getsize(final),
        status="ready",
        audio_format=audio_format,
        loudness_gain_db=gain_db,
        loudness_lufs=lufs,
        loudness_peak=_optional_float(meta.get("loudness_peak")),
        bpm=_optional_float(meta.get("bpm")),
        last_accessed=when,
    )


def _touch_record(
    deezer_id: str,
    *,
    requested_by_user_id: int | None = None,
    request_source: str | None = None,
    record_request: bool = True,
) -> None:
    """Update retention while the caller holds this track's lock."""
    _validate_request_source(request_source)
    try:
        now = _now()
        with SessionLocal() as db:
            row = db.get(StoredTrack, deezer_id)
            if row is not None:
                row.last_accessed = now
            else:
                new = _row_from_disk(deezer_id, now)
                if new is None:
                    raise FileNotFoundError(
                        f"Stored audio for track {deezer_id} is missing"
                    )
                db.add(new)
                row = new
            if request_source is not None and record_request:
                _record_track_request(
                    db,
                    user_id=requested_by_user_id,
                    deezer_id=deezer_id,
                    source=request_source,
                    materialized=False,
                    size_bytes=row.size_bytes,
                    title=row.title,
                    artist=row.artist,
                    cover_url=row.cover_url,
                    now=now,
                )
            db.commit()
    except Exception as exc:
        raise RuntimeError(
            f"Could not reset retention for stored track {deezer_id}: {exc}"
        ) from exc


def touch(deezer_id: str) -> None:
    """Mark a stored track as played now; backfill a DB row if missing."""
    with _lock_for(deezer_id):
        _touch_record(deezer_id)


def _deezer_id_from_audio_filename(fname: str) -> str | None:
    """Extract numeric Deezer ID from a stored audio variant filename, or None."""
    if fname.endswith(".saver.mp3"):
        stem = fname[:-10]
    elif fname.endswith(".mp3"):
        stem = fname[:-4]
    elif fname.endswith(".flac"):
        stem = fname[:-5]
    else:
        return None
    return stem if is_track_id(stem) else None


def reconcile() -> int:
    """Ensure every stored audio track (.mp3/.saver.mp3/.flac) has a DB row.

    One-time backfill for files materialized before DB tracking existed.
    """
    created = 0
    d = _storage_dir()
    by_id_mtime: dict[str, float] = {}
    for fname in os.listdir(d):
        did = _deezer_id_from_audio_filename(fname)
        if did is None:
            continue
        mtime_ts = os.path.getmtime(os.path.join(d, fname))
        prev = by_id_mtime.get(did)
        if prev is None or mtime_ts > prev:
            by_id_mtime[did] = mtime_ts

    with SessionLocal() as db:
        existing = {r.deezer_id for r in db.query(StoredTrack.deezer_id).all()}
        for did, mtime_ts in by_id_mtime.items():
            if did in existing:
                continue
            mtime = datetime.fromtimestamp(mtime_ts, tz=timezone.utc)
            new = _row_from_disk(did, mtime)
            if new is not None:
                db.add(new)
                created += 1
        db.commit()
    return created


def _lock_for(deezer_id: str) -> threading.Lock:
    with _locks_guard:
        lock = _locks.get(deezer_id)
        if lock is None:
            lock = threading.Lock()
            _locks[deezer_id] = lock
        return lock


def lock_for(deezer_id: str) -> threading.Lock:
    """Public per-track lock serializing audio variants, sidecar writes, and eviction."""
    return _lock_for(deezer_id)


def _storage_dir() -> str:
    d = os.getenv("STORAGE_DIR", "storage")
    os.makedirs(d, exist_ok=True)
    return d


def storage_dir() -> str:
    """Return the active storage directory (creating it if needed)."""
    return _storage_dir()


def path_for(deezer_id: str) -> str:
    return path_for_quality(deezer_id)


def meta_path_for(deezer_id: str) -> str:
    _require_track_id(deezer_id)
    return os.path.join(_storage_dir(), f"{deezer_id}.json")


def is_ready(deezer_id: str, quality: str | None = None) -> bool:
    if quality is not None:
        return _file_size(path_for_quality(deezer_id, quality)) is not None
    return existing_audio_path(deezer_id) is not None


def cached_ids() -> list[str]:
    """All track ids currently stored on the server (ready to stream without
    re-fetching from Deezer)."""
    with SessionLocal() as db:
        rows = db.query(StoredTrack.deezer_id).filter(
            StoredTrack.status == "ready"
        ).all()
        return [r[0] for r in rows]


def get_meta(deezer_id: str) -> dict | None:
    p = meta_path_for(deezer_id)
    if not os.path.exists(p):
        return None
    with open(p, "r", encoding="utf-8") as f:
        try:
            meta = json.load(f)
        except json.JSONDecodeError as exc:
            raise ValueError(
                f"Invalid metadata JSON for stored track {deezer_id}: {exc}"
            ) from exc
    if not isinstance(meta, dict):
        raise ValueError(
            f"Metadata for stored track {deezer_id} must be a JSON object"
        )
    return meta


class StreamInterrupted(RuntimeError):
    """A download being streamed failed or restarted with different bytes."""


class _Attempt:
    """One CDN fetch of a track into the ``.part`` file.

    ``fd`` is a read-only descriptor on the file's inode, taken when the
    attempt started. It stays valid when the file is renamed to its final path
    or removed after a failure. Readers duplicate it, so the download closes
    its own copy as soon as the attempt ends.
    """

    __slots__ = ("fd", "total", "written", "media_type", "dead")

    def __init__(self, fd: int, total: int, written: int, media_type: str) -> None:
        self.fd: int | None = fd
        self.total = total
        self.written = written
        self.media_type = media_type
        self.dead = False

    def close(self) -> None:
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None


class Download:
    """A track download in flight, readable while it grows.

    The writer (``deezer.download_song``) reports each attempt; readers block
    until the bytes they need are flushed. A retry truncates the same file
    with possibly different audio (another format), so it kills the previous
    attempt and every reader of it fails instead of mixing two encodings.
    """

    def __init__(self, deezer_id: str, quality: str) -> None:
        self.deezer_id = deezer_id
        self.quality = quality
        self._cond = threading.Condition()
        self._attempt: _Attempt | None = None
        self._path: str | None = None
        self._error: BaseException | None = None
        # Request bookkeeping of listeners that joined while it downloaded.
        self._deferred: list[dict] = []

    # -- writer side (called from the downloading thread) --------------------

    def begin_attempt(self) -> None:
        with self._cond:
            if self._attempt is not None:
                self._attempt.dead = True
                self._attempt.close()
                self._attempt = None
            self._cond.notify_all()

    def started(self, path: str, total: int, written: int, fmt: str) -> None:
        if not 0 <= written < total:
            raise ValueError(
                f"Download of track {self.deezer_id} reported {written} of {total} bytes"
            )
        media_type = "audio/flac" if fmt.upper() == "FLAC" else "audio/mpeg"
        fd = os.open(path, os.O_RDONLY)
        with self._cond:
            if self._attempt is not None:
                os.close(fd)
                raise RuntimeError(
                    f"Download of track {self.deezer_id} started twice without a new attempt"
                )
            self._attempt = _Attempt(fd, total, written, media_type)
            self._cond.notify_all()

    def wrote(self, written: int) -> None:
        with self._cond:
            attempt = self._attempt
            if attempt is None:
                raise RuntimeError(
                    f"Download of track {self.deezer_id} wrote bytes before it started"
                )
            if not attempt.written <= written <= attempt.total:
                raise ValueError(
                    f"Download of track {self.deezer_id} reported {written} bytes after "
                    f"{attempt.written} of {attempt.total}"
                )
            attempt.written = written
            self._cond.notify_all()

    def _finish(self, path: str) -> list[dict]:
        """Publish the stored path; returns the deferred request bookkeeping."""
        with self._cond:
            attempt = self._attempt
            if attempt is not None:
                if attempt.written != attempt.total:
                    raise RuntimeError(
                        f"Download of track {self.deezer_id} finished with "
                        f"{attempt.written} of {attempt.total} bytes"
                    )
                # Readers that have not opened it yet use the stored path.
                attempt.close()
            self._path = path
            deferred, self._deferred = self._deferred, []
            self._cond.notify_all()
            return deferred

    def _fail(self, exc: BaseException) -> None:
        with self._cond:
            self._error = exc
            self._deferred = []
            if self._attempt is not None:
                self._attempt.dead = True
                self._attempt.close()
            self._cond.notify_all()

    # -- reader side ---------------------------------------------------------

    def defer_request(self, request: dict) -> bool:
        """Record ``request`` once the track is stored. False if the download
        already ended (the caller handles the stored file itself)."""
        with self._cond:
            if self._path is not None or self._error is not None:
                return False
            self._deferred.append(request)
            return True

    def wait_complete(self) -> str:
        """Block until the track is stored; returns its path or re-raises."""
        with self._cond:
            while self._path is None and self._error is None:
                self._cond.wait()
            if self._error is not None:
                raise self._error
            return self._path

    def wait_streamable(self) -> "str | StreamingTrack":
        """Block until the bytes can be served: the stored path once complete,
        otherwise the growing attempt as soon as its final size is known."""
        with self._cond:
            while True:
                if self._error is not None:
                    raise self._error
                if self._path is not None:
                    return self._path
                attempt = self._attempt
                if attempt is not None and not attempt.dead:
                    return StreamingTrack(self, attempt)
                self._cond.wait()

    def _check_alive(self, attempt: _Attempt) -> None:
        if not attempt.dead:
            return
        if self._error is not None:
            raise StreamInterrupted(
                f"Download of track {self.deezer_id} failed while streaming: {self._error}"
            ) from self._error
        raise StreamInterrupted(
            f"Download of track {self.deezer_id} restarted while streaming; "
            "the bytes already sent belong to the abandoned attempt"
        )

    def _open_reader(self, attempt: _Attempt):
        """A private unbuffered handle on the attempt's bytes."""
        with self._cond:
            self._check_alive(attempt)
            if attempt.fd is not None:
                return os.fdopen(os.dup(attempt.fd), "rb", buffering=0)
            if self._path is None:
                raise RuntimeError(
                    f"Download of track {self.deezer_id} closed a live attempt "
                    "without storing it"
                )
            # Finished: the attempt's inode is the stored file now.
            return open(self._path, "rb", buffering=0)


class StreamingTrack:
    """A reader's view of one download attempt with a known final size."""

    def __init__(self, download: Download, attempt: _Attempt) -> None:
        self._download = download
        self._attempt = attempt

    @property
    def size(self) -> int:
        return self._attempt.total

    @property
    def media_type(self) -> str:
        return self._attempt.media_type

    def iter_range(self, start: int, end: int, chunk: int) -> Iterator[bytes]:
        """Yield bytes ``start..end`` (inclusive), waiting for each to arrive.

        Raises ``StreamInterrupted`` if the attempt dies; bytes are only
        yielded after confirming the attempt was alive when they were read.
        """
        download = self._download
        attempt = self._attempt
        if not 0 <= start <= end < attempt.total:
            raise ValueError(
                f"Range {start}-{end} outside track {download.deezer_id} "
                f"({attempt.total} bytes)"
            )
        cond = download._cond
        with download._open_reader(attempt) as reader:
            fd = reader.fileno()
            pos = start
            while pos <= end:
                with cond:
                    while attempt.written <= pos and not attempt.dead:
                        cond.wait()
                    download._check_alive(attempt)
                    stop = min(attempt.written, end + 1)
                data = os.pread(fd, min(chunk, stop - pos), pos)
                with cond:
                    # A retry truncates the file only after marking this
                    # attempt dead, so bytes read while alive are the right ones.
                    download._check_alive(attempt)
                if not data:
                    raise StreamInterrupted(
                        f"Track {download.deezer_id} ended at byte {pos} although "
                        f"{attempt.written} were reported written"
                    )
                pos += len(data)
                yield data


_downloads_guard = threading.Lock()
_downloads: dict[tuple[str, str], Download] = {}
# A player can probe the same unavailable track repeatedly via range,
# preload and waveform requests. Remember only definitive format refusals.
# Store text, never an exception with its traceback and request data.
_unavailable = SingleFlightTtlCache[tuple[str, str], str](
    ttl_seconds=120, max_entries=512, max_inflight=1,
)


def _claim(deezer_id: str, quality: str) -> tuple[Download, bool]:
    """The in-flight download for this id and quality, and whether the caller
    owns it (and must run it) or joins someone else's."""
    key = (deezer_id, quality)
    with _downloads_guard:
        download = _downloads.get(key)
        if download is not None:
            return download, False
        denied, reason = _unavailable.peek(key)
        if denied:
            if not is_ready(deezer_id, quality):
                raise deezer.TrackFormatUnavailable(reason)
            _unavailable.discard(key)
        download = Download(deezer_id, quality)
        _downloads[key] = download
        return download, True


def _release_claim(download: Download) -> None:
    key = (download.deezer_id, download.quality)
    with _downloads_guard:
        if _downloads.get(key) is download:
            del _downloads[key]


def _is_downloading(deezer_id: str) -> bool:
    with _downloads_guard:
        return any(track_id == deezer_id for track_id, _quality in _downloads)


def _stored_path(
    deezer_id: str,
    quality: str,
    *,
    requested_by_user_id: int | None,
    source: str | None,
    record_cache_hit: bool,
) -> str | None:
    """The stored file with retention reset and the request recorded, or None
    on a cache miss."""
    final = path_for_quality(deezer_id, quality)
    if _file_size(final) is None:
        return None
    with _lock_for(deezer_id):
        # Cleanup uses the same lock, so it cannot evict this track between the
        # existence check and the retention update.
        if _file_size(final) is None:
            return None
        _touch_record(
            deezer_id,
            requested_by_user_id=requested_by_user_id,
            request_source=source,
            record_request=record_cache_hit,
        )
        return final


def _run(download: Download, request: dict) -> str:
    """Execute an owned download and publish its outcome to every waiter."""
    key = (download.deezer_id, download.quality)
    try:
        try:
            path = _materialize_owned(download, **request)
            deferred = download._finish(path)
        except BaseException as exc:
            # Waiters block until one of _finish/_fail; never leave them hanging.
            download._fail(exc)
            if isinstance(exc, deezer.TrackFormatUnavailable):
                _unavailable.put(key, str(exc))
            raise
    finally:
        # After the outcome is published: later callers either find the
        # stored file or start a fresh download after a failure.
        _release_claim(download)
    failures = []
    for joined in deferred:
        try:
            if _stored_path(download.deezer_id, download.quality, **joined) is None:
                raise FileNotFoundError(
                    f"Track {download.deezer_id} ({download.quality}) was evicted "
                    "right after its download finished"
                )
        except Exception as exc:  # noqa: BLE001 - collected and raised below
            failures.append(exc)
    if failures:
        raise ExceptionGroup(
            f"Track {download.deezer_id} is stored, but recording "
            f"{len(failures)} joined request(s) failed",
            failures,
        )
    return path


def _run_in_background(download: Download, request: dict) -> None:
    try:
        _run(download, request)
    except BaseException:  # noqa: BLE001 - logged here, raised to every waiter
        logger.exception(
            "Background download of track %s (%s) failed",
            download.deezer_id,
            download.quality,
        )


def materialize(
    deezer_id: str,
    *,
    requested_by_user_id: int | None = None,
    source: str | None = None,
    record_cache_hit: bool = True,
    quality: str = "high",
) -> str:
    """Download + decrypt the track if not already stored. Returns the file path.

    Blocking (network + decrypt) -> call via run_in_threadpool from async code.
    Concurrent callers share one download and its outcome.
    """
    _validate_request_source(source)
    validate_quality(quality)
    request = {
        "requested_by_user_id": requested_by_user_id,
        "source": source,
        "record_cache_hit": record_cache_hit,
    }
    download, owner = _claim(deezer_id, quality)
    if owner:
        return _run(download, request)
    download.wait_complete()
    stored = _stored_path(deezer_id, quality, **request)
    if stored is None:
        raise FileNotFoundError(
            f"Track {deezer_id} ({quality}) was evicted right after its download finished"
        )
    return stored


def open_stream(
    deezer_id: str,
    *,
    requested_by_user_id: int | None = None,
    source: str | None = None,
    record_cache_hit: bool = True,
    quality: str = "high",
) -> "str | StreamingTrack":
    """The stored path, or, on a cache miss, the download as soon as its
    first bytes can be streamed. The download continues in the background
    (and is stored) even if the listener disconnects.

    Blocking -> call via run_in_threadpool from async code.
    """
    _validate_request_source(source)
    validate_quality(quality)
    request = {
        "requested_by_user_id": requested_by_user_id,
        "source": source,
        "record_cache_hit": record_cache_hit,
    }
    stored = _stored_path(deezer_id, quality, **request)
    if stored is not None:
        return stored
    download, owner = _claim(deezer_id, quality)
    if owner:
        try:
            threading.Thread(
                target=_run_in_background,
                args=(download, request),
                name=f"download-{deezer_id}-{quality}",
                daemon=True,
            ).start()
        except BaseException as exc:
            # There is no worker to publish this failure to concurrent readers.
            download._fail(exc)
            _release_claim(download)
            raise
    elif not download.defer_request(request):
        # It ended between the cache check and the claim.
        stored = _stored_path(deezer_id, quality, **request)
        if stored is not None:
            return stored
    return download.wait_streamable()


def _materialize_owned(
    download: Download,
    *,
    requested_by_user_id: int | None,
    source: str | None,
    record_cache_hit: bool,
) -> str:
    """Download and store the track. Only the owner of ``download`` calls this.

    The CDN transfer runs without the per-track lock, so a quality that is
    already stored keeps playing while another one downloads. The owner is the
    only writer of its ``.part`` file; the sidecar, the final rename and the DB
    row are shared between qualities and happen under the lock.
    """
    deezer_id = download.deezer_id
    quality = download.quality
    stored = _stored_path(
        deezer_id,
        quality,
        requested_by_user_id=requested_by_user_id,
        source=source,
        record_cache_hit=record_cache_hit,
    )
    if stored is not None:
        return stored

    deezer.prepare_download()
    song = deezer.get_song_infos_from_deezer_website(deezer.TYPE_TRACK, deezer_id)
    if not isinstance(song, dict):
        raise ValueError(f"Deezer returned invalid metadata for track {deezer_id}")
    tmp = path_for_quality(deezer_id, quality) + ".part"
    try:
        if quality == "high":
            deezer.download_song(song, tmp, progress=download)
        else:
            deezer.download_song(
                song,
                tmp,
                fmt_override=_QUALITY_TO_DEEZER_FORMAT[quality],
                progress=download,
            )
        with _lock_for(deezer_id):
            return _publish_locked(
                deezer_id,
                quality,
                song,
                tmp,
                requested_by_user_id=requested_by_user_id,
                source=source,
            )
    finally:
        # Include metadata/promotion failures and cancellations, not only
        # download errors. A retry must never reuse an abandoned partial.
        _remove_paths(deezer_id, (tmp,))


def _publish_locked(
    deezer_id: str,
    quality: str,
    song: dict,
    tmp: str,
    *,
    requested_by_user_id: int | None,
    source: str | None,
) -> str:
    """Turn a complete ``.part`` file into the stored track (track lock held)."""
    final = path_for_quality(deezer_id, quality)
    sidecar = meta_path_for(deezer_id)
    tmp_meta = sidecar + ".part"
    try:
        size = os.path.getsize(tmp)
        if size == 0:
            raise RuntimeError(f"Deezer downloaded empty audio for track {deezer_id}")
        detected_mime = media_type_for_path(tmp)
        detected_format = "flac" if detected_mime == "audio/flac" else "mp3"
        lufs, gain_db = _deezer_loudness(song)
        raw_bpm = _optional_float(song.get("BPM"))
        bpm = round(raw_bpm, 2) if raw_bpm is not None and raw_bpm > 0 else None
        existing_meta = get_meta(deezer_id) if os.path.exists(sidecar) else None
        meta = dict(existing_meta) if isinstance(existing_meta, dict) else {}
        meta.update(
            {
                "deezer_id": deezer_id,
                "title": song.get("SNG_TITLE", ""),
                "artist": song.get("ART_NAME", ""),
                "album": song.get("ALB_TITLE", ""),
                "cover": (
                    f"https://e-cdns-images.dzcdn.net/images/cover/{song['ALB_PICTURE']}/500x500.jpg"
                    if song.get("ALB_PICTURE")
                    else ""
                ),
                "duration_sec": int(song.get("DURATION", 0) or 0),
                "size_bytes": size,
                "audio_format": detected_format,
            }
        )
        if gain_db is not None:
            meta["loudness_gain_db"] = gain_db
            meta["loudness_lufs"] = lufs
        if bpm is not None:
            meta["bpm"] = bpm
        with open(tmp_meta, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False)
        # Publish the complete sidecar before making the audio available.
        os.replace(tmp_meta, sidecar)
        os.replace(tmp, final)
    finally:
        _remove_paths(deezer_id, (tmp_meta,))
    _upsert_record(
        deezer_id,
        song,
        final,
        requested_by_user_id=requested_by_user_id,
        request_source=source,
        audio_format=detected_format,
        quality=quality,
    )
    if _looks_like_real_audio(final, size):
        audio_analysis.schedule_analysis(deezer_id, final, sidecar)
    return final


def schedule_preload(
    deezer_ids: Iterable[str],
    *,
    user_id: int | None = None,
    source: str = "preload",
) -> tuple[list[str], list[str]]:
    """Queue numeric track IDs for background materialization.

    Returns ``(queued_ids, already_cached_ids)``.
    """
    _validate_request_source(source)
    queued: list[str] = []
    already_cached: list[str] = []
    seen: set[str] = set()
    to_submit: list[str] = []
    for raw_id in deezer_ids:
        tid = str(raw_id or "").strip()
        if not is_track_id(tid) or tid in seen:
            continue
        seen.add(tid)
        if is_ready(tid, "high"):
            already_cached.append(tid)
            continue
        with _preload_lock:
            if tid in _preload_inflight:
                queued.append(tid)
                continue
            _preload_inflight.add(tid)
        queued.append(tid)
        to_submit.append(tid)

    for index, tid in enumerate(to_submit):
        def _worker(track_id: str = tid) -> None:
            try:
                if not is_ready(track_id, "high"):
                    materialize(
                        track_id,
                        requested_by_user_id=user_id,
                        source=source,
                    )
            except Exception as exc:  # noqa: BLE001 — background worker logs loudly
                logger.error("Background preload failed for track %s: %s", track_id, exc)
            finally:
                with _preload_lock:
                    _preload_inflight.discard(track_id)

        try:
            _preload_executor.submit(_worker)
        except BaseException:
            with _preload_lock:
                _preload_inflight.difference_update(to_submit[index:])
            raise

    return queued, already_cached


def _remove_paths(deezer_id: str, paths: tuple[str, ...]) -> int:
    """Delete existing files, surfacing every failure. Returns bytes freed."""
    freed = 0
    failures = []
    for p in paths:
        try:
            size = os.path.getsize(p)
            os.remove(p)
            freed += size
        except FileNotFoundError:
            # Already absent files need no deletion, including completed .part
            # renames and a retry after a partially failed cleanup.
            continue
        except OSError as exc:
            failures.append(exc)
    if failures:
        detail = "; ".join(str(exc) for exc in failures)
        raise ExceptionGroup(
            f"Could not remove files for stored track {deezer_id}: {detail}", failures
        )
    return freed


def _remove_files(deezer_id: str) -> int:
    """Delete a track's audio variants, sidecar, DJ analyses and karaoke cache. Returns bytes freed."""
    dj_analyses = glob.glob(
        os.path.join(_storage_dir(), "dj", "analysis", f"{glob.escape(deezer_id)}.*.json")
    )
    karaoke_dir = os.path.join(_storage_dir(), "karaoke", deezer_id)
    karaoke_files: list[str] = []
    if os.path.isdir(karaoke_dir):
        for entry in os.listdir(karaoke_dir):
            full = os.path.join(karaoke_dir, entry)
            if os.path.isfile(full):
                karaoke_files.append(full)
    freed = _remove_paths(
        deezer_id,
        (
            path_for(deezer_id),
            path_for_quality(deezer_id, "lossless"),
            path_for_quality(deezer_id, "saver"),
            meta_path_for(deezer_id),
            *dj_analyses,
            *karaoke_files,
        ),
    )
    if os.path.isdir(karaoke_dir):
        try:
            os.rmdir(karaoke_dir)
        except OSError as exc:
            raise RuntimeError(
                f"Could not remove karaoke directory for stored track {deezer_id}: {exc}"
            ) from exc
    return freed


def _evictable(cutoff: datetime) -> tuple:
    """Filter for stored tracks that may be evicted: stale and neither liked
    nor in any playlist."""
    return (
        StoredTrack.last_accessed < cutoff,
        ~exists().where(Like.deezer_id == StoredTrack.deezer_id),
        ~exists().where(PlaylistTrack.deezer_id == StoredTrack.deezer_id),
    )


def cleanup_old(days: int | None = None) -> dict:
    """Evict tracks not played within the retention window that are neither
    liked nor in a playlist. Returns a summary."""
    retention = STORAGE_RETENTION_DAYS if days is None else days
    if retention < 0:
        raise ValueError("Storage retention days must be zero or positive")
    if retention == 0:
        return {"removed": 0, "freed_bytes": 0}  # 0 = keep forever
    cutoff = _now() - timedelta(days=retention)
    removed = 0
    freed = 0
    with SessionLocal() as db:
        candidates = (
            db.query(StoredTrack.deezer_id)
            .filter(*_evictable(cutoff))
            .all()
        )
    failures = []
    for (deezer_id,) in candidates:
        try:
            with _lock_for(deezer_id), SessionLocal() as db:
                # A play, like or playlist add may have happened since the
                # candidate scan.
                row = db.query(StoredTrack).filter(
                    StoredTrack.deezer_id == deezer_id,
                    *_evictable(cutoff),
                ).first()
                # A download in flight means someone wants the track right now;
                # storing it refreshes the retention.
                if row is None or _is_downloading(deezer_id):
                    continue
                track_freed = _remove_files(deezer_id)
                db.delete(row)
                db.commit()
                freed += track_freed
                removed += 1
        except Exception as exc:
            failures.append(RuntimeError(f"Track {deezer_id}: {exc}"))
            failures[-1].__cause__ = exc
    if failures:
        detail = "; ".join(str(exc) for exc in failures)
        raise ExceptionGroup(
            f"Storage cleanup failed for {len(failures)} track(s): {detail}", failures
        )
    return {"removed": removed, "freed_bytes": freed}
