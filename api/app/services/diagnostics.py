"""Storage, consent enforcement, rate guard and retention for client diagnostics.

Only events whose category the user enabled in their privacy settings are ever
stored, so everything an admin view reads was uploaded with consent. Turning a
category off deletes its stored rows (see ``revoke``).
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..db.models import DiagnosticEvent, User
from ..db.session import SessionLocal
from ..schemas.diagnostics import DiagnosticEventIn

RETENTION_DAYS = 90
RATE_LIMIT_EVENTS = 2000
RATE_LIMIT_WINDOW = timedelta(days=1)
# Upper bound for the expired rows one upload deletes, so a backlog never
# turns a single upload into a long-running delete.
PRUNE_BATCH = 1000

# Each kind belongs to exactly one consent category (a privacy setting).
KIND_SETTING: dict[str, str] = {
    "smart": "diagnostics_transitions",
    "dj": "diagnostics_transitions",
    "mixer": "diagnostics_audio_performance",
    # Failures of Android background jobs (e.g. release notifications) are app
    # health data and share the performance opt-in.
    "background": "diagnostics_audio_performance",
    # Music alarm failures are playback reliability data, like the mixer's.
    "alarm": "diagnostics_audio_performance",
}
SETTING_KINDS: dict[str, tuple[str, ...]] = {
    "diagnostics_transitions": ("smart", "dj"),
    "diagnostics_audio_performance": ("mixer", "background", "alarm"),
}
INCLUDE_TRACKS_SETTING = "diagnostics_include_tracks"


class DiagnosticsConsentError(Exception):
    """The upload contains data the user did not consent to (HTTP 403)."""


class DiagnosticsUserGone(Exception):
    """The uploading account was deleted while the request ran (HTTP 401)."""


class DiagnosticsRateLimited(Exception):
    """The user exceeded the daily upload budget (HTTP 429)."""

    def __init__(self, message: str, retry_after_sec: int) -> None:
        super().__init__(message)
        self.retry_after_sec = retry_after_sec


@dataclass(frozen=True)
class UploadResult:
    accepted: int
    duplicates: int


def utcnow() -> datetime:
    """Naive UTC, matching how ``received_at`` is stored."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def retention_cutoff(now: datetime) -> datetime:
    return now - timedelta(days=RETENTION_DAYS)


def lock_user_consents(db: Session, user_id: int) -> dict[str, bool]:
    """Read the user's diagnostics consent inside the caller's write transaction.

    The row is locked (``SELECT ... FOR UPDATE``; SQLite has no row locks and
    is serialized by its database write lock, which the caller must already
    hold), so a concurrent consent revocation or account deletion either
    commits before this read or waits until the caller commits.
    """
    row = db.execute(
        select(
            User.privacy_diagnostics_transitions,
            User.privacy_diagnostics_audio_performance,
            User.privacy_diagnostics_include_tracks,
        )
        .where(User.id == user_id)
        .with_for_update()
    ).one_or_none()
    if row is None:
        raise DiagnosticsUserGone(
            f"User {user_id} no longer exists (account deleted during the "
            "request); refusing to store diagnostics for it."
        )
    return {
        "diagnostics_transitions": bool(row[0]),
        "diagnostics_audio_performance": bool(row[1]),
        INCLUDE_TRACKS_SETTING: bool(row[2]),
    }


def check_consent(consents: dict[str, bool], events: list[DiagnosticEventIn]) -> None:
    """Raise when any event is outside what the user allowed.

    The client must filter before uploading, so a violation is a client bug:
    the whole request is refused and nothing is stored.
    """
    for index, event in enumerate(events):
        setting = KIND_SETTING[event.kind]
        if not consents[setting]:
            raise DiagnosticsConsentError(
                f"events[{index}] (event_id {event.event_id}) has kind "
                f"{event.kind!r}, but the privacy setting privacy.{setting} is off "
                "for this account. The client must not upload events of a "
                "category the user has not enabled."
            )
        if not consents[INCLUDE_TRACKS_SETTING] and (
            event.from_track_id is not None or event.to_track_id is not None
        ):
            raise DiagnosticsConsentError(
                f"events[{index}] (event_id {event.event_id}) carries "
                "from_track_id/to_track_id, but the privacy setting "
                f"privacy.{INCLUDE_TRACKS_SETTING} is off for this account. The "
                "client must send both as null."
            )


