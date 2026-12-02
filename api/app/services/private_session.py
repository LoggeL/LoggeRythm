"""Private listening session ("Private Sitzung").

While a user's private session is active the server does not record their
plays (Insights, Wrapped, "Auf Dauerschleife", personal mixes all read the
``plays`` table) and hides them from the friends activity feed. The session is
stored per user with an expiry, so every client (Android, web, Connect) is
covered by one switch and it ends on its own after ``PRIVATE_SESSION_DURATION``.

Plays can be uploaded long after they were heard (the Android playback journal
queues them offline for up to a week), so every session is also kept as a
:class:`PrivateSessionInterval` and a play is private when its *play time*
falls into one (:func:`was_private_at`), not when a session happens to be
active on upload.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, exists, select
from sqlalchemy.orm import Session

from ..db.models import PrivateSessionInterval, User

PRIVATE_SESSION_DURATION = timedelta(hours=6)

# Accepted client play times (POST /api/me/plays?played_at_ms=…): the Android
# journal keeps events for 7 days and allows 5 minutes of future skew against
# the device clock; the extra minutes absorb device/server clock drift.
PLAYED_AT_CLOCK_SKEW = timedelta(minutes=10)
PLAYED_AT_MAX_AGE = timedelta(days=7) + PLAYED_AT_CLOCK_SKEW
# Intervals are needed exactly as long as a play inside them can still arrive.
INTERVAL_RETENTION = PLAYED_AT_MAX_AGE


def _utc_now_naive() -> datetime:
    # Stored as naive UTC like the other account timestamps (see auth.revoke_sessions).
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


def _naive_utc(value: datetime | None) -> datetime:
    current = value if value is not None else _utc_now_naive()
    if current.tzinfo is not None:
        current = current.astimezone(timezone.utc).replace(tzinfo=None)
    return current


def private_session_until(user: User, now: datetime | None = None) -> datetime | None:
    """Expiry (aware UTC) of the user's active private session, or ``None`` if off/expired."""
    until = user.private_session_until
    if until is None:
        return None
    current = _naive_utc(now)
    until = _naive_utc(until)
    if until <= current:
        return None
    return until.replace(tzinfo=timezone.utc)


def private_session_active(user: User, now: datetime | None = None) -> bool:
    return private_session_until(user, now) is not None


def _require_persisted(user: User) -> int:
    if user.id is None:
        raise RuntimeError("Private session needs a persisted user, but user.id is None")
    return user.id


def _open_interval(db: Session, user_id: int, current: datetime) -> PrivateSessionInterval | None:
    return db.scalars(
        select(PrivateSessionInterval)
        .where(
            PrivateSessionInterval.user_id == user_id,
            PrivateSessionInterval.started_at <= current,
            PrivateSessionInterval.ended_at > current,
        )
        .order_by(PrivateSessionInterval.ended_at.desc())
        .limit(1)
    ).first()


def start_private_session(db: Session, user: User, now: datetime | None = None) -> None:
    """(Re)start the private session; it ends ``PRIVATE_SESSION_DURATION`` from now.

    A restart while a session runs extends that session's interval, so the
    whole stretch stays one private interval.
    """
    user_id = _require_persisted(user)
    current = _naive_utc(now)
    until = current + PRIVATE_SESSION_DURATION
    db.execute(
        delete(PrivateSessionInterval).where(
            PrivateSessionInterval.user_id == user_id,
            PrivateSessionInterval.ended_at < current - INTERVAL_RETENTION,
        )
    )
    running = _open_interval(db, user_id, current)
    if running is None:
        db.add(PrivateSessionInterval(user_id=user_id, started_at=current, ended_at=until))
    else:
        running.ended_at = until
    user.private_session_until = until
    # Sessions may run with autoflush off: make the interval visible to the
    # next query in this transaction (a restart or end right after).
    db.flush()


def end_private_session(db: Session, user: User, now: datetime | None = None) -> None:
    """End the session now; plays heard until this instant stay private."""
    user_id = _require_persisted(user)
    current = _naive_utc(now)
    running = _open_interval(db, user_id, current)
    if running is not None:
        running.ended_at = current
    user.private_session_until = None
    db.flush()


def was_private_at(db: Session, user: User, played_at: datetime) -> bool:
    """True when ``played_at`` lies in one of the user's private sessions."""
    user_id = _require_persisted(user)
    instant = _naive_utc(played_at)
    until = user.private_session_until
    if until is not None:
        # A session started before intervals were recorded has no row; its
        # last (re)start was exactly PRIVATE_SESSION_DURATION before expiry.
        until = _naive_utc(until)
        if until - PRIVATE_SESSION_DURATION <= instant < until:
            return True
    return bool(
        db.scalar(
            select(
                exists().where(
                    PrivateSessionInterval.user_id == user_id,
                    PrivateSessionInterval.started_at <= instant,
                    PrivateSessionInterval.ended_at > instant,
                )
            )
        )
    )
