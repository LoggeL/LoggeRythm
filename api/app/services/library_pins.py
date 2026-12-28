"""Pin bookkeeping shared by the pins router and library removal paths.

SQLite runs without ``PRAGMA foreign_keys`` and pins reference their target by
``(kind, item_id)`` only, so nothing cascades. Every path that removes an item
from someone's library unpins it explicitly in the same transaction; the pin
listing treats a leftover pin as a bug: it deletes it and logs it at ERROR
level (see routers/library_pins.py), never serves or skips it quietly.
"""
from collections.abc import Iterable
from dataclasses import dataclass

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..db.models import (
    FollowedArtist,
    LibraryPin,
    Like,
    Playlist,
    PlaylistFolder,
    PlaylistFolderEntry,
    PlaylistTrack,
    SavedAlbum,
    User,
)
from ..identifiers import is_row_id
from ..schemas.library_pin import LIKED_PIN_ITEM_ID, LibraryPinKind
from .playlist_folders import library_playlist_ids

LIKED_TITLE = "Lieblingstitel"


@dataclass(frozen=True)
class PinTarget:
    """Display snapshot of a pin target in the user's library."""

    title: str
    subtitle: str
    cover: str | None
    item_count: int | None


def unpin(
    db: Session,
    kind: LibraryPinKind,
    item_ids: Iterable[str | int],
    *,
    user_id: int | None,
) -> None:
    """Delete pins of these targets; ``user_id=None`` unpins for every user.

    Positions of the remaining pins keep their relative order; gaps are fine
    because every reader orders by ``(position, id)``.
    """
    ids = [str(item_id) for item_id in item_ids]
    if not ids:
        return
    statement = delete(LibraryPin).where(
        LibraryPin.kind == kind, LibraryPin.item_id.in_(ids)
    )
    if user_id is not None:
        statement = statement.where(LibraryPin.user_id == user_id)
    db.execute(statement)


def purge_user_pins(db: Session, user_id: int) -> None:
    """Delete every pin of the user (account deletion)."""
    db.execute(delete(LibraryPin).where(LibraryPin.user_id == user_id))


def _int_ids(item_ids: Iterable[str]) -> list[int]:
    # Corrupt legacy IDs cannot name a row. Let the orphan check report them.
    return [int(item_id) for item_id in item_ids if is_row_id(item_id)]


def resolve_targets(
    db: Session,
    user: User,
    refs: Iterable[tuple[str, str]],
) -> dict[tuple[str, str], PinTarget]:
    """Display snapshots of the refs that are in the user's library.

    A ref whose target is missing (or not the user's) is absent from the
    result; callers decide whether that is a 404 or a corrupt pin.
    """
    by_kind: dict[str, set[str]] = {}
    for kind, item_id in refs:
        by_kind.setdefault(kind, set()).add(item_id)
    found: dict[tuple[str, str], PinTarget] = {}

    playlist_ids = set(_int_ids(by_kind.get("playlist", ())))
    if playlist_ids:
        accessible = playlist_ids & library_playlist_ids(db, user.id)
        if accessible:
            playlists = db.scalars(select(Playlist).where(Playlist.id.in_(accessible))).all()
            track_counts = {
                pid: int(count)
                for pid, count in db.execute(
                    select(PlaylistTrack.playlist_id, func.count(PlaylistTrack.id))
                    .where(PlaylistTrack.playlist_id.in_(accessible))
                    .group_by(PlaylistTrack.playlist_id)
                ).all()
            }
            owners = {
                owner.id: owner
                for owner in db.scalars(
                    select(User).where(User.id.in_({pl.user_id for pl in playlists}))
                ).all()
            }
            for pl in playlists:
                owner = owners.get(pl.user_id)
                if owner is None:
                    raise RuntimeError(
                        f"Playlist {pl.id} references missing owner user {pl.user_id}"
                    )
                found[("playlist", str(pl.id))] = PinTarget(
                    title=pl.name,
                    # The owner may have no public name. Never use their email.
                    subtitle=owner.display_name if owner.display_name is not None else "",
                    cover=pl.cover_url,
                    item_count=track_counts.get(pl.id, 0),
                )

    folder_ids = set(_int_ids(by_kind.get("folder", ())))
    if folder_ids:
        folders = db.scalars(
            select(PlaylistFolder).where(
                PlaylistFolder.user_id == user.id, PlaylistFolder.id.in_(folder_ids)
            )
        ).all()
        entry_counts = {
            folder_id: int(count)
            for folder_id, count in db.execute(
                select(PlaylistFolderEntry.folder_id, func.count(PlaylistFolderEntry.id))
                .where(PlaylistFolderEntry.folder_id.in_([f.id for f in folders]))
                .group_by(PlaylistFolderEntry.folder_id)
            ).all()
        }
        for folder in folders:
            found[("folder", str(folder.id))] = PinTarget(
                title=folder.name,
                subtitle="",
                cover=None,
                item_count=entry_counts.get(folder.id, 0),
            )

    album_ids = by_kind.get("album", set())
    if album_ids:
        for album in db.scalars(
            select(SavedAlbum).where(
                SavedAlbum.user_id == user.id, SavedAlbum.album_id.in_(album_ids)
            )
        ).all():
            found[("album", album.album_id)] = PinTarget(
                title=album.title,
                subtitle=album.artist,
                cover=album.cover_url,
                item_count=album.track_count,
            )

    artist_ids = by_kind.get("artist", set())
    if artist_ids:
        for artist in db.scalars(
            select(FollowedArtist).where(
                FollowedArtist.user_id == user.id, FollowedArtist.artist_id.in_(artist_ids)
            )
        ).all():
            found[("artist", artist.artist_id)] = PinTarget(
                title=artist.name,
                subtitle="",
                cover=artist.picture_url,
                item_count=None,
            )

    if LIKED_PIN_ITEM_ID in by_kind.get("liked", set()):
        likes = db.execute(
            select(func.count(Like.id)).where(Like.user_id == user.id)
        ).scalar_one()
        found[("liked", LIKED_PIN_ITEM_ID)] = PinTarget(
            title=LIKED_TITLE,
            subtitle="",
            cover=None,
            item_count=int(likes),
        )

    return found
