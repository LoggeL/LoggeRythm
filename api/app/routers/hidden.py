"""„Nicht interessiert": manage tracks and artists hidden from recommendations."""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Path, Response, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import HiddenRecommendation, User
from ..db.session import get_db
from ..schemas.hidden import (
    HIDDEN_ITEM_ID_MAX_LENGTH,
    HIDDEN_ITEM_ID_PATTERN,
    HiddenItemIn,
    HiddenItemOut,
    HiddenKind,
)

router = APIRouter(prefix="/api/me/hidden", tags=["hidden"])

_ITEM_ID = Path(
    min_length=1,
    max_length=HIDDEN_ITEM_ID_MAX_LENGTH,
    pattern=HIDDEN_ITEM_ID_PATTERN,
    description="Deezer track or artist id.",
)


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


@router.get("", response_model=list[HiddenItemOut])
def list_hidden(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[HiddenItemOut]:
    """Hidden tracks and artists, newest first."""
    rows = db.scalars(
        select(HiddenRecommendation)
        .where(HiddenRecommendation.user_id == user.id)
        .order_by(HiddenRecommendation.created_at.desc(), HiddenRecommendation.id.desc())
    ).all()
    return [
        HiddenItemOut(
            kind=row.kind,
            id=row.item_id,
            title=row.title,
            subtitle=row.subtitle,
            cover=row.cover_url,
            hidden_at=_utc(row.created_at),
        )
        for row in rows
    ]


@router.put("/{kind}/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def hide_item(
    kind: HiddenKind,
    body: HiddenItemIn,
    item_id: str = _ITEM_ID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Hide a track or artist from recommendations (idempotent).

    Hiding again refreshes the display snapshot but keeps the original time.
    """
    existing = db.scalar(
        select(HiddenRecommendation).where(
            HiddenRecommendation.user_id == user.id,
            HiddenRecommendation.kind == kind,
            HiddenRecommendation.item_id == item_id,
        )
    )
    if existing is None:
        db.add(
            HiddenRecommendation(
                user_id=user.id,
                kind=kind,
                item_id=item_id,
                title=body.title,
                subtitle=body.subtitle,
                cover_url=body.cover,
            )
        )
    else:
        existing.title = body.title
        existing.subtitle = body.subtitle
        existing.cover_url = body.cover
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{kind}/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def unhide_item(
    kind: HiddenKind,
    item_id: str = _ITEM_ID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Show a hidden track or artist in recommendations again (idempotent)."""
    db.execute(
        delete(HiddenRecommendation).where(
            HiddenRecommendation.user_id == user.id,
            HiddenRecommendation.kind == kind,
            HiddenRecommendation.item_id == item_id,
        )
    )
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
