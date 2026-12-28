"""Liked tracks for the current user."""
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask

from ..auth import get_current_user
from ..db.models import Like, StoredTrack, User
from ..db.session import get_db
from ..schemas.like import LikesRemove
from ..schemas.track import Track, load_artists
from ..services import deezer_client as dc
from ..services import cover_repair, likes_dedup
from .errors import to_http

router = APIRouter(prefix="/api/me/likes", tags=["likes"])


def _like_to_track(like: Like, stored: StoredTrack | None = None) -> Track:
    artists = load_artists(like.artists_json, like.artist)
    gain_db = (
        like.loudness_gain_db
        if like.loudness_gain_db is not None
        else (stored.loudness_gain_db if stored is not None else None)
    )
    return Track(
        id=like.deezer_id,
        title=like.title,
        artist=like.artist,
        artist_id=artists[0].id if artists else "",
        artists=artists,
        album=like.album,
        album_id=like.album_id,
        cover=like.cover_url or "",
        duration_sec=like.duration_sec,
        preview_url=None,
        isrc=like.isrc or "",
        loudness_gain_db=gain_db,
        loudness_lufs=stored.loudness_lufs if stored is not None else None,
        loudness_peak=stored.loudness_peak if stored is not None else None,
        bpm=stored.bpm if stored is not None else None,
    )


@router.get("", response_model=list[Track])
def list_likes(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    offset: Annotated[int, Query(ge=0, le=2_147_483_647)] = 0,
    limit: Annotated[int | None, Query(ge=1, le=1_000)] = None,
) -> list[Track]:
    # Keep full-list clients unchanged. Android Auto opens one range at a
    # time, so simultaneous likes also need a deterministic tie breaker.
    query = (
        select(Like)
        .where(Like.user_id == user.id)
        .order_by(Like.created_at.desc(), Like.id.desc())
        .offset(offset)
    )
    if limit is not None:
        query = query.limit(limit)
    likes = list(db.scalars(query).all())
    if not likes:
        return []
    ids = {li.deezer_id for li in likes}
    stored_by_id = {
        row.deezer_id: row
        for row in db.scalars(
            select(StoredTrack).where(StoredTrack.deezer_id.in_(ids))
        ).all()
    }
    return [_like_to_track(li, stored_by_id.get(li.deezer_id)) for li in likes]


@router.get("/contains")
def likes_contains(
    ids: str = Query(default=""),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, bool]:
    wanted = [i for i in ids.split(",") if i]
    if not wanted:
        return {}
    try:
        return likes_dedup.likes_contains_deduped(db, user.id, wanted)
    except dc.DeezerClientError as exc:
        raise to_http(exc) from exc


@router.post("/remove", status_code=status.HTTP_204_NO_CONTENT)
def remove_likes(
    body: LikesRemove,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Atomically unlike several liked tracks (and their alternate releases).

    If any ID is not liked, nothing is removed and the 404 names those IDs.
    """
    try:
        likes_dedup.remove_deduped_likes(db, user.id, body.deezer_ids)
    except likes_dedup.LikesNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/{deezer_id}", status_code=status.HTTP_204_NO_CONTENT)
def add_like(
    deezer_id: str,
    track: Track,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    try:
        like = likes_dedup.upsert_deduped_like(db, user.id, deezer_id, track)
    except dc.DeezerClientError as exc:
        raise to_http(exc) from exc
    background = None
    if not like.cover_url:
        key = cover_repair.TrackCoverKey(
            like.deezer_id, like.title, like.artist, like.album, like.album_id
        )
        if key.eligible():
            background = BackgroundTask(cover_repair.repair_track_covers, db.get_bind().engine, (key,))
    return Response(status_code=status.HTTP_204_NO_CONTENT, background=background)


@router.delete("/{deezer_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_like(
    deezer_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    try:
        likes_dedup.remove_deduped_like(db, user.id, deezer_id)
    except dc.DeezerClientError as exc:
        raise to_http(exc) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)
