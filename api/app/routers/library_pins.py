"""„Angeheftet“: up to eight library items pinned to the top of Bibliothek.

Pins sync across devices. A pin only ever points at something in the user's
library (an owned or collaborated playlist, a folder, a saved album, a
followed artist or the liked collection); the removal paths unpin in the same
transaction, so a pin whose target is gone is a bug and the listing raises.
"""
from fastapi import APIRouter, Depends, HTTPException, Path, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import LibraryPin, User
from ..db.session import get_db
from ..schemas.library_pin import (
    LIBRARY_PIN_ITEM_ID_MAX_LENGTH,
    LIBRARY_PIN_ITEM_ID_PATTERN,
    LIKED_PIN_ITEM_ID,
    MAX_LIBRARY_PINS,
    LibraryPinKind,
    LibraryPinOrder,
    LibraryPinOut,
)
from ..services.library_pins import resolve_targets

router = APIRouter(prefix="/api/me/library/pins", tags=["library-pins"])

_ITEM_ID = Path(
    min_length=1,
    max_length=LIBRARY_PIN_ITEM_ID_MAX_LENGTH,
    pattern=LIBRARY_PIN_ITEM_ID_PATTERN,
    description="Playlist or folder id, Deezer album or artist id, or 'liked'.",
)

_KIND_LABELS: dict[str, str] = {
    "playlist": "Playlist",
    "folder": "Ordner",
    "album": "Album",
    "artist": "Künstler",
    "liked": "Lieblingstitel",
}


def _ordered_pins(db: Session, user: User) -> list[LibraryPin]:
    return list(
        db.scalars(
            select(LibraryPin)
            .where(LibraryPin.user_id == user.id)
            .order_by(LibraryPin.position, LibraryPin.id)
        ).all()
    )


def _pins_out(db: Session, user: User) -> list[LibraryPinOut]:
    pins = _ordered_pins(db, user)
    targets = resolve_targets(db, user, [(pin.kind, pin.item_id) for pin in pins])
    out: list[LibraryPinOut] = []
    for position, pin in enumerate(pins):
        target = targets.get((pin.kind, pin.item_id))
        if target is None:
            raise RuntimeError(
                f"Library pin {pin.id} of user {user.id} references {pin.kind} "
                f"{pin.item_id!r}, which is no longer in the user's library; a "
                "removal path did not unpin it"
            )
        out.append(
            LibraryPinOut(
                kind=pin.kind,  # type: ignore[arg-type]
                item_id=pin.item_id,
                position=position,
                title=target.title,
                subtitle=target.subtitle,
                cover=target.cover,
                item_count=target.item_count,
            )
        )
    return out


def _validated_item_id(kind: LibraryPinKind, item_id: str) -> str:
    if kind == "liked":
        if item_id != LIKED_PIN_ITEM_ID:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    f"Ungültige ID {item_id!r} für Lieblingstitel: erwartet wird "
                    f"{LIKED_PIN_ITEM_ID!r}."
                ),
            )
        return item_id
    if not item_id.isdigit():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Ungültige {_KIND_LABELS[kind]}-ID {item_id!r}: erwartet wird eine Zahl.",
        )
    return item_id


@router.get("", response_model=list[LibraryPinOut])
def list_pins(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[LibraryPinOut]:
    """The user's pins in their saved order, with a display snapshot each."""
    return _pins_out(db, user)


@router.put("/order", response_model=list[LibraryPinOut])
def reorder_pins(
    body: LibraryPinOrder,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[LibraryPinOut]:
    """Set the order of every pin; the list must match the current pins exactly."""
    pins = {(pin.kind, pin.item_id): pin for pin in _ordered_pins(db, user)}
    wanted = [(ref.kind, ref.item_id) for ref in body.pins]
    if len(set(wanted)) != len(wanted) or set(wanted) != set(pins):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Die Reihenfolge muss jeden angehefteten Eintrag genau einmal "
                "enthalten. Lade die Bibliothek neu und versuche es erneut."
            ),
        )
    for position, key in enumerate(wanted):
        pins[key].position = position
    db.commit()
    return _pins_out(db, user)


@router.put("/{kind}/{item_id}", response_model=list[LibraryPinOut])
def pin_item(
    kind: LibraryPinKind,
    item_id: str = _ITEM_ID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[LibraryPinOut]:
    """Pin an item of the user's library at the end (idempotent)."""
    item_id = _validated_item_id(kind, item_id)
    existing = db.scalar(
        select(LibraryPin).where(
            LibraryPin.user_id == user.id,
            LibraryPin.kind == kind,
            LibraryPin.item_id == item_id,
        )
    )
    if existing is not None:
        return _pins_out(db, user)
    count = db.execute(
        select(func.count(LibraryPin.id)).where(LibraryPin.user_id == user.id)
    ).scalar_one()
    if count >= MAX_LIBRARY_PINS:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Du kannst höchstens {MAX_LIBRARY_PINS} Einträge anheften",
        )
    if (kind, item_id) not in resolve_targets(db, user, [(kind, item_id)]):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"{_KIND_LABELS[kind]} {item_id} ist nicht in deiner Bibliothek.",
        )
    last = db.scalar(
        select(func.max(LibraryPin.position)).where(LibraryPin.user_id == user.id)
    )
    db.add(
        LibraryPin(
            user_id=user.id,
            kind=kind,
            item_id=item_id,
            position=0 if last is None else int(last) + 1,
        )
    )
    db.commit()
    return _pins_out(db, user)


@router.delete("/{kind}/{item_id}", response_model=list[LibraryPinOut])
def unpin_item(
    kind: LibraryPinKind,
    item_id: str = _ITEM_ID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[LibraryPinOut]:
    """Unpin an item (idempotent); the item itself stays in the library."""
    item_id = _validated_item_id(kind, item_id)
    pin = db.scalar(
        select(LibraryPin).where(
            LibraryPin.user_id == user.id,
            LibraryPin.kind == kind,
            LibraryPin.item_id == item_id,
        )
    )
    if pin is not None:
        db.delete(pin)
        db.commit()
    return _pins_out(db, user)