def prune_expired(db: Session, now: datetime, limit: int | None) -> int:
    """Delete events past the retention window; at most ``limit`` rows (None = all)."""
    cutoff = retention_cutoff(now)
    if limit is None:
        result = db.execute(
            delete(DiagnosticEvent).where(DiagnosticEvent.received_at < cutoff)
        )
        return int(result.rowcount or 0)
    expired_ids = select(DiagnosticEvent.id).where(
        DiagnosticEvent.received_at < cutoff
    ).order_by(DiagnosticEvent.id).limit(limit)
    result = db.execute(
        delete(DiagnosticEvent).where(DiagnosticEvent.id.in_(expired_ids.scalar_subquery()))
    )
    return int(result.rowcount or 0)


def prune_all_expired() -> int:
    """Maintenance (startup and the periodic cleanup daemon): remove every
    expired event; returns the count."""
    with SessionLocal.begin() as db:
        return prune_expired(db, utcnow(), limit=None)


def _rate_guard(db: Session, user_id: int, new_count: int, now: datetime) -> None:
    window_start = now - RATE_LIMIT_WINDOW
    stored = int(
        db.scalar(
            select(func.count())
            .select_from(DiagnosticEvent)
            .where(
                DiagnosticEvent.user_id == user_id,
                DiagnosticEvent.received_at >= window_start,
            )
        )
        or 0
    )
    if stored + new_count <= RATE_LIMIT_EVENTS:
        return
    # Wait until enough of the stored rows leave the 24 h window for this batch.
    must_expire = stored + new_count - RATE_LIMIT_EVENTS
    freeing_row = db.scalar(
        select(DiagnosticEvent.received_at)
        .where(
            DiagnosticEvent.user_id == user_id,
            DiagnosticEvent.received_at >= window_start,
        )
        .order_by(DiagnosticEvent.received_at, DiagnosticEvent.id)
        .offset(must_expire - 1)
        .limit(1)
    )
    if freeing_row is None:
        raise RuntimeError(
            f"Diagnostics rate guard counted {stored} stored events for user "
            f"{user_id} but found no row at offset {must_expire - 1}"
        )
    wait = (freeing_row + RATE_LIMIT_WINDOW - now).total_seconds()
    retry_after = max(1, math.ceil(wait))
    raise DiagnosticsRateLimited(
        f"Diagnostics rate limit: at most {RATE_LIMIT_EVENTS} events per user per "
        f"24 hours. {stored} are stored in the current window and this upload "
        f"adds {new_count} new events. Retry after {retry_after}s.",
        retry_after,
    )


