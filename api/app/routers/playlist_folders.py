"""Playlist folders: a private grouping of the user's library playlists.

Folders never own or alter playlists. A playlist sits in at most one of the
user's folders; deleting a folder returns its playlists to the top level.
"""
from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import PlaylistFolder, PlaylistFolderEntry, User
from ..db.session import get_db
from ..schemas.playlist_folder import (
    PlaylistFolderCreate,
    PlaylistFolderOrder,
    PlaylistFolderOut,
    PlaylistFolderPlaylistOrder,
    PlaylistFolderUpdate,
)
from ..services.library_pins import unpin
from ..services.playlist_folders import library_playlist_ids

router = APIRouter(prefix="/api/playlist-folders", tags=["playlist-folders"])


def _require_folder(db: Session, folder_id: int, user: User) -> PlaylistFolder:
    folder = db.get(PlaylistFolder, folder_id)
    if folder is None or folder.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Ordner nicht gefunden.",
        )
    return folder


def _folders_out(db: Session, user: User) -> list[PlaylistFolderOut]:
    folders = list(
        db.scalars(
            select(PlaylistFolder)
            .where(PlaylistFolder.user_id == user.id)
            .order_by(PlaylistFolder.position, PlaylistFolder.id)
        ).all()
    )
    entries = list(
        db.scalars(
            select(PlaylistFolderEntry)
            .where(PlaylistFolderEntry.user_id == user.id)
            .order_by(PlaylistFolderEntry.position, PlaylistFolderEntry.id)
        ).all()
    )
    accessible = library_playlist_ids(db, user.id)
    by_folder: dict[int, list[int]] = {folder.id: [] for folder in folders}
    for entry in entries:
        if entry.folder_id not in by_folder:
            raise RuntimeError(
                f"Playlist folder entry {entry.id} of user {user.id} references "
                f"folder {entry.folder_id}, which is not one of the user's folders"
            )
        if entry.playlist_id not in accessible:
            raise RuntimeError(
                f"Playlist folder {entry.folder_id} of user {user.id} still holds "
                f"playlist {entry.playlist_id}, which is no longer in the user's "
                "library; a playlist removal path did not detach it"
            )
        by_folder[entry.folder_id].append(entry.playlist_id)
    return [
        PlaylistFolderOut(
            id=folder.id,
            name=folder.name,
            position=folder.position,
            playlist_ids=by_folder[folder.id],
            created_at=folder.created_at,
        )
        for folder in folders
    ]


def _folder_out(db: Session, folder: PlaylistFolder, user: User) -> PlaylistFolderOut:
    for item in _folders_out(db, user):
        if item.id == folder.id:
            return item
    raise RuntimeError(f"Playlist folder {folder.id} vanished while building its response")


@router.get("", response_model=list[PlaylistFolderOut])
def list_folders(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[PlaylistFolderOut]:
    return _folders_out(db, user)


@router.post("", response_model=PlaylistFolderOut, status_code=status.HTTP_201_CREATED)
def create_folder(
    body: PlaylistFolderCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PlaylistFolderOut:
    last = db.scalar(
        select(func.max(PlaylistFolder.position)).where(PlaylistFolder.user_id == user.id)
    )
    folder = PlaylistFolder(
        user_id=user.id,
        name=body.name,
        position=0 if last is None else int(last) + 1,
    )
    db.add(folder)
    db.commit()
    db.refresh(folder)
    return _folder_out(db, folder, user)


@router.put("/order", response_model=list[PlaylistFolderOut])
def reorder_folders(
    body: PlaylistFolderOrder,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[PlaylistFolderOut]:
    folders = {
        folder.id: folder
        for folder in db.scalars(
            select(PlaylistFolder).where(PlaylistFolder.user_id == user.id)
        ).all()
    }
    if len(set(body.folder_ids)) != len(body.folder_ids) or set(body.folder_ids) != set(
        folders
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Die Reihenfolge muss jeden deiner Ordner genau einmal enthalten.",
        )
    for position, folder_id in enumerate(body.folder_ids):
        folders[folder_id].position = position
    db.commit()
    return _folders_out(db, user)


@router.patch("/{folder_id}", response_model=PlaylistFolderOut)
def rename_folder(
    folder_id: int,
    body: PlaylistFolderUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PlaylistFolderOut:
    folder = _require_folder(db, folder_id, user)
    folder.name = body.name
    db.commit()
    return _folder_out(db, folder, user)


@router.delete("/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_folder(
    folder_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Delete the folder; its playlists return to the top level untouched."""
    folder = _require_folder(db, folder_id, user)
    for entry in db.scalars(
        select(PlaylistFolderEntry).where(PlaylistFolderEntry.folder_id == folder.id)
    ).all():
        db.delete(entry)
    unpin(db, "folder", [folder.id], user_id=user.id)
    db.delete(folder)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/{folder_id}/order", response_model=PlaylistFolderOut)
def reorder_folder_playlists(
    folder_id: int,
    body: PlaylistFolderPlaylistOrder,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PlaylistFolderOut:
    """Set the order of the playlists inside one folder (every playlist exactly once)."""
    folder = _require_folder(db, folder_id, user)
    entries = {
        entry.playlist_id: entry
        for entry in db.scalars(
            select(PlaylistFolderEntry).where(PlaylistFolderEntry.folder_id == folder.id)
        ).all()
    }
    if len(set(body.playlist_ids)) != len(body.playlist_ids) or set(
        body.playlist_ids
    ) != set(entries):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Die Reihenfolge muss jede Playlist dieses Ordners genau einmal enthalten.",
        )
    for position, playlist_id in enumerate(body.playlist_ids):
        entries[playlist_id].position = position
    db.commit()
    return _folder_out(db, folder, user)


@router.put("/{folder_id}/playlists/{playlist_id}", response_model=list[PlaylistFolderOut])
def move_playlist_into_folder(
    folder_id: int,
    playlist_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[PlaylistFolderOut]:
    """Put a library playlist into the folder, moving it out of any other folder."""
    folder = _require_folder(db, folder_id, user)
    if playlist_id not in library_playlist_ids(db, user.id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Playlist nicht in deiner Mediathek.",
        )
    entry = db.scalar(
        select(PlaylistFolderEntry).where(
            PlaylistFolderEntry.user_id == user.id,
            PlaylistFolderEntry.playlist_id == playlist_id,
        )
    )
    if entry is not None and entry.folder_id == folder.id:
        return _folders_out(db, user)
    last = db.scalar(
        select(func.max(PlaylistFolderEntry.position)).where(
            PlaylistFolderEntry.folder_id == folder.id
        )
    )
    position = 0 if last is None else int(last) + 1
    if entry is None:
        db.add(
            PlaylistFolderEntry(
                folder_id=folder.id,
                user_id=user.id,
                playlist_id=playlist_id,
                position=position,
            )
        )
    else:
        entry.folder_id = folder.id
        entry.position = position
    db.commit()
    return _folders_out(db, user)


@router.delete(
    "/{folder_id}/playlists/{playlist_id}", response_model=PlaylistFolderOut
)
def remove_playlist_from_folder(
    folder_id: int,
    playlist_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PlaylistFolderOut:
    """Return the playlist to the top level of the library."""
    folder = _require_folder(db, folder_id, user)
    entry = db.scalar(
        select(PlaylistFolderEntry).where(
            PlaylistFolderEntry.folder_id == folder.id,
            PlaylistFolderEntry.playlist_id == playlist_id,
        )
    )
    if entry is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Playlist liegt nicht in diesem Ordner.",
        )
    db.delete(entry)
    db.commit()
    return _folder_out(db, folder, user)
