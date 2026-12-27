"""Admin endpoints: user approval and management (admin-only)."""
import os
import secrets
import shutil
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, ConfigDict, SecretStr, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from ..auth import get_current_user
from .. import config as cfg
from ..config import STORAGE_DIR, STORAGE_RETENTION_DAYS
from ..db.models import (
    FollowedArtist,
    InviteCode,
    Like,
    PartySession,
    Play,
    Playlist,
    StoredLyrics,
    StoredTrack,
    User,
)
from ..db.session import engine, get_db
from ..http_failure import UpstreamFailure
from ..schemas.diagnostics import (
    CODE_PATTERN,
    AdminDiagnosticEventsPage,
    AdminDiagnosticsOverview,
    DiagnosticKind,
)
from ..schemas.admin_usage import (
    AdminUsageOverviewResponse,
    AdminUserUsageDetailResponse,
    UsageRange,
)
from ..services import admin_usage as admin_usage_service
from ..services import diagnostics as diagnostics_service
from ..services import deezer_client, deezer_settings, google_oauth, likes_dedup, mail, storage
from .errors import to_http
from .profile import purge_user_account

router = APIRouter(prefix="/api/admin", tags=["admin"])


class AdminUser(BaseModel):
    id: int
    email: str
    display_name: str | None = None
    avatar_url: str | None = None
    is_admin: bool
    is_approved: bool
    created_at: datetime | None = None


class StorageItem(BaseModel):
    deezer_id: str
    title: str
    artist: str
    size_bytes: int
    last_accessed: datetime | None = None


class StorageInfo(BaseModel):
    track_count: int
    total_bytes: int
    disk_total: int
    disk_used: int
    disk_free: int
    retention_days: int
    tracks: list[StorageItem]


class InviteInfo(BaseModel):
    code: str
    url: str
    used_by_name: str | None = None
    created_at: datetime


class DeezerStatus(BaseModel):
    arl_configured: bool
    arl_ok: bool | None
    quality: str


class StorageStatus(BaseModel):
    track_count: int
    total_bytes: int
    disk_total: int
    disk_used: int
    disk_free: int
    retention_days: int
    # Set when the periodic cleanup daemon crashed; it stays stopped until the
    # API restarts.
    cleanup_stopped_at: datetime | None = None
    cleanup_error: str | None = None


class UsersStatus(BaseModel):
    total: int
    approved: int
    pending: int
    admins: int


class ContentStatus(BaseModel):
    playlists: int
    likes: int
    follows: int
    plays: int
    stored_lyrics: int
    parties: int
    invites_total: int
    invites_used: int


class IntegrationsStatus(BaseModel):
    spotify_configured: bool
    lastfm_configured: bool
    mail_configured: bool
    google_oauth_configured: bool


class SystemStatus(BaseModel):
    app_env: str
    database: str
    jwt_secure: bool
    cookie_secure: bool


class StatusInfo(BaseModel):
    deezer: DeezerStatus
    storage: StorageStatus
    users: UsersStatus
    content: ContentStatus
    integrations: IntegrationsStatus
    system: SystemStatus


def require_admin(user: User = Depends(get_current_user)) -> User:
    """Allow only admins through; raise 403 otherwise."""
    if not user.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Adminrechte erforderlich"
        )
    return user


