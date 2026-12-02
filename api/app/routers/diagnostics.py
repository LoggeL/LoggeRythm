"""Android client diagnostics: consented, idempotent batch upload and self-deletion."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import User
from ..db.session import get_db
from ..schemas.diagnostics import (
    DiagnosticEventsDeleted,
    DiagnosticEventsUpload,
    DiagnosticEventsUploadResult,
)
from ..services import diagnostics as service

router = APIRouter(prefix="/api/diagnostics", tags=["diagnostics"])


@router.post(
    "/events",
    response_model=DiagnosticEventsUploadResult,
    description=(
        "Upload 1..200 diagnostic events from the Android outbox. Idempotent per "
        "(user, event_id): re-sent events count as `duplicates` and are not stored "
        "twice. Every event's category must be enabled in the account's privacy "
        "settings (smart/dj: `privacy.diagnostics_transitions`, mixer/background/alarm: "
        "`privacy.diagnostics_audio_performance`) and track ids require "
        "`privacy.diagnostics_include_tracks`; otherwise the whole request is "
        "refused with 403 and nothing is stored. More than "
        f"{service.RATE_LIMIT_EVENTS} new events per user in 24 hours: 429 with "
        f"Retry-After. Events are kept {service.RETENTION_DAYS} days."
    ),
    responses={
        429: {"description": "Daily diagnostics budget exhausted; see Retry-After."},
    },
)
def upload_events(
    body: DiagnosticEventsUpload,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DiagnosticEventsUploadResult:
    try:
        result = service.store_events(db, user, body.events)
    except service.DiagnosticsConsentError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except service.DiagnosticsUserGone as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc
    except service.DiagnosticsRateLimited as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=str(exc),
            headers={"Retry-After": str(exc.retry_after_sec)},
        ) from exc
    return DiagnosticEventsUploadResult(accepted=result.accepted, duplicates=result.duplicates)


@router.delete(
    "/events",
    response_model=DiagnosticEventsDeleted,
    description="Delete every diagnostic event this account has uploaded.",
)
def delete_own_events(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DiagnosticEventsDeleted:
    deleted = service.delete_user_events(db, user.id)
    db.commit()
    return DiagnosticEventsDeleted(deleted=deleted)
