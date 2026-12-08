"""On-demand Karaoke preparation, queue priority & SSE progress, payload & stem streaming."""
from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator

from fastapi import APIRouter, Body, Depends, HTTPException, Request, status
from fastapi.responses import Response, StreamingResponse
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.types import Receive, Scope, Send

from ..auth import get_current_user
from ..db.models import User
from ..db.session import get_db
from ..schemas.karaoke import (
    KaraokeBatchStatusRequest,
    KaraokeBatchStatusResponse,
    KaraokeLibraryResponse,
    KaraokePayloadResponse,
    KaraokePrepareRequest,
    KaraokeQueueReorderRequest,
    KaraokeReadyListResponse,
    KaraokeStatusResponse,
    KaraokeStemName,
)
from ..services.karaoke import bus as karaoke_bus
from ..services.karaoke import service as karaoke_service
from .stream import _range_response

router = APIRouter(prefix="/api/karaoke", tags=["karaoke"])

_HEARTBEAT_SEC = 15.0
_TERMINAL_STATUSES = frozenset({"ready", "failed"})


def _validate_track_id_or_400(track_id: str) -> str:
    try:
        return karaoke_service.validate_track_id(track_id)
    except karaoke_service.KaraokeInvalidTrackIdError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


class _KaraokeEventResponse(StreamingResponse):
    def __init__(
        self,
        content: AsyncIterator[str],
        track_id: str,
        subscription: karaoke_bus.Subscription,
    ) -> None:
        super().__init__(
            content,
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
            },
        )
        self._track_id = track_id
        self._subscription = subscription

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            karaoke_bus.unsubscribe(self._track_id, self._subscription)


class _KaraokeGlobalEventResponse(StreamingResponse):
    def __init__(
        self,
        content: AsyncIterator[str],
        subscription: karaoke_bus.GlobalSubscription,
    ) -> None:
        super().__init__(
            content,
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
            },
        )
        self._subscription = subscription

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            karaoke_bus.unsubscribe_all(self._subscription)


# --------------------------------------------------------------------------- static routes (MUST precede /{track_id})


@router.get(
    "/ready",
    response_model=KaraokeReadyListResponse,
    description="Return sorted track IDs that are currently prepared and ready for Karaoke playback.",
)
async def list_ready_karaoke_tracks(
    _user: User = Depends(get_current_user),
) -> KaraokeReadyListResponse:
    track_ids = await run_in_threadpool(karaoke_service.list_ready_track_ids)
    return KaraokeReadyListResponse(track_ids=track_ids)


