"""Folder bookkeeping shared by the folder router and playlist lifecycle paths.

SQLite runs without ``PRAGMA foreign_keys``, so the ``ON DELETE CASCADE`` on
``playlist_folder_entries`` is not enforced there. Every path that removes a
playlist from someone's library therefore detaches it explicitly; the folder
listing treats a leftover entry as a bug and fails loudly.
"""
from collections.abc import Iterable

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from ..db.models import (
    Playlist,
    PlaylistCollaborator,
    PlaylistFolder,
    PlaylistFolderEntry,
)


def library_playlist_ids(db: Session, user_id: int) -> set[int]:
    """Ids of every playlist in the user's library: owned or collaborated."""
    collab_ids = select(PlaylistCollaborator.playlist_id).where(
        PlaylistCollaborator.user_id == user_id
    )
    return set(
        db.scalars(
            select(Playlist.id).where(
                or_(Playlist.user_id == user_id, Playlist.id.in_(collab_ids))
            )
        ).all()
    )


def detach_playlists(db: Session, playlist_ids: Iterable[int]) -> None:
    """Remove the playlists from every user's folders (playlist deleted)."""
    ids = list(playlist_ids)
    if not ids:
        return
    db.execute(delete(PlaylistFolderEntry).where(PlaylistFolderEntry.playlist_id.in_(ids)))


def detach_playlist_for_user(db: Session, user_id: int, playlist_id: int) -> None:
    """Remove one playlist from one user's folders (they left or were removed)."""
    db.execute(
        delete(PlaylistFolderEntry).where(
            PlaylistFolderEntry.user_id == user_id,
            PlaylistFolderEntry.playlist_id == playlist_id,
        )
    )


def purge_user_folders(db: Session, user_id: int) -> None:
    """Delete the user's folders and their entries (account deletion)."""
    db.execute(delete(PlaylistFolderEntry).where(PlaylistFolderEntry.user_id == user_id))
    db.execute(delete(PlaylistFolder).where(PlaylistFolder.user_id == user_id))
