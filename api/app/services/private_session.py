"""Private listening session ("Private Sitzung").

While a user's private session is active the server does not record their
plays (Insights, Wrapped, "Auf Dauerschleife", personal mixes all read the
``plays`` table) and hides them from the friends activity feed. The session is
stored per user with an expiry, so every client (Android, web, Connect) is
covered by one switch and it ends on its own after ``PRIVATE_SESSION_DURATION``.

Plays can arrive long after they happened: the Android playback journal keeps
offline plays and retries them for up to a week. Whether a play is private is
therefore decided by the instant it was played, against every session interval
the user had (``PrivateSessionInterval``), never by the session state at
delivery time. ``User.private_session_until`` stays the current session's
expiry (settings, friends activity).
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, exists, select
from sqlalchemy.orm import Session

from ..db.models import PrivateSessionInterval, User

PRIVATE_SESSION_DURATION = timedelta(hours=6)

# Intervals are needed only as long as a late play can still arrive (the stats
# router rejects plays older than this); older ones are pruned on each toggle.
PRIVATE_SESSION_INTERVAL_RETENTION = timedelta(days=8)


def _utc_now_naive() -> datetime:
    # Stored as naive UTC like the other account timestamps (see auth.revoke_sessions).
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


def _naive_utc(value: datetime) -> datetime:
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def private_session_until(user: User, now: datetime | None = None) -> datetime | None:
    """Expiry (aware UTC) of the user's active private session, or ``None`` if off/expired."""
    until = user.private_session_until
    if until is None:
        return None
    current = _naive_utc(now) if now is not None else _utc_now_naive()
    until = _naive_utc(until)
    if until <= current:
        return None
    return until.replace(tzinfo=timezone.utc)


def private_session_active(user: User, now: datetime | None = None) -> bool:
    return private_session_until(user, now) is not None


def _current_interval(db: Session, user: User) -> PrivateSessionInterval:
    """The interval of the session ``user.private_session_until`` describes (created if missing).

    Sessions started before intervals existed have only ``private_session_until``;
    their start is exactly ``PRIVATE_SESSION_DURATION`` earlier.
    """
    until = user.private_session_until
    if until is None:
        raise RuntimeError(f"User {user.id} has no private session to look up")
    until = _naive_utc(until)
    # Sessions are configured without autoflush; an interval added earlier in
    # this unit of work must be found too.
    db.flush()
    row = db.scalar(
        select(PrivateSessionInterval)
        .where(
            PrivateSessionInterval.user_id == user.id,
            PrivateSessionInterval.ended_at == until,
        )
        .order_by(PrivateSessionInterval.id.desc())
        .limit(1)
    )
    if row is None:
        row = PrivateSessionInterval(
            user_id=user.id,
            started_at=until - PRIVATE_SESSION_DURATION,
            ended_at=until,
        )
        db.add(row)
    return row


def _prune(db: Session, user: User, current: datetime) -> None:
    db.execute(
        delete(PrivateSessionInterval).where(
            PrivateSessionInterval.user_id == user.id,
            PrivateSessionInterval.ended_at < current - PRIVATE_SESSION_INTERVAL_RETENTION,
        )
    )


def start_private_session(db: Session, user: User, now: datetime | None = None) -> None:
    """(Re)start the private session; it ends ``PRIVATE_SESSION_DURATION`` from now.

    Restarting a running session extends its interval instead of opening a new one.
    """
    current = _naive_utc(now) if now is not None else _utc_now_naive()
    until = current + PRIVATE_SESSION_DURATION
    # Materialize a pre-interval session before its expiry is overwritten.
    previous = _current_interval(db, user) if user.private_session_until is not None else None
    if previous is not None and private_session_active(user, current):
        previous.ended_at = until
    else:
        db.add(PrivateSessionInterval(user_id=user.id, started_at=current, ended_at=until))
    user.private_session_until = until
    _prune(db, user, current)


def end_private_session(db: Session, user: User, now: datetime | None = None) -> None:
    """Switch the session off now; plays from now on are recorded again."""
    current = _naive_utc(now) if now is not None else _utc_now_naive()
    if private_session_active(user, current):
        _current_interval(db, user).ended_at = current
    user.private_session_until = None
    _prune(db, user, current)


def was_private_at(db: Session, user: User, played_at: datetime) -> bool:
    """Whether ``played_at`` falls inside one of the user's private sessions."""
    instant = _naive_utc(played_at)
    db.flush()
    if db.scalar(
        select(
            exists().where(
                PrivateSessionInterval.user_id == user.id,
                PrivateSessionInterval.started_at <= instant,
                PrivateSessionInterval.ended_at > instant,
            )
        )
    ):
        return True
    # A session started before intervals existed and never toggled since has
    # no interval row yet; its window is still known from the expiry.
    until = user.private_session_until
    if until is None:
        return False
    until = _naive_utc(until)
    return until - PRIVATE_SESSION_DURATION <= instant < until
