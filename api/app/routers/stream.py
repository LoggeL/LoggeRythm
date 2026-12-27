"""Audio streaming with HTTP Range (206), quality tiers, caching & audio analysis.

The Range logic is preserved verbatim from the verified Phase-0 spike, extended
with ETag / Cache-Control headers, true audio/flac vs audio/mpeg MIME detection,
batch preloading, scoped cache checks, and server-side audio analysis metadata.
"""
from __future__ import annotations

import hashlib
import os
import re
import subprocess
from email.utils import formatdate
from tempfile import TemporaryDirectory
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from ..auth import get_current_user
from ..db.models import User
from ..db.session import get_db, release_connection
from ..identifiers import is_deezer_id
from ..schemas.track import Track, TrackAudioMeta
from ..services import audio_analysis, deezer, storage
from ..services import deezer_client as dc
from ..services.download_templates import (
    TemplateRenderError,
    TemplateTrack,
    needs_album_info,
    render_track_stem,
)
from ..services.track_album_info import load_album_info
from .download_templates import resolve_patterns
from .errors import to_http
from ..http_failure import UPSTREAM_FAILURE_STATUS

router = APIRouter(prefix="/api", tags=["stream"])

AudioQuality = Literal["lossless", "high", "saver"]
_CACHE_CONTROL_IMMUTABLE = "private, max-age=604800, immutable"
_CACHE_CONTROL_DYNAMIC = "private, no-cache"


class BatchPreloadRequest(BaseModel):
    track_ids: list[str] = Field(..., min_length=1, max_length=50)


class BatchPreloadResponse(BaseModel):
    queued: list[str] = Field(default_factory=list)
    already_cached: list[str] = Field(default_factory=list)


class CachedCheckRequest(BaseModel):
    ids: list[str] = Field(..., min_length=1, max_length=500)


class CachedCheckResponse(BaseModel):
    cached: dict[str, bool] = Field(default_factory=dict)
    sizes: dict[str, int] = Field(default_factory=dict)


def _batch_track_ids(values: list[str]) -> list[str]:
    ids = list(dict.fromkeys(value.strip() for value in values))
    if not all(is_deezer_id(tid) for tid in ids):
        raise HTTPException(
            status_code=422, detail="All track IDs must be numeric Deezer IDs (1-32 digits)."
        )
    return ids


@router.get("/cached-tracks")
async def cached_tracks(
    _user: User = Depends(get_current_user),
) -> dict[str, list[str]]:
    """Track ids stored on the server (available without re-fetching Deezer)."""
    ids = await run_in_threadpool(storage.cached_ids)
    return {"ids": ids}


@router.post("/tracks/cached-check", response_model=CachedCheckResponse)
def cached_check(
    body: CachedCheckRequest,
    _user: User = Depends(get_current_user),
) -> CachedCheckResponse:
    """Scoped check of whether specific Deezer track IDs are cached on the server."""
    # A DB row can outlive a file, or still describe another quality tier.
    # For this bounded list report the actual best available file and size.
    unique_ids = _batch_track_ids(body.ids)
    sizes: dict[str, int] = {}
    for tid in unique_ids:
        size = storage.cached_size(tid)
        if size is not None:
            sizes[tid] = size
    return CachedCheckResponse(cached={tid: tid in sizes for tid in unique_ids}, sizes=sizes)


@router.post("/tracks/preload", response_model=BatchPreloadResponse)
def preload_tracks_batch(
    body: BatchPreloadRequest,
    user: User = Depends(get_current_user),
) -> BatchPreloadResponse:
    """Queue up to 50 tracks for background server-side materialization."""
    queued, already_cached = storage.schedule_preload(
        _batch_track_ids(body.track_ids),
        user_id=user.id,
        source="preload",
    )
    return BatchPreloadResponse(queued=queued, already_cached=already_cached)


_RANGE_RE = re.compile(r"bytes=([0-9]*)-([0-9]*)", re.IGNORECASE)
_CHUNK = 64 * 1024


def _is_initial_stream_request(request: Request) -> bool:
    """True for full fetches or byte-0 ranges; False for continuation/seek chunks."""
    range_header = request.headers.get("range")
    if range_header is None:
        return True
    match = _RANGE_RE.fullmatch(range_header.strip())
    if not match:
        return False
    start_s = match.group(1)
    return bool(start_s) and not start_s.strip("0")


async def _materialize_track(
    deezer_id: str,
    *,
    requested_by_user_id: int | None = None,
    source: str | None = None,
    record_cache_hit: bool = True,
    quality: str = "high",
) -> str:
    if not is_deezer_id(deezer_id):
        raise HTTPException(status_code=400, detail="deezer_id must be numeric")
    try:
        if source is None and quality == "high":
            return await run_in_threadpool(storage.materialize, deezer_id)
        kwargs: dict = {
            "requested_by_user_id": requested_by_user_id,
            "source": source,
            "record_cache_hit": record_cache_hit,
        }
        if quality != "high":
            kwargs["quality"] = quality
        return await run_in_threadpool(storage.materialize, deezer_id, **kwargs)
    except Exception as exc:  # noqa: BLE001 - mapped to a specific HTTP error
        raise _track_error(deezer_id, exc) from exc