@router.get(
    "/library",
    response_model=KaraokeLibraryResponse,
    description=(
        "Return all prepared Karaoke tracks enriched with canonical Track metadata, "
        "sorted newest prepared_at first."
    ),
)
def list_karaoke_library(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> KaraokeLibraryResponse:
    return karaoke_service.list_library(db=db)


@router.get(
    "/events",
    response_class=Response,
    description=(
        "Global Server-Sent Events stream for the Karaoke preparation queue: "
        "emits an initial `snapshot` event followed by live `status` updates."
    ),
    responses={
        200: {
            "description": (
                "Server-Sent Events (`event: snapshot` followed by `event: status` frames)."
            ),
            "content": {"text/event-stream": {"schema": {"type": "string"}}},
            "headers": {
                "Cache-Control": {"schema": {"type": "string"}},
                "X-Accel-Buffering": {"schema": {"type": "string"}},
            },
        },
    },
)
async def karaoke_global_events(
    _user: User = Depends(get_current_user),
) -> StreamingResponse:
    subscription = karaoke_bus.subscribe_all()
    try:
        seq_before = karaoke_bus.current_seq()
        snapshot_payload = await run_in_threadpool(karaoke_service.get_active_snapshot)
    except BaseException:
        karaoke_bus.unsubscribe_all(subscription)
        raise

    async def event_stream() -> AsyncIterator[str]:
        last_seq = seq_before
        try:
            yield f"event: snapshot\ndata: {json.dumps(snapshot_payload, ensure_ascii=False)}\n\n"
            while True:
                try:
                    batch = await subscription.next_batch(
                        _HEARTBEAT_SEC, after_seq=last_seq
                    )
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                if not batch:
                    # Closed during shutdown.
                    return
                for frame in batch:
                    if frame.seq <= last_seq:
                        continue
                    last_seq = frame.seq
                    yield f"event: status\ndata: {json.dumps(frame.payload, ensure_ascii=False)}\n\n"
        finally:
            karaoke_bus.unsubscribe_all(subscription)

    return _KaraokeGlobalEventResponse(event_stream(), subscription)


@router.post(
    "/status/batch",
    response_model=KaraokeBatchStatusResponse,
    description="Return current Karaoke preparation status for up to 100 track IDs plus active/queued queue state.",
)
async def get_karaoke_status_batch(
    body: KaraokeBatchStatusRequest = Body(default_factory=KaraokeBatchStatusRequest),
    _user: User = Depends(get_current_user),
) -> KaraokeBatchStatusResponse:
    try:
        return await run_in_threadpool(karaoke_service.get_batch_status, body.track_ids)
    except karaoke_service.KaraokeInvalidTrackIdError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except karaoke_service.KaraokeCorruptCacheError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc


@router.post(
    "/queue/reorder",
    response_model=KaraokeBatchStatusResponse,
    description=(
        "Update execution priority of currently queued Karaoke jobs to match the user's "
        "queue order (keeping priority=0 interactive jobs ahead)."
    ),
)
async def reorder_karaoke_queue(
    body: KaraokeQueueReorderRequest = Body(default_factory=KaraokeQueueReorderRequest),
    _user: User = Depends(get_current_user),
) -> KaraokeBatchStatusResponse:
    try:
        return await run_in_threadpool(karaoke_service.reorder_queue, body.track_ids)
    except karaoke_service.KaraokeInvalidTrackIdError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except karaoke_service.KaraokeCorruptCacheError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc


# --------------------------------------------------------------------------- per-track routes


@router.get(
    "/{track_id}",
    response_model=KaraokeStatusResponse,
    description="Return current Karaoke preparation status for a track.",
)
async def get_karaoke_status(
    track_id: str,
    _user: User = Depends(get_current_user),
) -> KaraokeStatusResponse:
    safe_id = _validate_track_id_or_400(track_id)
    try:
        return await run_in_threadpool(karaoke_service.get_status, safe_id)
    except karaoke_service.KaraokeCorruptCacheError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc


@router.delete(
    "/{track_id}",
    response_model=KaraokeStatusResponse,
    description=(
        "Cancel any active or queued Karaoke preparation for a track, delete all prepared "
        "Karaoke cache artifacts from disk, and broadcast a not_prepared status update."
    ),
)
async def delete_karaoke_track(
    track_id: str,
    _user: User = Depends(get_current_user),
) -> KaraokeStatusResponse:
    safe_id = _validate_track_id_or_400(track_id)
    try:
        return await run_in_threadpool(karaoke_service.delete_prepared, safe_id)
    except OSError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Karaoke-Cache für Track {safe_id} konnte nicht gelöscht werden: {exc}",
        ) from exc


@router.post(
    "/{track_id}/prepare",
    response_model=KaraokeStatusResponse,
    description=(
        "Start on-demand Karaoke preparation (stem separation, vocal-stem lyrics "
        "alignment, SingStar pitch extraction) or return ready immediately when cached."
    ),
)
async def prepare_karaoke(
    track_id: str,
    body: KaraokePrepareRequest = Body(default_factory=KaraokePrepareRequest),
    user: User = Depends(get_current_user),
) -> KaraokeStatusResponse:
    safe_id = _validate_track_id_or_400(track_id)
    try:
        return await run_in_threadpool(
            karaoke_service.prepare,
            safe_id,
            user_id=user.id,
            force=body.force,
            priority=body.priority,
            artist=body.artist,
            title=body.title,
            album=body.album,
            duration_sec=body.duration_sec,
        )
    except karaoke_service.KaraokeCorruptCacheError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc


@router.delete(
    "/{track_id}/prepare",
    response_model=KaraokeStatusResponse,
    description="Cancel a queued or running Karaoke preparation and clean partial artifacts.",
)
async def cancel_karaoke_preparation(
    track_id: str,
    _user: User = Depends(get_current_user),
) -> KaraokeStatusResponse:
    safe_id = _validate_track_id_or_400(track_id)
    return await run_in_threadpool(karaoke_service.cancel, safe_id)


