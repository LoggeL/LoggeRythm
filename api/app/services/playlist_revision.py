"""Allocate one revision per committed change, including simultaneous writers."""
from sqlalchemy import update
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import set_committed_value

from ..db.models import Playlist


class PlaylistChanged(Exception):
    """The playlist disappeared or its entry snapshot has become stale."""


def advance_revision(
    db: Session, playlist: Playlist, *, expected_revision: int | None = None
) -> int:
    """Claim the revision in the same transaction as the caller's edits.

    Check snapshot-based changes before flushing their pending deletes/reorders.
    Other edits (e.g. a name and a description) can both commit, each with a
    distinct database-assigned revision even if they read the same old value.
    """
    statement = update(Playlist).where(Playlist.id == playlist.id)
    if expected_revision is not None:
        statement = statement.where(Playlist.revision == expected_revision)
    with db.no_autoflush:
        revision = db.scalar(
            statement.values(revision=Playlist.revision + 1)
            .returning(Playlist.revision)
            .execution_options(synchronize_session=False)
        )
    if revision is None:
        db.rollback()
        raise PlaylistChanged("Playlist wurde geändert oder gelöscht. Bitte neu laden.")
    # SessionLocal keeps ORM objects across commits. Avoid writing the value
    # back during flush or exposing a stale revision in the response.
    set_committed_value(playlist, "revision", revision)
    return revision