def _store(db: Session, user: User, events: list[DiagnosticEventIn]) -> UploadResult:
    now = utcnow()
    # The DELETE is the transaction's first write: on SQLite it takes the
    # database write lock, so no settings change or account deletion can
    # commit until this upload commits or rolls back.
    prune_expired(db, now, limit=PRUNE_BATCH)
    # Consent is decided here, inside the write transaction, never from the
    # User row the auth dependency loaded before it: a revocation committed in
    # between must win, or its deletion would be followed by fresh rows.
    check_consent(lock_user_consents(db, user.id), events)
    ids = [UUID(event.event_id) for event in events]
    existing = set(
        db.scalars(
            select(DiagnosticEvent.event_id).where(
                DiagnosticEvent.user_id == user.id,
                DiagnosticEvent.event_id.in_(ids),
            )
        ).all()
    )
    fresh = [
        (event_uuid, event)
        for event_uuid, event in zip(ids, events)
        if event_uuid not in existing
    ]
    if fresh:
        _rate_guard(db, user.id, len(fresh), now)
    for event_uuid, event in fresh:
        db.add(
            DiagnosticEvent(
                user_id=user.id,
                event_id=event_uuid,
                created_at_ms=event.created_at_ms,
                kind=event.kind,
                code=event.code,
                detail_json=json.dumps(event.detail, ensure_ascii=False, sort_keys=True),
                from_track_id=event.from_track_id,
                to_track_id=event.to_track_id,
                app_version=event.app_version,
                device_model=event.device_model,
                android_sdk=event.android_sdk,
                received_at=now,
            )
        )
    db.commit()
    return UploadResult(accepted=len(fresh), duplicates=len(events) - len(fresh))


def store_events(db: Session, user: User, events: list[DiagnosticEventIn]) -> UploadResult:
    """Store events idempotently per (user, event_id).

    Consent and the rate guard are checked inside the write transaction
    (see ``_store``); any refusal rolls back, so nothing of the batch is kept.
    A concurrent upload of the same events can win the race between the
    existence check and the insert; the unique index then rejects ours, and
    one re-run classifies those rows as duplicates. A second conflict is a
    real error and propagates.
    """
    try:
        return _store(db, user, events)
    except IntegrityError:
        db.rollback()
    except BaseException:
        db.rollback()
        raise
    # The retry is a new transaction; _store re-reads consent inside it.
    try:
        return _store(db, user, events)
    except BaseException:
        db.rollback()
        raise


def delete_user_events(db: Session, user_id: int, kinds: tuple[str, ...] | None = None) -> int:
    """Delete a user's events (optionally only ``kinds``); caller commits."""
    statement = delete(DiagnosticEvent).where(DiagnosticEvent.user_id == user_id)
    if kinds is not None:
        statement = statement.where(DiagnosticEvent.kind.in_(kinds))
    return int(db.execute(statement).rowcount or 0)


def strip_user_track_ids(db: Session, user_id: int) -> int:
    """Remove track ids from a user's stored events; caller commits."""
    result = db.execute(
        update(DiagnosticEvent)
        .where(
            DiagnosticEvent.user_id == user_id,
            (DiagnosticEvent.from_track_id.is_not(None))
            | (DiagnosticEvent.to_track_id.is_not(None)),
        )
        .values(from_track_id=None, to_track_id=None)
    )
    return int(result.rowcount or 0)


# --- Admin views ----------------------------------------------------------

TOP_APP_VERSIONS = 3


def _aware(value: datetime) -> datetime:
    """Stored naive UTC -> explicit UTC for the wire."""
    if value.tzinfo is not None:
        raise RuntimeError(f"expected a naive UTC datetime from the DB, got {value!r}")
    return value.replace(tzinfo=timezone.utc)