@router.get(
    "/{track_id}/events",
    response_class=Response,
    description="Server-Sent Events stream of live Karaoke preparation status frames.",
    responses={
        200: {
            "description": "Server-Sent Events (`event: status`) with JSON KaraokeStatusResponse frames.",
            "content": {"text/event-stream": {"schema": {"type": "string"}}},
            "headers": {
                "Cache-Control": {"schema": {"type": "string"}},
                "X-Accel-Buffering": {"schema": {"type": "string"}},
            },
        },
    },
)
async def karaoke_events(
    track_id: str,
    _user: User = Depends(get_current_user),
) -> StreamingResponse:
    safe_id = _validate_track_id_or_400(track_id)
    subscription = karaoke_bus.subscribe(safe_id)
    try:
        seq_before = karaoke_bus.current_seq()
        initial_status = await run_in_threadpool(karaoke_service.get_status, safe_id)
    except karaoke_service.KaraokeCorruptCacheError as exc:
        karaoke_bus.unsubscribe(safe_id, subscription)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc
    except BaseException:
        karaoke_bus.unsubscribe(safe_id, subscription)
        raise

    initial_frame = karaoke_bus.StatusFrame(
        seq=seq_before,
        payload=initial_status.model_dump(mode="json"),
    )

    async def event_stream() -> AsyncIterator[str]:
        try:
            latest = subscription.take_latest(initial_frame)
            yield f"event: status\ndata: {json.dumps(latest.payload, ensure_ascii=False)}\n\n"
            was_active = latest.payload.get("status") in ("queued", "preparing")
            if latest.payload.get("status") in _TERMINAL_STATUSES:
                return
            while True:
                try:
                    incoming = await asyncio.wait_for(
                        subscription.queue.get(), timeout=_HEARTBEAT_SEC
                    )
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                if incoming.seq <= latest.seq:
                    continue
                latest = incoming
                yield f"event: status\ndata: {json.dumps(latest.payload, ensure_ascii=False)}\n\n"
                cur_status = latest.payload.get("status")
                if cur_status in ("queued", "preparing"):
                    was_active = True
                elif cur_status in _TERMINAL_STATUSES or (
                    was_active and cur_status == "not_prepared"
                ):
                    return
        finally:
            karaoke_bus.unsubscribe(safe_id, subscription)

    return _KaraokeEventResponse(event_stream(), safe_id, subscription)


@router.get(
    "/{track_id}/data",
    response_model=KaraokePayloadResponse,
    description="Return the complete Karaoke payload (lyrics, SingStar pitch data, stems, timings).",
    responses={
        409: {"description": "Track has not finished Karaoke preparation yet."},
    },
)
async def get_karaoke_data(
    track_id: str,
    _user: User = Depends(get_current_user),
) -> KaraokePayloadResponse:
    safe_id = _validate_track_id_or_400(track_id)
    try:
        return await run_in_threadpool(karaoke_service.get_data, safe_id)
    except karaoke_service.KaraokeNotReadyError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except karaoke_service.KaraokeCorruptCacheError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc


@router.get(
    "/{track_id}/stems/{stem}",
    response_class=Response,
    description="Stream a prepared Karaoke audio stem (audio/mp4) with HTTP Range and ETag support.",
    responses={
        200: {
            "description": "Complete audio stem (AAC-LC in MP4 container).",
            "content": {"audio/mp4": {"schema": {"type": "string", "format": "binary"}}},
            "headers": {
                "Accept-Ranges": {"schema": {"type": "string"}},
                "Cache-Control": {"schema": {"type": "string"}},
                "ETag": {"schema": {"type": "string"}},
            },
        },
        206: {
            "description": "Requested audio stem byte range.",
            "content": {"audio/mp4": {"schema": {"type": "string", "format": "binary"}}},
            "headers": {
                "Accept-Ranges": {"schema": {"type": "string"}},
                "Cache-Control": {"schema": {"type": "string"}},
                "Content-Range": {"schema": {"type": "string"}},
                "Content-Length": {"schema": {"type": "string"}},
                "ETag": {"schema": {"type": "string"}},
            },
        },
        304: {"description": "Stem unchanged (ETag matched)."},
        404: {"description": "Prepared stem does not exist."},
        416: {"description": "Invalid or unsatisfiable Range header."},
    },
)
async def get_karaoke_stem(
    track_id: str,
    stem: KaraokeStemName,
    request: Request,
    _user: User = Depends(get_current_user),
) -> Response:
    safe_id = _validate_track_id_or_400(track_id)
    try:
        path = await run_in_threadpool(karaoke_service.get_stem_path, safe_id, stem)
    except karaoke_service.KaraokeStemNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except karaoke_service.KaraokeCorruptCacheError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc
    try:
        return _range_response(
            path,
            request,
            deezer_id=f"karaoke-{safe_id}-{stem}",
            quality=f"karaoke-{stem}",
            explicit_quality=False,
        )
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Karaoke stem {stem!r} for track {safe_id} was removed before streaming.",
        ) from exc