def _track_error(deezer_id: str, exc: Exception) -> HTTPException:
    if isinstance(exc, dc.RateLimited):
        return to_http(exc)
    if isinstance(exc, deezer.TrackFormatUnavailable):
        return HTTPException(
            status_code=404, detail="Dieser Titel ist bei Deezer derzeit nicht verfügbar."
        )
    if isinstance(exc, deezer.Deezer404Exception):
        # Withdrawn catalog entries (``readable: false``) 404 on Deezer. That
        # is a client-visible fact about the track, not a gateway failure, and
        # a server-failure status would also hide it behind a generic error.
        return HTTPException(
            status_code=404,
            detail=f"Track {deezer_id} is not available on Deezer: {exc}",
        )
    return HTTPException(
        status_code=UPSTREAM_FAILURE_STATUS,
        detail=f"Could not materialize track: {exc}",
    )


async def _open_stream(
    deezer_id: str,
    *,
    requested_by_user_id: int,
    record_cache_hit: bool,
    quality: str,
) -> "str | storage.StreamingTrack":
    """The stored path, or a track still downloading (``storage.open_stream``)."""
    if not is_deezer_id(deezer_id):
        raise HTTPException(status_code=400, detail="deezer_id must be numeric")
    try:
        return await run_in_threadpool(
            lambda: storage.open_stream(
                deezer_id,
                requested_by_user_id=requested_by_user_id,
                source="stream",
                record_cache_hit=record_cache_hit,
                quality=quality,
            )
        )
    except Exception as exc:  # noqa: BLE001 - mapped to a specific HTTP error
        raise _track_error(deezer_id, exc) from exc


def _etag_for(deezer_id: str, quality: str, st: os.stat_result) -> str:
    digest = hashlib.sha256(
        f"{deezer_id}:{quality}:{st.st_size}:{st.st_mtime_ns}".encode("utf-8")
    ).hexdigest()[:24]
    return f'"{digest}"'


def _unsatisfiable(size: int, detail: str) -> HTTPException:
    return HTTPException(
        status_code=416,
        detail=detail,
        headers={"Content-Range": f"bytes */{size}"},
    )


def _parse_range(range_header: str, size: int) -> tuple[int, int]:
    """Resolve a single ``bytes=`` range to inclusive (start, end)."""
    m = _RANGE_RE.fullmatch(range_header.strip())
    if not m:
        raise _unsatisfiable(size, "Invalid Range header")

    start_s, end_s = m.group(1), m.group(2)
    if not (start_s or end_s) or max(len(start_s), len(end_s)) > 20:
        raise _unsatisfiable(size, "Invalid Range header")
    if start_s == "":
        # suffix range: last N bytes
        length = int(end_s)
        if length <= 0:
            raise _unsatisfiable(size, "Requested Range Not Satisfiable")
        start = max(size - length, 0)
        end = size - 1
    else:
        start = int(start_s)
        end = int(end_s) if end_s else size - 1

    if start > end or start >= size or size <= 0:
        raise _unsatisfiable(size, "Requested Range Not Satisfiable")
    return start, min(end, size - 1)


