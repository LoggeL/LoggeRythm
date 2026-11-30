"""Named filename templates for song and playlist downloads (per user)."""
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import DownloadTemplate, User
from ..db.session import get_db
from ..schemas.download_template import (
    DownloadPlaceholder,
    DownloadTemplateCreate,
    DownloadTemplateList,
    DownloadTemplateOut,
    DownloadTemplateUpdate,
)
from ..services.download_templates import (
    BUILTIN_PLAYLIST_PATTERN,
    BUILTIN_TRACK_PATTERN,
    PLAYLIST_ONLY_PLACEHOLDERS,
    PLAYLIST_PLACEHOLDERS,
)

router = APIRouter(prefix="/api/me/download-templates", tags=["download-templates"])


def _out(template: DownloadTemplate) -> DownloadTemplateOut:
    return DownloadTemplateOut(
        id=template.id,
        name=template.name,
        track_pattern=template.track_pattern,
        playlist_pattern=template.playlist_pattern,
        is_default=template.is_default,
    )


def _owned(db: Session, user: User, template_id: int) -> DownloadTemplate:
    template = db.get(DownloadTemplate, template_id)
    if template is None or template.user_id != user.id:
        raise HTTPException(status_code=404, detail="Download-Vorlage nicht gefunden.")
    return template


def _ensure_unique_name(db: Session, user: User, name: str, exclude_id: int | None) -> None:
    query = select(DownloadTemplate.id).where(
        DownloadTemplate.user_id == user.id,
        DownloadTemplate.name == name,
    )
    if exclude_id is not None:
        query = query.where(DownloadTemplate.id != exclude_id)
    if db.scalar(query) is not None:
        raise HTTPException(
            status_code=409,
            detail=f"Es gibt bereits eine Download-Vorlage namens „{name}“.",
        )


def _clear_other_defaults(db: Session, user: User, keep_id: int | None) -> None:
    query = update(DownloadTemplate).where(DownloadTemplate.user_id == user.id)
    if keep_id is not None:
        query = query.where(DownloadTemplate.id != keep_id)
    db.execute(query.values(is_default=False))


def resolve_patterns(
    db: Session, user: User, template_id: int | None
) -> tuple[str, str]:
    """``(track_pattern, playlist_pattern)`` for a download.

    An explicit ``template_id`` must belong to the user (404 otherwise). Without
    one, the user's default template applies; a user without a default template
    gets the documented built-in patterns.
    """
    if template_id is not None:
        template = _owned(db, user, template_id)
        return template.track_pattern, template.playlist_pattern
    defaults = list(
        db.scalars(
            select(DownloadTemplate).where(
                DownloadTemplate.user_id == user.id,
                DownloadTemplate.is_default.is_(True),
            )
        )
    )
    if len(defaults) > 1:
        raise HTTPException(
            status_code=500,
            detail=(
                f"Benutzer {user.id} hat {len(defaults)} Standard-Download-Vorlagen; "
                "erwartet ist höchstens eine."
            ),
        )
    if defaults:
        return defaults[0].track_pattern, defaults[0].playlist_pattern
    return BUILTIN_TRACK_PATTERN, BUILTIN_PLAYLIST_PATTERN


@router.get("", response_model=DownloadTemplateList)
def list_download_templates(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DownloadTemplateList:
    """The user's templates, the built-in fallback patterns and all placeholders."""
    templates = db.scalars(
        select(DownloadTemplate)
        .where(DownloadTemplate.user_id == user.id)
        .order_by(DownloadTemplate.name, DownloadTemplate.id)
    )
    return DownloadTemplateList(
        templates=[_out(t) for t in templates],
        builtin_track_pattern=BUILTIN_TRACK_PATTERN,
        builtin_playlist_pattern=BUILTIN_PLAYLIST_PATTERN,
        placeholders=[
            DownloadPlaceholder(
                name=name,
                description=description,
                playlist_only=name in PLAYLIST_ONLY_PLACEHOLDERS,
            )
            for name, description in PLAYLIST_PLACEHOLDERS.items()
        ],
    )


@router.post("", response_model=DownloadTemplateOut, status_code=status.HTTP_201_CREATED)
def create_download_template(
    body: DownloadTemplateCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DownloadTemplateOut:
    _ensure_unique_name(db, user, body.name, exclude_id=None)
    if body.is_default:
        _clear_other_defaults(db, user, keep_id=None)
    template = DownloadTemplate(
        user_id=user.id,
        name=body.name,
        track_pattern=body.track_pattern,
        playlist_pattern=body.playlist_pattern,
        is_default=body.is_default,
    )
    db.add(template)
    db.commit()
    db.refresh(template)
    return _out(template)


@router.patch("/{template_id}", response_model=DownloadTemplateOut)
def update_download_template(
    template_id: int,
    body: DownloadTemplateUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DownloadTemplateOut:
    template = _owned(db, user, template_id)
    if body.name is not None:
        _ensure_unique_name(db, user, body.name, exclude_id=template.id)
        template.name = body.name
    if body.track_pattern is not None:
        template.track_pattern = body.track_pattern
    if body.playlist_pattern is not None:
        template.playlist_pattern = body.playlist_pattern
    if body.is_default is not None:
        if body.is_default:
            _clear_other_defaults(db, user, keep_id=template.id)
        template.is_default = body.is_default
    db.commit()
    db.refresh(template)
    return _out(template)


@router.delete("/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_download_template(
    template_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    """Delete a template; deleting the default falls back to the built-in patterns."""
    db.delete(_owned(db, user, template_id))
    db.commit()
