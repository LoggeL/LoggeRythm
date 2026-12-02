"""Albums the current user saved to their library ("Gespeicherte Alben")."""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import SavedAlbum, User
from ..db.session import get_db
from ..schemas.saved_album import SavedAlbumIn, SavedAlbumOut
from ..services.library_pins import unpin

router = APIRouter(prefix="/api/me/albums", tags=["saved-albums"])

CONTAINS_MAX_IDS = 100
_ALBUM_ID_MAX_LENGTH = 32


def _validated_album_id(album_id: str) -> str:
    if not album_id.isdigit() or len(album_id) > _ALBUM_ID_MAX_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Ungültige Album-ID {album_id!r}: erwartet wird eine numerische Deezer-ID.",
        )
    return album_id


def _to_out(row: SavedAlbum) -> SavedAlbumOut:
    return SavedAlbumOut(
        id=row.album_id,
        title=row.title,
        artist=row.artist,
        artist_id=row.artist_id,
        cover=row.cover_url or "",
        release_date=row.release_date,
        track_count=row.track_count,
        saved_at=row.created_at,
    )


@router.get("", response_model=list[SavedAlbumOut])
def list_saved_albums(
    sort: Literal["recent", "alpha", "artist"] = Query(default="recent"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[SavedAlbumOut]:
    query = select(SavedAlbum).where(SavedAlbum.user_id == user.id)
    if sort == "alpha":
        query = query.order_by(func.lower(SavedAlbum.title), SavedAlbum.id)
    elif sort == "artist":
        query = query.order_by(
            func.lower(SavedAlbum.artist), func.lower(SavedAlbum.title), SavedAlbum.id
        )
    else:
        query = query.order_by(SavedAlbum.created_at.desc(), SavedAlbum.id.desc())
    return [_to_out(row) for row in db.scalars(query).all()]


@router.get("/contains")
def saved_albums_contains(
    ids: str = Query(default=""),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, bool]:
    wanted = [i.strip() for i in ids.split(",") if i.strip()]
    if len(wanted) > CONTAINS_MAX_IDS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Zu viele Album-IDs ({len(wanted)}): höchstens {CONTAINS_MAX_IDS} pro Anfrage.",
        )
    for album_id in wanted:
        _validated_album_id(album_id)
    if not wanted:
        return {}
    saved = set(
        db.scalars(
            select(SavedAlbum.album_id).where(
                SavedAlbum.user_id == user.id,
                SavedAlbum.album_id.in_(wanted),
            )
        ).all()
    )
    return {i: (i in saved) for i in wanted}


@router.put("/{album_id}", status_code=status.HTTP_204_NO_CONTENT)
def save_album(
    album_id: str,
    album: SavedAlbumIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    album_id = _validated_album_id(album_id)
    existing = db.scalar(
        select(SavedAlbum).where(
            SavedAlbum.user_id == user.id,
            SavedAlbum.album_id == album_id,
        )
    )
    if existing is None:
        db.add(
            SavedAlbum(
                user_id=user.id,
                album_id=album_id,
                title=album.title,
                artist=album.artist,
                artist_id=album.artist_id,
                cover_url=album.cover or None,
                release_date=album.release_date,
                track_count=album.track_count,
            )
        )
    else:
        # Idempotent: refresh the metadata snapshot but keep the original save time.
        existing.title = album.title
        existing.artist = album.artist
        existing.artist_id = album.artist_id
        existing.cover_url = album.cover or None
        existing.release_date = album.release_date
        existing.track_count = album.track_count
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{album_id}", status_code=status.HTTP_204_NO_CONTENT)
def unsave_album(
    album_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    album_id = _validated_album_id(album_id)
    db.execute(
        delete(SavedAlbum).where(
            SavedAlbum.user_id == user.id,
            SavedAlbum.album_id == album_id,
        )
    )
    unpin(db, "album", [album_id], user_id=user.id)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
