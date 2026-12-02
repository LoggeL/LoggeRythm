"""Friends (account follows) and "An Freund:in senden" with its inbox.

A friend is an account the viewer follows or that follows the viewer. Tracks,
albums and playlists can only be sent to friends; each recipient sees them in
the "Gesendet an dich" inbox until marked read.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import InboxItem, Playlist, PlaylistCollaborator, User, UserFollow
from ..db.session import get_db
from ..schemas.inbox import (
    USER_SEARCH_LIMIT,
    USER_SEARCH_MIN_LENGTH,
    Friend,
    InboxEntry,
    InboxMarkAllReadRequest,
    InboxMarkReadRequest,
    InboxResponse,
    InboxUnreadCount,
    SendItemRequest,
    SendItemResult,
    SocialUser,
    UserSearchResult,
)
from ..schemas.track import Track

router = APIRouter(prefix="/api", tags=["inbox"])

INBOX_PAGE_LIMIT = 100


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _is_active(user: User) -> bool:
    return bool(user.is_approved or user.is_admin)


def _social_user(user: User) -> SocialUser:
    return SocialUser(id=user.id, display_name=user.display_name, avatar_url=user.avatar_url)


def _friend_flags(db: Session, viewer_id: int) -> tuple[set[int], set[int]]:
    """Return ``(ids the viewer follows, ids that follow the viewer)``."""
    following = set(
        db.scalars(
            select(UserFollow.followee_id).where(UserFollow.follower_id == viewer_id)
        ).all()
    )
    followers = set(
        db.scalars(
            select(UserFollow.follower_id).where(UserFollow.followee_id == viewer_id)
        ).all()
    )
    return following, followers


def _require_followable(db: Session, viewer: User, user_id: int) -> User:
    if user_id == viewer.id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Du kannst dir nicht selbst folgen.",
        )
    target = db.get(User, user_id)
    if target is None or not _is_active(target):
        raise HTTPException(status_code=404, detail="User not found")
    return target


@router.get(
    "/me/friends",
    response_model=list[Friend],
    description="Accounts the viewer follows or that follow the viewer, by name.",
)
def list_friends(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[Friend]:
    following, followers = _friend_flags(db, user.id)
    ids = following | followers
    if not ids:
        return []
    users = list(
        db.scalars(
            select(User)
            .where(User.id.in_(ids), or_(User.is_approved.is_(True), User.is_admin.is_(True)))
            .order_by(func.lower(func.coalesce(User.display_name, "")), User.id)
        ).all()
    )
    return [
        Friend(
            id=u.id,
            display_name=u.display_name,
            avatar_url=u.avatar_url,
            following=u.id in following,
            follows_you=u.id in followers,
        )
        for u in users
    ]


def _search_rank(name: str, needle: str) -> int:
    """0 = the name starts with the query, 1 = a later word does, 2 = it occurs inside."""
    if name.startswith(needle):
        return 0
    if any(word.startswith(needle) for word in name.split()):
        return 1
    return 2


@router.get(
    "/users",
    response_model=list[UserSearchResult],
    description=(
        "Search approved accounts by display name (case-insensitive substring, "
        f"at least {USER_SEARCH_MIN_LENGTH} characters, at most {USER_SEARCH_LIMIT} "
        "results). Prefix matches come first; the caller is never listed. Each "
        "result carries the follow state in both directions."
    ),
)
def search_users(
    q: str = Query(min_length=1, max_length=120),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[UserSearchResult]:
    needle = " ".join(q.split()).casefold()
    if len(needle) < USER_SEARCH_MIN_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Suche nach mindestens {USER_SEARCH_MIN_LENGTH} Zeichen.",
        )
    # Matched in Python: SQLite's lower() only folds ASCII, so "Jörg" would not
    # match "jö" there. A private server has few accounts, so this stays cheap.
    candidates = db.execute(
        select(User.id, User.display_name, User.avatar_url).where(
            User.id != user.id,
            User.display_name.is_not(None),
            or_(User.is_approved.is_(True), User.is_admin.is_(True)),
        )
    ).all()
    ranked: list[tuple[int, str, int, str, str | None]] = []
    for row in candidates:
        folded = " ".join(row.display_name.split()).casefold()
        if needle in folded:
            ranked.append(
                (_search_rank(folded, needle), folded, row.id, row.display_name, row.avatar_url)
            )
    ranked.sort(key=lambda hit: (hit[0], hit[1], hit[2]))
    hits = ranked[:USER_SEARCH_LIMIT]
    if not hits:
        return []
    following, followers = _friend_flags(db, user.id)
    return [
        UserSearchResult(
            id=hit_id,
            display_name=display_name,
            avatar_url=avatar_url,
            following=hit_id in following,
            follows_you=hit_id in followers,
        )
        for _, _, hit_id, display_name, avatar_url in hits
    ]


@router.put("/users/{user_id}/follow", status_code=status.HTTP_204_NO_CONTENT)
def follow_user(
    user_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    _require_followable(db, user, user_id)
    existing = db.scalar(
        select(UserFollow).where(
            UserFollow.follower_id == user.id, UserFollow.followee_id == user_id
        )
    )
    if existing is None:
        db.add(UserFollow(follower_id=user.id, followee_id=user_id))
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/users/{user_id}/follow", status_code=status.HTTP_204_NO_CONTENT)
def unfollow_user(
    user_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    db.execute(
        delete(UserFollow).where(
            UserFollow.follower_id == user.id, UserFollow.followee_id == user_id
        )
    )
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _playlist_visible_to(db: Session, pl: Playlist, user_id: int) -> bool:
    if pl.is_public or pl.user_id == user_id:
        return True
    return (
        db.scalar(
            select(PlaylistCollaborator.id).where(
                PlaylistCollaborator.playlist_id == pl.id,
                PlaylistCollaborator.user_id == user_id,
            )
        )
        is not None
    )


def _display(user: User) -> str:
    return user.display_name or f"#{user.id}"


@router.post(
    "/inbox",
    response_model=SendItemResult,
    status_code=status.HTTP_201_CREATED,
    description=(
        "Send a track, album or playlist with an optional short message to friends "
        "(accounts the sender follows or that follow the sender)."
    ),
)
def send_item(
    body: SendItemRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SendItemResult:
    if user.id in body.recipient_ids:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Du kannst dir nichts selbst senden.",
        )
    following, followers = _friend_flags(db, user.id)
    recipients = {
        u.id: u
        for u in db.scalars(select(User).where(User.id.in_(body.recipient_ids))).all()
    }
    for rid in body.recipient_ids:
        recipient = recipients.get(rid)
        if recipient is None or not _is_active(recipient):
            raise HTTPException(status_code=404, detail=f"Empfänger {rid} nicht gefunden.")
        if rid not in following and rid not in followers:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=(
                    f"Du kannst nur Leuten senden, denen du folgst oder die dir folgen "
                    f"({_display(recipient)})."
                ),
            )

    title = body.title
    if body.item_type == "playlist":
        pl = db.get(Playlist, int(body.item_id))
        if pl is None or not _playlist_visible_to(db, pl, user.id):
            raise HTTPException(status_code=404, detail="Playlist not found")
        hidden_for = [
            _display(recipients[rid])
            for rid in body.recipient_ids
            if not _playlist_visible_to(db, pl, rid)
        ]
        if hidden_for:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "Die Playlist ist privat und für "
                    f"{', '.join(hidden_for)} nicht sichtbar. Mach sie öffentlich, "
                    "um sie zu senden."
                ),
            )
        title = pl.name

    track_json = (
        json.dumps(body.track.model_dump(mode="json"), ensure_ascii=False)
        if body.track is not None
        else None
    )
    for rid in body.recipient_ids:
        db.add(
            InboxItem(
                sender_id=user.id,
                recipient_id=rid,
                item_type=body.item_type,
                item_id=body.item_id,
                title=title,
                subtitle=body.subtitle.strip(),
                cover_url=body.cover_url or None,
                track_json=track_json,
                message=body.message,
            )
        )
    db.commit()
    return SendItemResult(sent=len(body.recipient_ids))


def _unread_count(db: Session, user_id: int) -> int:
    return int(
        db.scalar(
            select(func.count(InboxItem.id)).where(
                InboxItem.recipient_id == user_id, InboxItem.read_at.is_(None)
            )
        )
        or 0
    )


def _entry(row: InboxItem, sender: User) -> InboxEntry:
    track: Track | None = None
    if row.item_type == "track":
        if row.track_json is None:
            raise RuntimeError(f"Inbox item {row.id} is a track without track_json")
        track = Track.model_validate(json.loads(row.track_json))
    return InboxEntry(
        id=row.id,
        sender=_social_user(sender),
        item_type=row.item_type,  # type: ignore[arg-type]
        item_id=row.item_id,
        title=row.title,
        subtitle=row.subtitle,
        cover_url=row.cover_url,
        track=track,
        message=row.message,
        created_at=_utc(row.created_at),
        read=row.read_at is not None,
    )


@router.get(
    "/inbox",
    response_model=InboxResponse,
    description="Newest items friends sent to the viewer (Gesendet an dich).",
)
def list_inbox(
    limit: int = Query(default=50, ge=1, le=INBOX_PAGE_LIMIT),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> InboxResponse:
    rows = list(
        db.scalars(
            select(InboxItem)
            .where(InboxItem.recipient_id == user.id)
            .order_by(InboxItem.created_at.desc(), InboxItem.id.desc())
            .limit(limit)
        ).all()
    )
    sender_ids = {r.sender_id for r in rows}
    senders = (
        {u.id: u for u in db.scalars(select(User).where(User.id.in_(sender_ids))).all()}
        if sender_ids
        else {}
    )
    items: list[InboxEntry] = []
    for row in rows:
        sender = senders.get(row.sender_id)
        if sender is None:
            raise RuntimeError(f"Inbox item {row.id} references missing sender {row.sender_id}")
        items.append(_entry(row, sender))
    return InboxResponse(items=items, unread_count=_unread_count(db, user.id))


@router.get("/inbox/unread-count", response_model=InboxUnreadCount)
def inbox_unread_count(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> InboxUnreadCount:
    return InboxUnreadCount(unread_count=_unread_count(db, user.id))


@router.post("/inbox/read", response_model=InboxUnreadCount)
def mark_inbox_read(
    body: InboxMarkReadRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> InboxUnreadCount:
    wanted = set(body.ids)
    owned = set(
        db.scalars(
            select(InboxItem.id).where(
                InboxItem.id.in_(wanted), InboxItem.recipient_id == user.id
            )
        ).all()
    )
    missing = sorted(wanted - owned)
    if missing:
        raise HTTPException(
            status_code=404,
            detail=f"Inbox items not found: {', '.join(str(i) for i in missing)}",
        )
    db.execute(
        update(InboxItem)
        .where(InboxItem.id.in_(owned), InboxItem.read_at.is_(None))
        .values(read_at=datetime.now(timezone.utc).replace(tzinfo=None))
    )
    db.commit()
    return InboxUnreadCount(unread_count=_unread_count(db, user.id))


@router.post(
    "/inbox/read-all",
    response_model=InboxUnreadCount,
    description=(
        "Mark every unread inbox item up to and including up_to_id read, also "
        "items older than the newest page GET /api/inbox returns."
    ),
)
def mark_inbox_read_all(
    body: InboxMarkAllReadRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> InboxUnreadCount:
    owned = db.scalar(
        select(InboxItem.id).where(
            InboxItem.id == body.up_to_id, InboxItem.recipient_id == user.id
        )
    )
    if owned is None:
        raise HTTPException(
            status_code=404, detail=f"Inbox item not found: {body.up_to_id}"
        )
    db.execute(
        update(InboxItem)
        .where(
            InboxItem.recipient_id == user.id,
            InboxItem.id <= body.up_to_id,
            InboxItem.read_at.is_(None),
        )
        .values(read_at=datetime.now(timezone.utc).replace(tzinfo=None))
    )
    db.commit()
    return InboxUnreadCount(unread_count=_unread_count(db, user.id))
