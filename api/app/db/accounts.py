"""Coordinate account-scoped writes with settings changes and deletion."""
from sqlalchemy.orm import Session

from .models import User
from .session import begin_sqlite_write


def lock_account(db: Session, user: User) -> User | None:
    """Re-read under the write lock. Reject a deleted, replaced or reclassified account."""
    begin_sqlite_write(db)
    # populate_existing refreshes the same ORM object, so cache the expected
    # identity first. SQLite reads DateTime values back as naive UTC.
    created, was_admin = user.created_at, user.is_admin
    current = db.get(User, user.id, populate_existing=True, with_for_update=True)
    if (
        current is None
        or current.created_at.replace(tzinfo=None) != created.replace(tzinfo=None)
        or current.is_admin != was_admin
    ):
        return None
    return current
