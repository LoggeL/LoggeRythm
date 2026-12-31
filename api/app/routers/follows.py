"""Followed artists for the current user."""
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import FollowedArtist, RadarFollowOverride, User
from ..db.session import get_db
from ..db.upsert import upsert
from ..identifiers import is_deezer_id
from ..schemas.track import ArtistSummary
from ..services.library_pins import unpin
from ..services.radar_rotation import prune_sources

router = APIRouter(prefix="/api/me/following/artists", tags=["follows"])


def _to_summary(f: FollowedArtist) -> ArtistSummary:
    return ArtistSummary(id=f.artist_id, name=f.name, picture=f.picture_url or "")


@router.get("", response_model=list[ArtistSummary])
def list_following(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ArtistSummary]:
    rows = db.scalars(
        select(FollowedArtist)
        .where(FollowedArtist.user_id == user.id)
        .order_by(FollowedArtist.created_at.desc(), FollowedArtist.id.desc())
    ).all()
    return [_to_summary(f) for f in rows]


@router.get("/contains")
def following_contains(
    ids: str = Query(default=""),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, bool]:
    wanted = list(dict.fromkeys(i.strip() for i in ids.split(",") if i.strip()))
    if not wanted:
        return {}
    followed = set(
        db.scalars(
            select(FollowedArtist.artist_id).where(
                FollowedArtist.user_id == user.id,
                FollowedArtist.artist_id.in_(wanted),
            )
        ).all()
    )
    return {i: (i in followed) for i in wanted}


@router.put("/{artist_id}", status_code=status.HTTP_204_NO_CONTENT)
def follow_artist(
    artist_id: str,
    artist: ArtistSummary,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    if not is_deezer_id(artist_id) or artist.id != artist_id:
        raise HTTPException(
            status_code=422, detail="Die Künstler-ID muss numerisch sein und zum Pfad passen."
        )
    if len(artist.name) > 500 or len(artist.picture) > 500:
        raise HTTPException(status_code=422, detail="Künstlername oder Bildadresse zu lang.")
    upsert(
        db, FollowedArtist,
        {"user_id": user.id, "artist_id": artist_id,
         "name": artist.name, "picture_url": artist.picture or None},
        key=("user_id", "artist_id"), update=("name", "picture_url"),
    )
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{artist_id}", status_code=status.HTTP_204_NO_CONTENT)
def unfollow_artist(
    artist_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    # Also handle SQLite connections without cascading foreign keys.
    db.execute(delete(RadarFollowOverride).where(
        RadarFollowOverride.user_id == user.id, RadarFollowOverride.artist_id == artist_id,
    ))
    # A second, older follow must not bring a deliberately unfollowed target back.
    db.execute(update(RadarFollowOverride).where(
        RadarFollowOverride.user_id == user.id, RadarFollowOverride.target_id == artist_id,
    ).values(target_id=None, target_name=None))
    db.execute(
        delete(FollowedArtist).where(
            FollowedArtist.user_id == user.id,
            FollowedArtist.artist_id == artist_id,
        )
    )
    unpin(db, "artist", [artist_id], user_id=user.id)
    prune_sources(db, user.id)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