@router.get("/users", response_model=list[AdminUser])
def list_users(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[AdminUser]:
    users = db.scalars(select(User).order_by(User.id)).all()
    return [
        AdminUser(
            id=u.id,
            email=u.email,
            display_name=u.display_name,
            avatar_url=u.avatar_url,
            is_admin=u.is_admin,
            is_approved=u.is_approved,
            created_at=u.created_at,
        )
        for u in users
    ]


@router.put("/users/{user_id}/approve", status_code=status.HTTP_204_NO_CONTENT)
def approve_user(
    user_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> None:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    user.is_approved = True
    db.commit()


@router.delete("/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_user(
    user_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> None:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    if user.id == admin.id:
        raise HTTPException(
            status_code=400, detail="Du kannst dich nicht selbst löschen"
        )
    if user.is_admin:
        raise HTTPException(
            status_code=400, detail="Du kannst keinen anderen Admin löschen"
        )
    purge_user_account(db, user)


@router.get("/storage", response_model=StorageInfo)
def storage_info(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> StorageInfo:
    track_count = db.scalar(select(func.count()).select_from(StoredTrack)) or 0
    total_bytes = db.scalar(select(func.coalesce(func.sum(StoredTrack.size_bytes), 0))) or 0
    # Free/total space on the filesystem holding the storage directory.
    os.makedirs(STORAGE_DIR, exist_ok=True)
    usage = shutil.disk_usage(STORAGE_DIR)
    rows = db.scalars(
        select(StoredTrack).order_by(StoredTrack.last_accessed.desc()).limit(200)
    ).all()
    return StorageInfo(
        track_count=track_count,
        total_bytes=total_bytes,
        disk_total=usage.total,
        disk_used=usage.used,
        disk_free=usage.free,
        retention_days=STORAGE_RETENTION_DAYS,
        tracks=[
            StorageItem(
                deezer_id=t.deezer_id,
                title=t.title,
                artist=t.artist,
                size_bytes=t.size_bytes,
                last_accessed=t.last_accessed,
            )
            for t in rows
        ],
    )


class LikesDeduplicationResult(BaseModel):
    users_processed: int
    likes_scanned: int
    isrc_backfilled: int
    duplicate_groups_merged: int
    likes_removed: int
    playlist_tracks_backfilled: int
    unresolved_tracks: list[str]
    errors: list[str]


@router.post("/storage/cleanup")
def storage_cleanup(_admin: User = Depends(require_admin)) -> dict:
    """Evict stored tracks that are past the retention window now."""
    return storage.cleanup_old()


@router.post("/likes/deduplicate", response_model=LikesDeduplicationResult)
def deduplicate_likes(
    _admin: User = Depends(require_admin),
) -> LikesDeduplicationResult:
    """Backfill ISRCs and merge duplicate likes across Singles/EPs/Albums for all users."""
    report = likes_dedup.merge_existing_library_duplicates()
    return LikesDeduplicationResult(
        users_processed=report.users_processed,
        likes_scanned=report.likes_scanned,
        isrc_backfilled=report.isrc_backfilled,
        duplicate_groups_merged=report.duplicate_groups_merged,
        likes_removed=report.likes_removed,
        playlist_tracks_backfilled=report.playlist_tracks_backfilled,
        unresolved_tracks=report.unresolved_tracks,
        errors=report.errors,
    )


def _server_has_deezer_access() -> bool:
    # This is the admin panel's yes/no question. Only a definite denial means
    # "no". An unavailable provider or a cooldown must fail the probe explicitly.
    if not cfg.DEEZER_ARL:
        return False
    try:
        return deezer_client.health()
    except deezer_client.AuthExpired:
        return False
    except deezer_client.DeezerClientError as exc:
        raise to_http(exc) from exc


@router.get("/status/deezer", response_model=bool)
def deezer_login_status(response: Response, _admin: User = Depends(require_admin)) -> bool:
    response.headers["Cache-Control"] = "private, no-store"
    return _server_has_deezer_access()


class DeezerSessionUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    arl: SecretStr


@router.put(
    "/settings/deezer",
    status_code=status.HTTP_204_NO_CONTENT,
    openapi_extra={"requestBody": {"required": True, "content": {
        "application/json": {"schema": DeezerSessionUpdate.model_json_schema()},
    }}},
)
async def update_deezer_session(request: Request, _admin: User = Depends(require_admin)) -> Response:
    """Verify and replace the server credential. The value is never returned."""
    origin = request.headers.get("origin")
    if request.headers.get("sec-fetch-site") in {"cross-site", "same-site"} or (
        origin and cfg.PUBLIC_APP_URL and origin != cfg.PUBLIC_APP_URL
    ):
        raise HTTPException(403, "Bitte öffne die Adminansicht direkt in LoggeRythm.")
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "JSON erforderlich.")
    # FastAPI's default validation response includes the raw input on error.
    # Parse only after authorization, with a size limit and a fixed error.
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 2048:
            raise HTTPException(413, "Die Eingabe ist zu lang.")
        body.extend(chunk)
    try:
        update = DeezerSessionUpdate.model_validate_json(body)
    except ValidationError:
        raise HTTPException(422, "Bitte nur den ARL-Wert einfügen.") from None
    value = update.arl.get_secret_value().strip()
    if not deezer_settings.valid_arl(value):
        raise HTTPException(422, "Bitte nur den ARL-Wert ohne Cookie-Namen einfügen.")
    try:
        await run_in_threadpool(deezer_client.replace_arl, value)
    except deezer_client.AuthExpired:
        raise HTTPException(400, "Deezer hat die Sitzung oder die Wiedergabe abgelehnt.") from None
    except deezer_client.RateLimited as exc:
        raise to_http(exc) from None
    except deezer_client.DeezerClientError:
        raise UpstreamFailure(
            "Deezer konnte den ARL nicht prüfen. Versuch es später erneut.",
            log_detail="Deezer account verification failed during credential update",
        ) from None
    except deezer_settings.SettingsError as exc:
        raise UpstreamFailure(
            "Der Server konnte den ARL nicht verschlüsselt speichern.",
            log_detail=str(exc),
        ) from None
    return Response(status_code=204, headers={"Cache-Control": "private, no-store"})


@router.get("/status", response_model=StatusInfo)
def system_status(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
    check_deezer: bool = True,
) -> StatusInfo:
    """Aggregate health/diagnostics for admins: Deezer auth, storage, users, …"""

    def count(model) -> int:
        return db.scalar(select(func.count()).select_from(model)) or 0

    # Deezer: report configured + live login health. The health probe hits the
    # network; it runs in FastAPI's threadpool since this route is sync.
    arl_configured = bool(cfg.DEEZER_ARL)
    arl_ok = _server_has_deezer_access() if check_deezer else (None if arl_configured else False)

    os.makedirs(STORAGE_DIR, exist_ok=True)
    usage = shutil.disk_usage(STORAGE_DIR)
    total_bytes = (
        db.scalar(select(func.coalesce(func.sum(StoredTrack.size_bytes), 0))) or 0
    )

    invites_total = count(InviteCode)
    invites_used = db.scalar(
        select(func.count()).select_from(InviteCode).where(~InviteCode.unused())
    ) or 0

    total_users = count(User)
    approved_users = db.scalar(
        select(func.count()).select_from(User).where(User.is_approved.is_(True))
    ) or 0
    cleanup_failure = storage.cleanup_daemon_failure()

    admin_users = db.scalar(
        select(func.count()).select_from(User).where(User.is_admin.is_(True))
    ) or 0

    return StatusInfo(
        deezer=DeezerStatus(
            arl_configured=arl_configured,
            arl_ok=arl_ok,
            quality=cfg.DEEZER_QUALITY,
        ),
        storage=StorageStatus(
            track_count=count(StoredTrack),
            total_bytes=total_bytes,
            disk_total=usage.total,
            disk_used=usage.used,
            disk_free=usage.free,
            retention_days=STORAGE_RETENTION_DAYS,
            cleanup_stopped_at=cleanup_failure[0] if cleanup_failure else None,
            cleanup_error=cleanup_failure[1] if cleanup_failure else None,
        ),
        users=UsersStatus(
            total=total_users,
            approved=approved_users,
            pending=total_users - approved_users,
            admins=admin_users,
        ),
        content=ContentStatus(
            playlists=count(Playlist),
            likes=count(Like),
            follows=count(FollowedArtist),
            plays=count(Play),
            stored_lyrics=count(StoredLyrics),
            parties=count(PartySession),
            invites_total=invites_total,
            invites_used=invites_used,
        ),
        integrations=IntegrationsStatus(
            spotify_configured=bool(
                cfg.SPOTIFY_CLIENT_ID and cfg.SPOTIFY_CLIENT_SECRET
            ),
            lastfm_configured=bool(cfg.LASTFM_API_KEY),
            mail_configured=mail.configured(),
            google_oauth_configured=google_oauth.configured(),
        ),
        system=SystemStatus(
            app_env=cfg.APP_ENV,
            database=engine.dialect.name,
            jwt_secure=cfg.JWT_SECRET not in cfg._DEV_JWT_SECRETS,
            cookie_secure=cfg.COOKIE_SECURE,
        ),
    )


@router.post("/invites", response_model=InviteInfo)
def create_invite(
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> InviteInfo:
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    code = "".join(secrets.choice(alphabet) for _ in range(8))
    invite = InviteCode(code=code, created_by=admin.id)
    db.add(invite)
    db.commit()
    db.refresh(invite)
    return InviteInfo(
        code=invite.code,
        url="",
        used_by_name=None,
        created_at=invite.created_at,
    )


@router.get("/invites", response_model=list[InviteInfo])
def list_invites(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[InviteInfo]:
    invites = db.execute(
        select(InviteCode, User.display_name)
        .outerjoin(User, User.id == InviteCode.used_by)
        .order_by(InviteCode.created_at.desc(), InviteCode.code)
    )
    result: list[InviteInfo] = []
    for inv, display_name in invites:
        used_by_name: str | None = None
        if inv.used_by is not None:
            used_by_name = (display_name or "").strip() or f"Konto #{inv.used_by}"
        elif inv.used_at is not None:
            used_by_name = "gelöschtem Konto"
        result.append(
            InviteInfo(
                code=inv.code,
                url="",
                used_by_name=used_by_name,
                created_at=inv.created_at,
            )
        )
    return result


@router.get("/usage", response_model=AdminUsageOverviewResponse)
def admin_usage(
    range: UsageRange = Query(default="all"),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> AdminUsageOverviewResponse:
    """Return system-wide and per-user usage metrics and disk storage attribution."""
    return admin_usage_service.get_usage_overview(db, usage_range=range)


@router.get("/usage/users/{user_id}", response_model=AdminUserUsageDetailResponse)
def admin_user_usage(
    user_id: int,
    range: UsageRange = Query(default="all"),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> AdminUserUsageDetailResponse:
    """Return a single user's detailed usage breakdown, history, and live devices."""
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    return admin_usage_service.get_user_usage_detail(db, user, usage_range=range)


@router.get(
    "/diagnostics",
    response_model=AdminDiagnosticsOverview,
    description=(
        "Android client diagnostics aggregated per (kind, code) over the last `days`. "
        "Only events users uploaded with consent exist on the server (revoking "
        "consent deletes them), so this view never contains unconsented data."
    ),
)
def admin_diagnostics(
    days: int = Query(default=7, ge=1, le=diagnostics_service.RETENTION_DAYS),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> AdminDiagnosticsOverview:
    return AdminDiagnosticsOverview(
        **diagnostics_service.admin_overview(db, days, diagnostics_service.utcnow())
    )


@router.get(
    "/diagnostics/events",
    response_model=AdminDiagnosticEventsPage,
    description=(
        "Newest individual diagnostic events with their detail. Page with `before` "
        "(the previous page's `next_before`, an event row id). Consented uploads only."
    ),
)
def admin_diagnostic_events(
    kind: DiagnosticKind | None = Query(default=None),
    code: str | None = Query(
        default=None, min_length=1, max_length=80, pattern=CODE_PATTERN
    ),
    limit: int = Query(default=50, ge=1, le=200),
    before: int | None = Query(default=None, ge=1),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> AdminDiagnosticEventsPage:
    return AdminDiagnosticEventsPage(
        **diagnostics_service.admin_events(
            db,
            now=diagnostics_service.utcnow(),
            kind=kind,
            code=code,
            limit=limit,
            before=before,
        )
    )