def _range_response(
    path: str,
    request: Request,
    *,
    deezer_id: str = "",
    quality: str = "high",
    explicit_quality: bool = False,
) -> Response:
    """Serve a file honoring a single HTTP Range request (206), ETag (304), or full body (200)."""
    st = os.stat(path)
    file_size = st.st_size
    media_type = storage.media_type_for_path(path)
    etag = _etag_for(deezer_id or os.path.basename(path), quality, st)
    range_header = request.headers.get("range")
    cache_control = _CACHE_CONTROL_IMMUTABLE if explicit_quality else _CACHE_CONTROL_DYNAMIC
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Type": media_type,
        "Cache-Control": cache_control,
        "ETag": etag,
        "Last-Modified": formatdate(st.st_mtime, usegmt=True),
        "X-Audio-Quality": quality,
    }

    # Evaluate cache validators before Range. If-None-Match accepts weak
    # comparison, but resuming a file requires a strong match (If-Range).
    validators = request.headers.get("if-none-match", "").split(",")
    if any(tag.strip().removeprefix("W/") in {"*", etag} for tag in validators):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    if range_header is None:
        return FileResponse(path, headers=headers, media_type=media_type, stat_result=st)

    if_range = request.headers.get("if-range")
    if if_range is not None and if_range.strip() not in {etag, headers["Last-Modified"]}:
        # Ignore the original range entirely, including a now impossible offset.
        start, end, status_code = 0, file_size - 1, 200
    else:
        start, end = _parse_range(range_header, file_size)
        status_code = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
    length = end - start + 1

    def body():
        with open(path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(_CHUNK, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    headers["Content-Length"] = str(length)
    return StreamingResponse(body(), status_code=status_code, headers=headers, media_type=media_type)


def _growing_response(
    track: storage.StreamingTrack, request: Request, *, quality: str
) -> Response:
    """Serve a track that is still downloading.

    Its final size is already known, so length and range headers are the same
    as for a stored file; the body waits for bytes that have not arrived yet.
    There is no ETag (the file is not final) and no long-lived caching. If the
    download fails mid-way the body raises and the connection is cut short of
    Content-Length, which the client reports as a failed read.
    """
    size = track.size
    range_header = request.headers.get("range")
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Type": track.media_type,
        "Cache-Control": _CACHE_CONTROL_DYNAMIC,
        "X-Audio-Quality": quality,
    }
    # A growing transfer has no final validator to compare with If-Range.
    if range_header is None or "if-range" in request.headers:
        start, end, status_code = 0, size - 1, 200
    else:
        start, end = _parse_range(range_header, size)
        status_code = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    headers["Content-Length"] = str(end - start + 1)
    return StreamingResponse(
        track.iter_range(start, end, _CHUNK),
        status_code=status_code,
        headers=headers,
        media_type=track.media_type,
    )


@router.post(
    "/tracks/{deezer_id}/preload",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def preload_track(
    deezer_id: str,
    user: User = Depends(get_current_user),
    quality: AudioQuality | None = None,
) -> Response:
    """Prepare the same audio quality as the stream without returning its payload."""
    await _materialize_track(
        deezer_id,
        requested_by_user_id=user.id,
        source="preload",
        quality=effective_stream_quality(quality, user),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/tracks/{deezer_id}/audio-meta",
    response_model=TrackAudioMeta,
    description=(
        "Return server-computed waveform peaks, true EBU R128 loudness, BPM, "
        "and leading/trailing silence cue points for a track."
    ),
)
async def track_audio_meta(
    deezer_id: str,
    user: User = Depends(get_current_user),
) -> TrackAudioMeta:
    if not is_deezer_id(deezer_id):
        raise HTTPException(status_code=400, detail="deezer_id must be numeric")
    path = storage.existing_audio_path(deezer_id)
    if path is None:
        path = await _materialize_track(
            deezer_id,
            requested_by_user_id=user.id,
            source="preload",
        )
    sidecar = storage.meta_path_for(deezer_id)
    try:
        result = await run_in_threadpool(
            audio_analysis.get_or_analyze, deezer_id, path, sidecar
        )
    except audio_analysis.AudioAnalysisUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except audio_analysis.AudioAnalysisError as exc:
        raise HTTPException(
            status_code=UPSTREAM_FAILURE_STATUS,
            detail=str(exc),
        ) from exc
    return TrackAudioMeta(**result)


def effective_stream_quality(quality: str | None, user: User) -> str:
    """The quality a stream URL resolves to: explicit ``?quality=`` wins, otherwise the
    account's preferred quality. Shared with the DJ endpoint, which must analyse exactly
    the file the player streams."""
    if quality is not None:
        return quality
    return (
        user.preferred_quality
        if getattr(user, "preferred_quality", None) in storage.VALID_QUALITIES
        else "high"
    )


def _mp3_attachment(path: str, filename: str) -> FileResponse:
    headers = {"Cache-Control": "private, no-store"}
    if storage.looks_like_mp3(path):
        return FileResponse(path, media_type="audio/mpeg", headers=headers, filename=filename)

    # Keep the lossless original. Each request owns its output until it has been sent.
    temp = TemporaryDirectory(prefix="loggerythm-mp3-")
    output = os.path.join(temp.name, "track.mp3")
    try:
        subprocess.run(
            [
                "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-i", path,
                "-map", "0:a:0", "-map_metadata", "0",
                "-c:a", "libmp3lame", "-q:a", "0", output,
            ],
            check=True,
            capture_output=True,
            timeout=300,
        )
        return FileResponse(
            output, media_type="audio/mpeg", headers=headers, filename=filename,
            background=BackgroundTask(temp.cleanup),
        )
    except (OSError, subprocess.SubprocessError) as exc:
        temp.cleanup()
        reason = str(exc)
        if isinstance(exc, subprocess.CalledProcessError) and exc.stderr:
            reason = exc.stderr.decode(errors="replace").strip()
        raise HTTPException(status_code=500, detail=f"MP3 conversion failed: {reason}") from exc


@router.get(
    "/tracks/{deezer_id}/download",
    response_class=Response,
    responses={
        200: {
            "description": "Complete MP3 file for download.",
            "content": {"audio/mpeg": {"schema": {"type": "string", "format": "binary"}}},
            "headers": {"Content-Disposition": {"schema": {"type": "string"}}},
        },
    },
)
async def download_track(
    deezer_id: str,
    template_id: int | None = Query(
        default=None,
        description=(
            "Download template for the filename; without it the user's default "
            "template applies, else the built-in pattern."
        ),
    ),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FileResponse:
    """Download a single track as MP3 named by the user's download template,
    reusing a cached quality when available."""
    if not is_deezer_id(deezer_id):
        raise HTTPException(status_code=400, detail="deezer_id must be numeric")

    def load_pattern() -> str:
        pattern, _playlist_pattern = resolve_patterns(db, user, template_id)
        release_connection(db)
        return pattern

    track_pattern = await run_in_threadpool(load_pattern)
    try:
        meta = await run_in_threadpool(dc.track_public, deezer_id)
    except dc.DeezerClientError as exc:
        raise to_http(exc) from exc
    catalog_track = Track.model_validate(meta)
    album_info = None
    if needs_album_info(track_pattern):
        try:
            album_info = await run_in_threadpool(load_album_info, deezer_id, {})
        except dc.DeezerClientError as exc:
            raise to_http(exc) from exc
    try:
        stem = render_track_stem(
            track_pattern,
            TemplateTrack(
                deezer_id=deezer_id,
                title=catalog_track.title,
                artist=catalog_track.artist,
                artists=tuple(ref.name for ref in catalog_track.artists),
                album=catalog_track.album,
                album_info=album_info,
            ),
        )
    except TemplateRenderError as exc:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Track {deezer_id} kann mit der Vorlage „{track_pattern}“ nicht "
                f"benannt werden: {exc}"
            ),
        ) from exc
    quality = next(
        (tier for tier in ("high", "lossless", "saver") if storage.is_ready(deezer_id, tier)),
        "high",
    )
    path = await _materialize_track(
        deezer_id, requested_by_user_id=user.id, source="stream", quality=quality,
    )
    return await run_in_threadpool(_mp3_attachment, path, f"{stem}.mp3")


@router.get(
    "/tracks/{deezer_id}/stream",
    response_class=Response,
    description=(
        "Materializes and returns audio bytes (audio/mpeg or audio/flac), with a 206 "
        "response for a valid single Range request and ETag/Cache-Control headers. "
        "Supports optional quality tiers (lossless, high, saver). A cache miss "
        "streams while the server downloads; the full size is known up front, "
        "and the ETag is only sent once the file is stored."
    ),
    responses={
        200: {
            "description": "Complete audio file.",
            "content": {
                "audio/mpeg": {"schema": {"type": "string", "format": "binary"}},
                "audio/flac": {"schema": {"type": "string", "format": "binary"}},
            },
            "headers": {
                "Accept-Ranges": {"schema": {"type": "string"}},
                "Cache-Control": {"schema": {"type": "string"}},
                "ETag": {"schema": {"type": "string"}},
                "X-Audio-Quality": {"schema": {"type": "string"}},
            },
        },
        206: {
            "description": "Requested audio byte range.",
            "content": {
                "audio/mpeg": {"schema": {"type": "string", "format": "binary"}},
                "audio/flac": {"schema": {"type": "string", "format": "binary"}},
            },
            "headers": {
                "Accept-Ranges": {"schema": {"type": "string"}},
                "Cache-Control": {"schema": {"type": "string"}},
                "Content-Range": {"schema": {"type": "string"}},
                "Content-Length": {"schema": {"type": "string"}},
                "ETag": {"schema": {"type": "string"}},
                "X-Audio-Quality": {"schema": {"type": "string"}},
            },
        },
        304: {"description": "Audio file unchanged (ETag matched)."},
        416: {
            "description": "Invalid or unsatisfiable Range header.",
            "content": {"application/json": {"schema": {"type": "object"}}},
            "headers": {"Content-Range": {"schema": {"type": "string"}}},
        },
    },
)
async def stream(
    deezer_id: str,
    request: Request,
    quality: AudioQuality | None = Query(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    effective_quality = effective_stream_quality(quality, user)
    # A cache miss waits for Deezer; the login's connection is not needed then.
    release_connection(db)
    source = await _open_stream(
        deezer_id,
        requested_by_user_id=user.id,
        record_cache_hit=_is_initial_stream_request(request),
        quality=effective_quality,
    )
    if isinstance(source, storage.StreamingTrack):
        return _growing_response(source, request, quality=effective_quality)
    return _range_response(
        source,
        request,
        deezer_id=deezer_id,
        quality=effective_quality,
        explicit_quality=(quality is not None),
    )
