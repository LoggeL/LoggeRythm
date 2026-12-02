"""Private listening session ("Private Sitzung").

While a user's private session is active the server does not record their
plays (Insights, Wrapped, "Auf Dauerschleife", personal mixes all read the
``plays`` table) and hides them from the friends activity feed. The session is
stored per user with an expiry, so every client (Android, web, Connect) is
covered by one switch and it ends on its own after ``PRIVATE_SESSION_DURATION``.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from ..db.models import User

PRIVATE_SESSION_DURATION = timedelta(hours=6)


def _utc_now_naive() -> datetime:
    # Stored as naive UTC like the other account timestamps (see auth.revoke_sessions).
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


def private_session_until(user: User, now: datetime | None = None) -> datetime | None:
    """Expiry (aware UTC) of the user's active private session, or ``None`` if off/expired."""
    until = user.private_session_until
    if until is None:
        return None
    current = now if now is not None else _utc_now_naive()
    if current.tzinfo is not None:
        current = current.astimezone(timezone.utc).replace(tzinfo=None)
    if until.tzinfo is not None:
        until = until.astimezone(timezone.utc).replace(tzinfo=None)
    if until <= current:
        return None
    return until.replace(tzinfo=timezone.utc)


def private_session_active(user: User, now: datetime | None = None) -> bool:
    return private_session_until(user, now) is not None


def start_private_session(user: User, now: datetime | None = None) -> None:
    """(Re)start the private session; it ends ``PRIVATE_SESSION_DURATION`` from now."""
    current = now if now is not None else _utc_now_naive()
    if current.tzinfo is not None:
        current = current.astimezone(timezone.utc).replace(tzinfo=None)
    user.private_session_until = current + PRIVATE_SESSION_DURATION


def end_private_session(user: User) -> None:
    user.private_session_until = None