def admin_overview(db: Session, days: int, now: datetime) -> dict:
    """Per (kind, code) aggregates over the last ``days`` (within retention)."""
    if not 1 <= days <= RETENTION_DAYS:
        raise ValueError(f"days must be between 1 and {RETENTION_DAYS}, got {days}")
    since = now - timedelta(days=days)
    # One statement, so every figure below comes from the same snapshot even
    # while uploads, revocations and pruning run concurrently (separate
    # SELECTs would each see the latest commit and could disagree). The
    # grouping is fine enough to derive users, devices and app versions.
    groups = db.execute(
        select(
            DiagnosticEvent.kind,
            DiagnosticEvent.code,
            DiagnosticEvent.user_id,
            DiagnosticEvent.device_model,
            DiagnosticEvent.app_version,
            func.count().label("count"),
            func.min(DiagnosticEvent.received_at).label("first_seen"),
            func.max(DiagnosticEvent.received_at).label("last_seen"),
        )
        .where(DiagnosticEvent.received_at >= since)
        .group_by(
            DiagnosticEvent.kind,
            DiagnosticEvent.code,
            DiagnosticEvent.user_id,
            DiagnosticEvent.device_model,
            DiagnosticEvent.app_version,
        )
    ).all()

    buckets: dict[tuple[str, str], dict] = {}
    for row in groups:
        bucket = buckets.setdefault(
            (row.kind, row.code),
            {
                "count": 0,
                "users": set(),
                "devices": set(),
                "first_seen": row.first_seen,
                "last_seen": row.last_seen,
                "versions": {},
            },
        )
        count = int(row.count)
        bucket["count"] += count
        bucket["users"].add(row.user_id)
        bucket["devices"].add((row.user_id, row.device_model))
        bucket["first_seen"] = min(bucket["first_seen"], row.first_seen)
        bucket["last_seen"] = max(bucket["last_seen"], row.last_seen)
        bucket["versions"][row.app_version] = (
            bucket["versions"].get(row.app_version, 0) + count
        )

    codes = []
    for (kind, code), bucket in buckets.items():
        # Most frequent first; ties by app_version descending.
        ranked = sorted(bucket["versions"].items(), key=lambda item: item[0], reverse=True)
        ranked.sort(key=lambda item: -item[1])
        codes.append(
            {
                "kind": kind,
                "code": code,
                "count": bucket["count"],
                "users": len(bucket["users"]),
                "devices": len(bucket["devices"]),
                "first_seen": _aware(bucket["first_seen"]),
                "last_seen": _aware(bucket["last_seen"]),
                "top_app_versions": [
                    {"app_version": version, "count": count}
                    for version, count in ranked[:TOP_APP_VERSIONS]
                ],
            }
        )
    codes.sort(key=lambda item: (-item["count"], item["kind"], item["code"]))
    return {
        "days": days,
        "retention_days": RETENTION_DAYS,
        "since": _aware(since),
        "total_events": sum(item["count"] for item in codes),
        "codes": codes,
    }


def admin_events(
    db: Session,
    *,
    now: datetime,
    kind: str | None,
    code: str | None,
    limit: int,
    before: int | None,
) -> dict:
    """Newest-first individual events (id cursor), never older than retention."""
    statement = (
        select(DiagnosticEvent, User.display_name)
        .join(User, User.id == DiagnosticEvent.user_id)
        .where(DiagnosticEvent.received_at >= retention_cutoff(now))
    )
    if kind is not None:
        statement = statement.where(DiagnosticEvent.kind == kind)
    if code is not None:
        statement = statement.where(DiagnosticEvent.code == code)
    if before is not None:
        statement = statement.where(DiagnosticEvent.id < before)
    rows = db.execute(
        statement.order_by(DiagnosticEvent.id.desc()).limit(limit + 1)
    ).all()
    page = rows[:limit]
    events = []
    for event, display_name in page:
        try:
            detail = json.loads(event.detail_json)
        except json.JSONDecodeError as exc:
            raise RuntimeError(
                f"diagnostic_events row {event.id} has invalid detail_json: {exc}"
            ) from exc
        if not isinstance(detail, dict):
            raise RuntimeError(
                f"diagnostic_events row {event.id} detail_json is not an object"
            )
        events.append(
            {
                "id": event.id,
                "event_id": str(event.event_id),
                "user_id": event.user_id,
                "user_display_name": display_name,
                "kind": event.kind,
                "code": event.code,
                "detail": detail,
                "from_track_id": event.from_track_id,
                "to_track_id": event.to_track_id,
                "app_version": event.app_version,
                "device_model": event.device_model,
                "android_sdk": event.android_sdk,
                "created_at_ms": event.created_at_ms,
                "received_at": _aware(event.received_at),
            }
        )
    next_before = page[-1][0].id if len(rows) > limit else None
    return {"events": events, "next_before": next_before}
