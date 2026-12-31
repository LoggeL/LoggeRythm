"""Collaborative party sessions: shared queue and live Jam playback.

Real-time updates are delivered over Server-Sent Events (SSE) — a plain HTTP
``text/event-stream`` GET that survives proxies cleanly. Every mutation fans a
full state frame out to connected clients via the in-process
:mod:`app.services.party_bus`.

Participants are approved accounts or anonymous guests who joined with a
nickname (:mod:`app.party_auth`). Everyone can add tracks (append or play next)
and remove their own not-yet-playing additions; host controls playback, order,
settings, kicking, and ending the Jam, and may optionally toggle
``guests_can_control`` to let participants share playback & queue controls
(Spotify Jam-style). Queued tracks are pre-loaded into the server cache in the
background (:mod:`app.services.party_preload`) and every frame carries both
each track's authoritative server-cache availability (``is_stored``) and its
live preload state.
"""
import asyncio
import json
import logging
import math
import secrets
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, AsyncIterator, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import set_committed_value
from starlette.concurrency import run_in_threadpool
from starlette.types import Receive, Scope, Send

from ..auth import get_current_user
from ..db.models import (
    PartyGuest,
    PartyMember,
    PartySession,
    PartyTrack,
    Playlist,
    PlaylistCollaborator,
    PlaylistTrack,
    User,
)
from ..db.session import SessionLocal, begin_sqlite_write, get_db
from ..identifiers import is_deezer_id
from ..party_auth import (
    PartyActor,
    clear_guest_cookie,
    get_party_actor,
    hash_guest_token,
    new_guest_token,
    set_guest_cookie,
)
from ..schemas.party import (
    KaraokeCommand,
    PartyCachedTracks,
    PartyGuestJoin,
    PartyHostTransferIn,
    PartyMemberOut,
    PartyReactIn,
    PartyReactionOut,
    PartySavePlaylistIn,
    PartySettingsUpdate,
    PartyState,
    PartyTrackOut,
    PartyVoteSkipOut,
)
from ..schemas.playlist import PlaylistSummary
from ..schemas.track import Track, dump_artists, load_artists
from ..services import deezer_client as dc
from ..services import karaoke_room, party_bus, party_preload, storage
from ..services.discovery import DiscoveryError
from ..services.lastfm_client import LastfmError
from ..services.loudness import with_server_loudness
from . import playlists as playlists_router
from . import radio as radio_router
from .errors import to_http

# Seconds between SSE heartbeat comments that keep idle connections alive.
_HEARTBEAT_SEC = 20.0

router = APIRouter(prefix="/api/party", tags=["party"])

logger = logging.getLogger(__name__)

# Upper bound on anonymous guests per party; a share link must not be able to
# grow one party's member table without limit.
_MAX_GUESTS = 100

_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _member_display(user: User) -> str:
    return user.display_name or user.email


def _user_id_from_member_key(member_key: str) -> int | None:
    if member_key.startswith("u:") and member_key[2:].isdigit():
        return int(member_key[2:])
    return None


def _parse_member_key(member_key: str) -> tuple[Literal["u", "g"], int]:
    if len(member_key) >= 3 and member_key[1] == ":" and member_key[2:].isdigit():
        prefix = member_key[0]
        if prefix == "u":
            return "u", int(member_key[2:])
        if prefix == "g":
            return "g", int(member_key[2:])
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail=f"Invalid party member key {member_key!r}; expected 'u:<id>' or 'g:<id>'",
    )


def _generate_code(db: Session) -> str:
    for _ in range(50):
        code = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(6))
        if db.get(PartySession, code) is None:
            return code
    raise HTTPException(status_code=500, detail="Could not allocate a party code")


def _get_session(db: Session, code: str) -> PartySession:
    session = db.get(PartySession, code)
    if session is None:
        raise HTTPException(status_code=404, detail="Party not found")
    return session


def _music_session(db: Session, code: str) -> PartySession:
    session = _get_session(db, code)
    if session.karaoke_json is not None:
        raise HTTPException(409, "In einer Karaoke-Runde gibt es nur die Wunschliste.")
    return session


def _touch_session(db: Session, session: PartySession) -> None:
    """Advance the canonical revision atomically, or reject a stale mutation.

    A timestamp assigned before commit alone cannot order concurrent changes.
    The conditional update locks the row until commit and ensures each committed
    queue, playback or membership mutation has a strictly newer revision.
    """
    previous = session.updated_at
    revision = max(
        _utcnow(),
        party_bus.utc_revision(previous) + timedelta(microseconds=1),
    )
    changed = db.execute(
        update(PartySession)
        .where(PartySession.code == session.code, PartySession.updated_at == previous)
        .values(updated_at=revision)
        .execution_options(synchronize_session=False)
    )
    if changed.rowcount != 1:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Party changed; reload before modifying it",
        )
    set_committed_value(session, "updated_at", revision)


def _upsert_member(db: Session, session: PartySession, user: User) -> None:
    member = db.scalar(
        select(PartyMember).where(
            PartyMember.session_code == session.code,
            PartyMember.user_id == user.id,
        )
    )
    display_name = _member_display(user)
    visible_change = member is None or member.display_name != display_name
    if member is None:
        db.add(
            PartyMember(
                session_code=session.code,
                user_id=user.id,
                display_name=display_name,
                last_seen=_utcnow(),
            )
        )
    else:
        member.display_name = display_name
        member.last_seen = _utcnow()
    # Refreshing last_seen does not change any wire field. Avoid competing with
    # host playback updates when an existing member merely reads/reconnects.
    if visible_change:
        _touch_session(db, session)


def _leave_other_parties(
    db: Session, user: User, *, keep_code: str
) -> list[tuple[str, party_bus.StateFrame]]:
    """Remove an authenticated user's membership from any other party.

    A user can only belong to one active Jam at a time; leaving stale
    PartyMember rows behind causes GET /api/party/active to resurrect an
    abandoned Jam once the current one ends.
    """
    other_codes = list(
        db.scalars(
            select(PartyMember.session_code).where(
                PartyMember.user_id == user.id,
                PartyMember.session_code != keep_code,
            )
        ).all()
    )
    published: list[tuple[str, party_bus.StateFrame]] = []
    for other_code in other_codes:
        db.execute(
            delete(PartyMember).where(
                PartyMember.session_code == other_code,
                PartyMember.user_id == user.id,
            )
        )
        other = db.get(PartySession, other_code)
        if other is None:
            continue
        karaoke_room.depart(other, f"u:{user.id}")
        _touch_session(db, other)
        db.flush()
        db.expire(other, ["members"])
        published.append((other_code, _canonical_frame(db, other)))
    return published


def _party_track_row(
    db: Session,
    session_code: str,
    track: Track,
    position: int,
    added_by: PartyActor | None = None,
    *,
    added_by_name: str | None = None,
    added_by_member: str | None = None,
) -> PartyTrack:
    track = with_server_loudness(db, track)
    return PartyTrack(
        session_code=session_code,
        deezer_id=track.id,
        title=track.title,
        artist=track.artist,
        artist_id=str(track.artist_id),
        artists_json=dump_artists(track),
        album=track.album,
        album_id=str(track.album_id),
        cover_url=track.cover or None,
        duration_sec=track.duration_sec,
        loudness_gain_db=track.loudness_gain_db,
        position=position,
        added_by=(
            added_by_name
            if added_by_name is not None
            else (added_by.display_name if added_by is not None else "")
        ),
        added_by_member=(
            added_by_member
            if added_by_member is not None
            else (added_by.key if added_by is not None else "")
        ),
    )


def _is_host(session: PartySession, actor: PartyActor) -> bool:
    return actor.user is not None and actor.user.id == session.host_id


def _can_control(session: PartySession, actor: PartyActor) -> bool:
    return _is_host(session, actor) or bool(session.guests_can_control)


def _require_host(session: PartySession, actor: PartyActor) -> None:
    """Reject non-host mutations to strictly host-owned operations."""
    if not _is_host(session, actor):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Nur der Host kann diese Aktion ausführen.",
        )


def _require_control(session: PartySession, actor: PartyActor) -> None:
    """Reject mutations to playback/queue order when the caller lacks control."""
    if not _can_control(session, actor):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Nur der Host kann die Wiedergabe steuern.",
        )


def _require_participant(session: PartySession, actor: PartyActor) -> None:
    """Verify the caller is currently a host, member, or active guest of this party."""
    if actor.user is not None:
        if actor.user.id == session.host_id:
            return
        if any(m.user_id == actor.user.id for m in session.members):
            return
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Du bist kein Mitglied dieser Party.",
        )
    if actor.guest is not None and any(g.id == actor.guest.id for g in session.guests):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Du bist kein Mitglied dieser Party.",
    )


def _ordered_tracks(session: PartySession) -> list[PartyTrack]:
    return sorted(session.tracks, key=lambda track: (track.position, track.id))


def _current_track(
    session: PartySession, tracks: list[PartyTrack]
) -> PartyTrack | None:
    if session.current_index == -1:
        return None
    if not 0 <= session.current_index < len(tracks):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Party playback index is outside the queue; select a track again",
        )
    return tracks[session.current_index]


def _state_dict(
    db: Session,
    session: PartySession,
    *,
    ended: bool = False,
) -> dict[str, Any]:
    """Build the canonical, user-independent party state as a JSON-ready dict.

    ``is_host`` is left ``False`` here; each SSE connection (and the REST
    endpoints) stamp it for their own user.
    """
    db.refresh(session)
    host = db.get(User, session.host_id)
    host_name = _member_display(host) if host is not None else ""
    ordered_tracks = _ordered_tracks(session)

    avatar_user_ids: set[int] = {m.user_id for m in session.members}
    for track in ordered_tracks:
        uid = _user_id_from_member_key(track.added_by_member)
        if uid is not None:
            avatar_user_ids.add(uid)

    avatars = {
        u.id: u.avatar_url
        for u in db.scalars(
            select(User).where(User.id.in_(avatar_user_ids or {0}))
        ).all()
    }
    updated_at = session.playback_updated_at
    if updated_at is not None:
        # SQLite returns naive datetimes for values written by _utcnow(). Keep
        # the API timestamp unambiguous for clients in other time zones.
        updated_at = (
            updated_at.replace(tzinfo=timezone.utc)
            if updated_at.tzinfo is None
            else updated_at.astimezone(timezone.utc)
        )
    active_participant_keys = {f"u:{m.user_id}" for m in session.members} | {
        f"g:{g.id}" for g in session.guests
    }
    total_participants = max(len(active_participant_keys), 1)
    skip_votes_needed = max(1, (total_participants // 2) + 1)
    current_item_id = (
        ordered_tracks[session.current_index].id
        if 0 <= session.current_index < len(ordered_tracks)
        else None
    )
    skip_votes = [
        key
        for key in party_bus.get_skip_votes(session.code, current_item_id)
        if key in active_participant_keys
    ]
    latest_reaction_raw = party_bus.get_latest_reaction(session.code)
    latest_reaction = (
        PartyReactionOut.model_validate(latest_reaction_raw)
        if latest_reaction_raw is not None
        else None
    )
    state = PartyState(
        code=session.code,
        karaoke=karaoke_room.snapshot(session),
        name=session.name,
        host_name=host_name,
        is_host=False,
        guests_can_control=bool(session.guests_can_control),
        auto_dj=bool(session.auto_dj),
        current_index=session.current_index,
        is_playing=False if ended else session.is_playing,
        position_sec=session.position_sec,
        playback_updated_at=updated_at.isoformat() if updated_at else None,
        playback_changed_by=session.playback_changed_by or "",
        playback_revision=session.playback_revision or 0,
        skip_votes=skip_votes,
        skip_votes_needed=skip_votes_needed,
        latest_reaction=latest_reaction,
        ended=ended,
        server_time=_utcnow().isoformat(),
        members=[
            PartyMemberOut(
                key=f"u:{m.user_id}",
                name=m.display_name,
                avatar_url=avatars.get(m.user_id),
                is_guest=False,
                is_host=(m.user_id == session.host_id),
            )
            for m in session.members
        ]
        + [
            PartyMemberOut(
                key=f"g:{g.id}",
                name=g.nickname,
                avatar_url=None,
                is_guest=True,
                is_host=False,
            )
            for g in session.guests
        ],
        tracks=[
            PartyTrackOut(
                id=t.id,
                deezer_id=t.deezer_id,
                title=t.title,
                artist=t.artist,
                artist_id=t.artist_id,
                artists=load_artists(t.artists_json, t.artist, t.artist_id),
                album=t.album,
                album_id=t.album_id,
                cover=t.cover_url or "",
                duration_sec=t.duration_sec,
                loudness_gain_db=t.loudness_gain_db,
                added_by=t.added_by,
                added_by_member=t.added_by_member,
                added_by_avatar_url=avatars.get(
                    _user_id_from_member_key(t.added_by_member) or -1
                ),
                **_load_fields(t.deezer_id),
            )
            for t in ordered_tracks
        ],
    )
    # Preserve the wire shape of ordinary music Jams, including their SSE frames.
    return state.model_dump(mode="json", exclude={"karaoke"} if state.karaoke is None else set())


def _load_fields(deezer_id: str) -> dict[str, Any]:
    load_state, load_error = party_preload.load_state(deezer_id)
    return {
        "is_stored": load_state == "ready",
        "load_state": load_state,
        "load_error": load_error,
    }


def _viewer_fields(host_id: int, actor: PartyActor) -> dict[str, Any]:
    """Per-connection fields stamped onto the shared canonical frame."""
    return {
        "is_host": actor.user is not None and actor.user.id == host_id,
        "viewer_key": actor.key,
        "viewer_name": actor.display_name,
        "viewer_is_guest": actor.is_guest,
    }


def _commit_state_for(db: Session, session: PartySession, actor: PartyActor) -> PartyState:
    host_id = session.host_id
    frame = _commit_state(db, session)
    return PartyState(**{**frame.payload, **_viewer_fields(host_id, actor)})


def _commit_state(db: Session, session: PartySession) -> party_bus.StateFrame:
    """Capture state under the mutation's row lock, commit, then broadcast.

    Flush first so refreshing the canonical state cannot discard pending ORM
    changes. Reading before commit also prevents a snapshot conflict being
    reported after a mutation has already been persisted.
    """
    db.flush()
    frame = _canonical_frame(db, session)
    db.commit()
    party_bus.publish(session.code, frame)
    if session.karaoke_json is None:
        _preload_upcoming(frame.payload)
    return frame


def _preload_upcoming(payload: dict[str, Any]) -> None:
    """Keep the playing and next tracks of the committed queue loading."""
    tracks = payload["tracks"]
    start = max(payload["current_index"], 0)
    user_ids_by_track: dict[str, int | None] = {}
    for track in tracks[start:]:
        did = track["deezer_id"]
        if did not in user_ids_by_track:
            # Attribute only to authenticated accounts ("u:<id>"), never guests.
            user_ids_by_track[did] = _user_id_from_member_key(
                str(track.get("added_by_member") or "")
            )
    party_preload.schedule(
        party_preload.upcoming(
            [track["deezer_id"] for track in tracks],
            payload["current_index"],
        ),
        user_ids_by_track=user_ids_by_track,
    )


def _publish_load_change(deezer_id: str) -> None:
    """Preload listener: push a new revision to every party holding the track.

    Load state lives outside the database, so a fresh revision is what lets
    connected clients accept the frame. A concurrent mutation (409) is retried;
    it would carry the new load state anyway.
    """
    with SessionLocal() as db:
        codes = db.scalars(
            select(PartyTrack.session_code)
            .where(PartyTrack.deezer_id == deezer_id)
            .distinct()
        ).all()
        for code in codes:
            for attempt in range(5):
                session = db.get(PartySession, code)
                if session is None:
                    break  # the party ended meanwhile
                try:
                    _touch_session(db, session)
                    _commit_state(db, session)
                    break
                except HTTPException as exc:
                    if exc.status_code != status.HTTP_409_CONFLICT or attempt == 4:
                        raise RuntimeError(
                            f"Could not publish load state of track {deezer_id} "
                            f"to party {code}: {exc.detail}"
                        ) from exc
                    db.rollback()
                    db.expire_all()


party_preload.set_settled_listener(_publish_load_change)


def _require_numeric_track_id(track: Track) -> None:
    if not is_deezer_id(track.id):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Party tracks need a numeric Deezer id, got {track.id!r}",
        )


def _canonical_frame(db: Session, session: PartySession) -> party_bus.StateFrame:
    """Read a consistent revision with its state, including lazy relationships."""
    for _ in range(5):
        payload = _state_dict(db, session)
        revision = party_bus.utc_revision(session.updated_at)
        current = db.scalar(
            select(PartySession.updated_at).where(PartySession.code == session.code)
        )
        if current is None:
            raise HTTPException(status_code=404, detail="Party not found")
        if party_bus.utc_revision(current) == revision:
            return party_bus.StateFrame(revision, payload)
    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail="Party changed while reading its state; reconnect or reload",
    )


def _stream_snapshot(code: str) -> tuple[int, party_bus.StateFrame]:
    """Load the initial state in a worker, closing its DB session before SSE."""
    with SessionLocal() as db:
        session = _get_session(db, code)
        return session.host_id, _canonical_frame(db, session)


class _PartyEventResponse(StreamingResponse):
    """Close subscriptions even if sending fails before generator iteration."""

    def __init__(
        self,
        content: AsyncIterator[str],
        code: str,
        subscription: party_bus.Subscription,
    ) -> None:
        super().__init__(
            content,
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
            },
        )
        self._party_code = code
        self._subscription = subscription

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            party_bus.unsubscribe(self._party_code, self._subscription)


class PartyCreate(BaseModel):
    """New party, optionally seeded with the host's current player queue.

    ``current_index``/``is_playing``/``position_sec`` describe the host's
    playhead inside ``tracks`` so the party continues exactly where the host's
    own playback was instead of starting from an empty queue.
    """
    name: str | None = None
    tracks: list[Track] = Field(default_factory=list)
    karaoke_ids: list[str] | None = Field(default=None, min_length=1, max_length=200)
    current_index: int = -1
    is_playing: bool = False
    position_sec: float = 0.0
    guests_can_control: bool = False
    auto_dj: bool = False


class KaraokeCreate(BaseModel):
    karaoke_ids: list[str] = Field(min_length=1, max_length=200)


class CurrentUpdate(BaseModel):
    index: int


class OrderUpdate(BaseModel):
    ids: list[int]


class PlaybackUpdate(BaseModel):
    is_playing: bool
    position_sec: float


def _maybe_refill_auto_dj(
    db: Session,
    session: PartySession,
    *,
    force: bool = False,
    count: int = 5,
) -> int:
    """Append radio picks when Auto-DJ is enabled and <=1 upcoming track remains."""
    if not force and not session.auto_dj:
        return 0
    ordered = _ordered_tracks(session)
    seed_track = _auto_dj_seed(ordered, session.current_index, force=force)
    if seed_track is None:
        return 0
    candidates = _auto_dj_candidates(seed_track.deezer_id)
    return _append_auto_dj_candidates(db, session, ordered, candidates, count)


def _auto_dj_seed(
    ordered: list[PartyTrack], current_index: int, *, force: bool = False
) -> PartyTrack | None:
    """The track Auto-DJ continues from, or None while enough tracks are queued."""
    if not ordered:
        return None
    selected = 0 <= current_index < len(ordered)
    upcoming_count = len(ordered) - 1 - current_index if selected else len(ordered)
    if not force and upcoming_count > 1:
        return None
    return ordered[current_index] if selected else ordered[-1]


def _auto_dj_candidates(deezer_id: str) -> list[dict]:
    """Radio picks for a seed. Slow network work: call it without pending writes."""
    try:
        return radio_router._radio(deezer_id)
    except (dc.DeezerClientError, LastfmError, DiscoveryError) as exc:
        raise to_http(exc) from exc


def _append_auto_dj_candidates(db: Session, session: PartySession, ordered: list[PartyTrack],
                               candidates: list[dict], count: int) -> int:
    existing_ids = {t.deezer_id for t in ordered}
    next_pos = max((t.position for t in ordered), default=-1) + 1
    added = 0
    for item in candidates:
        tid = str(item.get("id") or "")
        if not is_deezer_id(tid) or tid in existing_ids:
            continue
        existing_ids.add(tid)
        track = Track.model_validate(item)
        db.add(
            _party_track_row(
                db,
                session.code,
                track,
                next_pos,
                added_by_name="Auto-DJ",
                added_by_member="system:autodj",
            )
        )
        next_pos += 1
        added += 1
        if added >= count:
            break
    if added > 0:
        db.flush()
        db.expire(session, ["tracks"])
    return added


@router.post("/karaoke", response_model=PartyState)
def create_karaoke_jam(
    body: KaraokeCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PartyState:
    # A dedicated route prevents older servers ignoring unknown fields and
    # accidentally replacing the user's queue with an ordinary empty Jam.
    return create_party(PartyCreate(name="Karaoke", karaoke_ids=body.karaoke_ids), user, db)


@router.post("", response_model=PartyState)
def create_party(
    body: PartyCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PartyState:
    if body.current_index < -1 or body.current_index >= len(body.tracks):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"Party start index {body.current_index} is outside the "
                f"{len(body.tracks)}-track queue it was started with"
            ),
        )
    if not math.isfinite(body.position_sec) or body.position_sec < 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Party playback position must be a finite, non-negative number",
        )
    if body.is_playing and body.current_index == -1:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A party can only start playing with a selected queue track",
        )
    for track in body.tracks:
        _require_numeric_track_id(track)
    karaoke_json = None
    if body.karaoke_ids is not None:
        if body.tracks or body.auto_dj or body.guests_can_control or body.position_sec != 0:
            raise HTTPException(422, "Karaoke startet mit einer eigenen leeren Wunschliste.")
        if not all(is_deezer_id(tid) for tid in body.karaoke_ids):
            raise HTTPException(422, "Ungültige Karaoke-Titelnummer.")
        karaoke_json = karaoke_room.create(db, body.karaoke_ids)
    code = _generate_code(db)
    selected = body.current_index != -1
    host = PartyActor(user=user)
    session = PartySession(
        code=code,
        name=body.name or "",
        karaoke_json=karaoke_json,
        host_id=user.id,
        current_index=body.current_index,
        is_playing=body.is_playing,
        position_sec=body.position_sec if selected else 0.0,
        playback_updated_at=_utcnow() if selected else None,
        guests_can_control=body.guests_can_control,
        auto_dj=body.auto_dj,
        playback_changed_by=host.key if selected else "",
        playback_revision=1 if selected else 0,
    )
    db.add(session)
    db.flush()
    db.add_all(
        _party_track_row(db, session.code, track, position, host)
        for position, track in enumerate(body.tracks)
    )
    other_departures = _leave_other_parties(db, user, keep_code=session.code)
    _upsert_member(db, session, user)
    state = _commit_state_for(db, session, host)
    for other_code, other_frame in other_departures:
        party_bus.publish(other_code, other_frame)
    return state


@router.get(
    "/active",
    response_model=PartyState | None,
    description=(
        "Return the authenticated user's currently active party (as host or "
        "member), or null when the user is not in any party."
    ),
)
def get_active_party(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PartyState | None:
    session = db.scalar(
        select(PartySession)
        .join(PartyMember, PartyMember.session_code == PartySession.code)
        .where(PartyMember.user_id == user.id)
        .order_by(PartySession.updated_at.desc())
        .limit(1)
    )
    if session is None:
        return None
    actor = PartyActor(user=user)
    payload = _state_dict(db, session)
    return PartyState(**{**payload, **_viewer_fields(session.host_id, actor)})


@router.get(
    "/{code}",
    response_model=PartyState,
    description=(
        "Read party state and register or refresh the requesting user as a party "
        "member. Use require_member for a read-only refresh that cannot join "
        "the party. Anonymous guests of this party (guest cookie) can read it too."
    ),
)
def get_party(
    code: str,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
    require_member: bool = False,
) -> PartyState:
    session = _get_session(db, code)
    if require_member:
        # A listener may have been removed while disconnected. Reloading must
        # never add them back or refresh a different device's stale membership.
        _require_participant(session, actor)
        payload = _state_dict(db, session)
        return PartyState(**{**payload, **_viewer_fields(session.host_id, actor)})
    if actor.user is not None:
        _upsert_member(db, session, actor.user)
    return _commit_state_for(db, session, actor)


@router.get(
    "/{code}/cached-tracks",
    response_model=PartyCachedTracks,
    description=(
        "Return server-cached track IDs for any valid party participant "
        "(including anonymous party guests)."
    ),
)
def party_cached_tracks(
    code: str,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
) -> PartyCachedTracks:
    _get_session(db, code)
    return PartyCachedTracks(ids=storage.cached_ids())


@router.patch(
    "/{code}/settings",
    response_model=PartyState,
    description="Host-only: update party name, shared guest playback controls, and/or Auto-DJ.",
)
def update_party_settings(
    code: str,
    body: PartySettingsUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    defer_auto_dj: bool = False,
) -> PartyState:
    if body.name is None and body.guests_can_control is None and body.auto_dj is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="At least one party setting (name, guests_can_control, or auto_dj) must be provided",
        )
    session = _music_session(db, code)
    host = PartyActor(user=user)
    _require_host(session, host)
    if body.name is not None:
        session.name = body.name.strip()
    if body.guests_can_control is not None:
        session.guests_can_control = body.guests_can_control
    if body.auto_dj is not None:
        session.auto_dj = body.auto_dj
        if body.auto_dj and not defer_auto_dj:
            _maybe_refill_auto_dj(db, session)
    _touch_session(db, session)
    return _commit_state_for(db, session, host)


@router.patch(
    "/{code}/host",
    response_model=PartyState,
    description="Host-only: transfer Jam host ownership to another authenticated member.",
)
def transfer_party_host(
    code: str,
    body: PartyHostTransferIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PartyState:
    session = _get_session(db, code)
    host = PartyActor(user=user)
    _require_host(session, host)
    kind, target_id = _parse_member_key(body.member_key)
    if kind != "u":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nur angemeldete Mitglieder können zum Host gemacht werden.",
        )
    if target_id == session.host_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Dieses Mitglied ist bereits der Host dieser Party.",
        )
    member = db.scalar(
        select(PartyMember).where(
            PartyMember.session_code == session.code,
            PartyMember.user_id == target_id,
        )
    )
    if member is None:
        raise HTTPException(status_code=404, detail="Party member not found")
    session.host_id = target_id
    _touch_session(db, session)
    return _commit_state_for(db, session, host)


@router.post(
    "/{code}/save-playlist",
    response_model=PlaylistSummary,
    status_code=status.HTTP_201_CREATED,
    description=(
        "Save the current Party Jam queue as a permanent playlist, optionally "
        "adding all authenticated Jam members as collaborators."
    ),
)
def save_party_as_playlist(
    code: str,
    body: PartySavePlaylistIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PlaylistSummary:
    session = _music_session(db, code)
    _require_participant(session, PartyActor(user=user))
    ordered = _ordered_tracks(session)
    playlist_name = (
        (body.name or "").strip()
        or (session.name.strip() if session.name and session.name.strip() else f"Party {session.code}")
    )
    first_cover = next((t.cover_url for t in ordered if t.cover_url), None)
    pl = Playlist(
        user_id=user.id,
        name=playlist_name,
        description=f"Gespeichert aus Party {session.code}",
        cover_url=first_cover,
        is_collaborative=bool(body.collaborative),
        revision=1,
    )
    db.add(pl)
    db.flush()

    referenced_uids: set[int] = {m.user_id for m in session.members}
    for pt in ordered:
        uid = _user_id_from_member_key(pt.added_by_member)
        if uid is not None:
            referenced_uids.add(uid)
    existing_uids = (
        set(db.scalars(select(User.id).where(User.id.in_(referenced_uids))).all())
        if referenced_uids
        else set()
    )

    if body.collaborative:
        now = _utcnow()
        added_collab_ids: set[int] = {user.id}
        for member in session.members:
            if member.user_id in added_collab_ids or member.user_id not in existing_uids:
                continue
            added_collab_ids.add(member.user_id)
            db.add(
                PlaylistCollaborator(
                    playlist_id=pl.id,
                    user_id=member.user_id,
                    role="editor",
                    added_by_user_id=user.id,
                    joined_at=now,
                )
            )

    for position, pt in enumerate(ordered):
        parsed_uid = _user_id_from_member_key(pt.added_by_member)
        if parsed_uid is not None:
            adder_id: int | None = parsed_uid if parsed_uid in existing_uids else None
        else:
            adder_id = user.id
        db.add(
            PlaylistTrack(
                playlist_id=pl.id,
                deezer_id=pt.deezer_id,
                title=pt.title,
                artist=pt.artist,
                artists_json=pt.artists_json,
                album=pt.album,
                album_id=pt.album_id,
                cover_url=pt.cover_url,
                duration_sec=pt.duration_sec,
                loudness_gain_db=pt.loudness_gain_db,
                position=position,
                added_by_user_id=adder_id,
            )
        )
    db.commit()
    db.refresh(pl)
    return playlists_router._summary_for(db, pl, viewer=user)


@router.post(
    "/{code}/auto-dj/fill",
    response_model=PartyState,
    description="Append radio picks seeded from the current/last Jam track.",
)
def fill_party_auto_dj(
    code: str,
    count: int = Query(default=5, ge=1, le=20),
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
    seed_item_id: int | None = None,
) -> PartyState:
    session = _music_session(db, code)
    _require_participant(session, actor)
    _require_control(session, actor)
    if seed_item_id is not None:
        # Compare queue entries (including repeated songs) and ownership on both
        # sides of the network wait. Playback clock updates can proceed meanwhile.
        def capture():
            rows = _ordered_tracks(session)
            seed = _current_track(session, rows) or (rows[-1] if rows else None)
            remaining = len(rows) - 1 - session.current_index
            if not session.auto_dj or seed is None or seed.id != seed_item_id or remaining > 2:
                return None
            return (session.host_id, session.current_index, tuple(row.id for row in rows)), seed.deezer_id

        before = capture()
        if before is None:
            return PartyState(**{**_state_dict(db, session), **_viewer_fields(session.host_id, actor)})
        db.rollback()
        candidates = _auto_dj_candidates(before[1])
        session = _music_session(db, code)
        _require_participant(session, actor)
        _require_control(session, actor)
        if capture() != before:
            return PartyState(**{**_state_dict(db, session), **_viewer_fields(session.host_id, actor)})
        added = _append_auto_dj_candidates(db, session, _ordered_tracks(session), candidates, count)
        if added:
            _touch_session(db, session)
            return _commit_state_for(db, session, actor)
        return PartyState(**{**_state_dict(db, session), **_viewer_fields(session.host_id, actor)})
    if not _ordered_tracks(session):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Füge zuerst mindestens einen Titel hinzu, bevor Auto-DJ Titel vorschlagen kann.",
        )
    added = _maybe_refill_auto_dj(db, session, force=True, count=count)
    if added > 0:
        _touch_session(db, session)
    return _commit_state_for(db, session, actor)


@router.post(
    "/{code}/react",
    response_model=PartyReactionOut,
    description="Broadcast an ephemeral emoji reaction burst to all Jam listeners.",
)
def react_in_party(
    code: str,
    body: PartyReactIn,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
) -> PartyReactionOut:
    session = _get_session(db, code)
    _require_participant(session, actor)
    emoji = body.emoji.strip()
    if not emoji:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Emoji darf nicht leer sein.",
        )
    reaction = PartyReactionOut(
        id=secrets.token_hex(6),
        emoji=emoji,
        member_key=actor.key,
        member_name=actor.display_name,
        created_at=_utcnow().isoformat(),
    )
    party_bus.set_latest_reaction(session.code, reaction.model_dump(mode="json"))
    _touch_session(db, session)
    _commit_state(db, session)
    return reaction


@router.post(
    "/{code}/vote-skip",
    response_model=PartyVoteSkipOut,
    description=(
        "Cast a vote to skip the current track. When a strict majority of active "
        "participants vote, the Jam immediately advances to the next track."
    ),
)
def vote_skip_party_track(
    code: str,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
    defer_auto_dj: bool = False,
) -> PartyVoteSkipOut:
    session = _music_session(db, code)
    _require_participant(session, actor)
    tracks = _ordered_tracks(session)
    current = _current_track(session, tracks)
    if current is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Es läuft gerade kein Titel zum Überspringen.",
        )
    raw_votes = party_bus.add_skip_vote(session.code, current.id, actor.key)
    active_keys = {f"u:{m.user_id}" for m in session.members} | {
        f"g:{g.id}" for g in session.guests
    }
    active_votes = [k for k in raw_votes if k in active_keys]
    votes_needed = max(1, (max(len(active_keys), 1) // 2) + 1)

    skipped = False
    if len(active_votes) >= votes_needed:
        skipped = True
        party_bus.clear_skip_votes(session.code)
        refilled = 0
        if session.current_index + 1 >= len(tracks) and session.auto_dj:
            refilled = _maybe_refill_auto_dj(db, session)
            tracks = _ordered_tracks(session)
        if session.current_index + 1 < len(tracks):
            session.current_index += 1
        else:
            session.current_index = -1
            session.is_playing = False
        session.position_sec = 0.0
        session.playback_updated_at = _utcnow()
        session.playback_changed_by = actor.key
        session.playback_revision = (session.playback_revision or 0) + 1
        # After a refill the new rows are flushed, so SQLite's write lock is
        # held: do not go back to the network. The next advance refills again.
        if session.auto_dj and session.current_index >= 0 and not defer_auto_dj and not refilled:
            _maybe_refill_auto_dj(db, session)
        returned_votes: list[str] = []
    else:
        returned_votes = active_votes

    _touch_session(db, session)
    state = _commit_state_for(db, session, actor)
    return PartyVoteSkipOut(
        code=session.code,
        track_item_id=current.id,
        votes=returned_votes,
        votes_needed=votes_needed,
        skipped=skipped,
        state=state,
    )


@router.delete(
    "/{code}",
    status_code=status.HTTP_204_NO_CONTENT,
    description=(
        "Host-only: end the party for everyone, broadcasting a terminal state "
        "frame with ended=true before removing the session."
    ),
)
def end_party(
    code: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    session = _get_session(db, code)
    _require_host(session, PartyActor(user=user))
    _touch_session(db, session)
    revision = party_bus.utc_revision(session.updated_at)
    terminal_payload = _state_dict(db, session, ended=True)
    db.delete(session)
    db.commit()
    party_bus.clear_party_ephemeral(code)
    party_bus.publish(code, party_bus.StateFrame(revision, terminal_payload))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/{code}/members/{member_key}",
    status_code=status.HTTP_204_NO_CONTENT,
    description="Host-only: remove a member ('u:<id>') or guest ('g:<id>') from the party.",
)
def kick_member(
    code: str,
    member_key: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    session = _get_session(db, code)
    _require_host(session, PartyActor(user=user))
    kind, target_id = _parse_member_key(member_key)
    if kind == "u" and target_id == session.host_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Der Host kann sich nicht selbst aus der Party entfernen.",
        )
    if kind == "u":
        member = db.scalar(
            select(PartyMember).where(
                PartyMember.session_code == session.code,
                PartyMember.user_id == target_id,
            )
        )
        if member is None:
            raise HTTPException(status_code=404, detail="Party member not found")
        db.delete(member)
    else:
        guest = db.scalar(
            select(PartyGuest).where(
                PartyGuest.session_code == session.code,
                PartyGuest.id == target_id,
            )
        )
        if guest is None:
            raise HTTPException(status_code=404, detail="Party guest not found")
        db.delete(guest)
    karaoke_room.depart(session, member_key)
    _touch_session(db, session)
    _commit_state(db, session)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{code}/join", response_model=PartyState)
def join_party(
    code: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PartyState:
    session = _get_session(db, code)
    other_departures = _leave_other_parties(db, user, keep_code=session.code)
    _upsert_member(db, session, user)
    state = _commit_state_for(db, session, PartyActor(user=user))
    for other_code, other_frame in other_departures:
        party_bus.publish(other_code, other_frame)
    return state


@router.post(
    "/{code}/guest",
    response_model=PartyState,
    description=(
        "Join the party anonymously with a nickname. Sets an HttpOnly guest "
        "cookie scoped to this party's API path; no account is involved."
    ),
)
def join_as_guest(
    code: str,
    body: PartyGuestJoin,
    response: Response,
    db: Session = Depends(get_db),
) -> PartyState:
    session = _get_session(db, code)
    nickname = " ".join(body.nickname.split())
    if not nickname:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Der Nickname darf nicht nur aus Leerzeichen bestehen.",
        )
    taken = {g.nickname.casefold() for g in session.guests} | {
        m.display_name.casefold() for m in session.members
    }
    if nickname.casefold() in taken:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Der Nickname „{nickname}“ ist in dieser Party schon vergeben.",
        )
    if len(session.guests) >= _MAX_GUESTS:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Diese Party hat schon {_MAX_GUESTS} Gäste; es kann niemand mehr anonym beitreten.",
        )
    token = new_guest_token()
    guest = PartyGuest(
        session_code=session.code,
        nickname=nickname,
        token_hash=hash_guest_token(token),
    )
    db.add(guest)
    db.flush()
    _touch_session(db, session)
    state = _commit_state_for(db, session, PartyActor(guest=guest))
    set_guest_cookie(response, session.code, token)
    return state


@router.post("/{code}/karaoke", response_model=PartyState)
def update_karaoke(
    code: str,
    body: KaraokeCommand,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
) -> PartyState:
    """Guests can wish and withdraw. Only the host can start or end an exact turn."""
    begin_sqlite_write(db)
    session = db.scalar(select(PartySession).where(PartySession.code == code)
                        .with_for_update().execution_options(populate_existing=True))
    if session is None:
        raise HTTPException(404, "Party not found")
    _require_participant(session, actor)
    if not karaoke_room.apply(session, actor, body):
        payload = _state_dict(db, session)
        return PartyState(**{**payload, **_viewer_fields(session.host_id, actor)})
    _touch_session(db, session)
    return _commit_state_for(db, session, actor)


@router.post("/{code}/tracks", status_code=status.HTTP_204_NO_CONTENT)
def add_track(
    code: str,
    track: Track,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
    insert: Annotated[Literal["end", "next"], Query()] = "end",
) -> Response:
    _require_numeric_track_id(track)
    session = _music_session(db, code)
    if insert == "next":
        tracks = _ordered_tracks(session)
        target_pos = (
            session.current_index + 1
            if 0 <= session.current_index < len(tracks)
            else 0
        )
        for idx, existing in enumerate(tracks):
            existing.position = idx if idx < target_pos else idx + 1
        db.add(_party_track_row(db, session.code, track, target_pos, actor))
    else:
        next_pos = db.scalar(
            select(func.coalesce(func.max(PartyTrack.position), -1)).where(
                PartyTrack.session_code == session.code
            )
        )
        db.add(
            _party_track_row(
                db,
                session.code,
                track,
                (next_pos if next_pos is not None else -1) + 1,
                actor,
            )
        )
    _touch_session(db, session)
    _commit_state(db, session)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{code}/tracks/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_track(
    code: str,
    item_id: int,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
    defer_auto_dj: bool = False,
) -> Response:
    """The host removes any track; participants remove own (or any upcoming when guests_can_control)."""

    def load() -> tuple[PartySession, list[PartyTrack], PartyTrack, PartyTrack | None]:
        session = _music_session(db, code)
        tracks = _ordered_tracks(session)
        current = _current_track(session, tracks)
        removed = next((track for track in tracks if track.id == item_id), None)
        if removed is None:
            raise HTTPException(status_code=404, detail="Party track not found")
        if not _is_host(session, actor):
            if removed is current:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Der Titel läuft gerade; nur der Host kann ihn jetzt entfernen.",
                )
            if not session.guests_can_control and removed.added_by_member != actor.key:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Du kannst nur Titel entfernen, die du selbst hinzugefügt hast.",
                )
        return session, tracks, removed, current

    session, tracks, removed, current = load()
    candidates: list[dict] = []
    if current is removed and session.auto_dj and not defer_auto_dj:
        # Fetch the picks before writing anything: SQLite has one writer, and a
        # radio lookup inside the transaction would block all others for seconds.
        rest = [track for track in tracks if track.id != item_id]
        seed = _auto_dj_seed(rest, min(session.current_index, len(rest) - 1))
        if seed is not None:
            seed_deezer_id = seed.deezer_id
            before = session.current_index, [track.id for track in tracks]
            db.rollback()
            candidates = _auto_dj_candidates(seed_deezer_id)
            session, tracks, removed, current = load()
            if (session.current_index, [track.id for track in tracks]) != before:
                # The queue moved on meanwhile; picks for the old one do not fit.
                candidates = []
    remaining = [track for track in tracks if track.id != item_id]
    for position, track in enumerate(remaining):
        track.position = position
    db.delete(removed)
    now = _utcnow()
    if current is removed:
        party_bus.clear_skip_votes(session.code)
        # Continue with the following track, or the previous one at the end.
        session.current_index = min(session.current_index, len(remaining) - 1)
        session.position_sec = 0.0
        session.playback_updated_at = now
        session.playback_changed_by = actor.key
        session.playback_revision = (session.playback_revision or 0) + 1
        if not remaining:
            session.is_playing = False
        elif candidates and session.auto_dj:
            db.flush()
            db.expire(session, ["tracks"])
            _append_auto_dj_candidates(db, session, _ordered_tracks(session), candidates, 5)
    elif current is not None:
        session.current_index = remaining.index(current)
    _touch_session(db, session)
    _commit_state(db, session)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{code}/tracks/order", status_code=status.HTTP_204_NO_CONTENT)
def reorder_tracks(
    code: str,
    body: OrderUpdate,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
) -> Response:
    session = _music_session(db, code)
    _require_control(session, actor)
    tracks = _ordered_tracks(session)
    current_ids = {track.id for track in tracks}
    if (
        len(body.ids) != len(tracks)
        or len(set(body.ids)) != len(body.ids)
        or set(body.ids) != current_ids
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Party queue changed; reload before reordering",
        )
    current = _current_track(session, tracks)
    position_of = {item_id: i for i, item_id in enumerate(body.ids)}
    for track in tracks:
        track.position = position_of[track.id]
    if current is not None:
        session.current_index = position_of[current.id]
    _touch_session(db, session)
    _commit_state(db, session)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{code}/current", status_code=status.HTTP_204_NO_CONTENT)
def set_current(
    code: str,
    body: CurrentUpdate,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
    defer_auto_dj: bool = False,
) -> Response:
    session = _music_session(db, code)
    _require_control(session, actor)
    if body.index < -1 or body.index >= len(session.tracks):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Party playback index must be -1 or refer to an existing queue track",
        )
    old_index = session.current_index
    session.current_index = body.index
    if body.index != old_index:
        party_bus.clear_skip_votes(session.code)
    if body.index == -1:
        session.is_playing = False
    # A track change resets the playback clock so listeners re-sync from the top.
    session.position_sec = 0.0
    session.playback_updated_at = _utcnow()
    session.playback_changed_by = actor.key
    session.playback_revision = (session.playback_revision or 0) + 1
    if session.auto_dj and body.index >= 0 and not defer_auto_dj:
        _maybe_refill_auto_dj(db, session)
    _touch_session(db, session)
    _commit_state(db, session)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{code}/playback", status_code=status.HTTP_204_NO_CONTENT)
def set_playback(
    code: str,
    body: PlaybackUpdate,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
) -> Response:
    """Set play/pause + position (host, or any participant when guests_can_control is on).

    Listeners use ``position_sec`` together with elapsed time since
    ``playback_updated_at`` to stay in sync. ``playback_changed_by`` and
    ``playback_revision`` let the host apply remote participant changes cleanly.
    """
    session = _music_session(db, code)
    _require_control(session, actor)
    if not math.isfinite(body.position_sec) or body.position_sec < 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Party playback position must be a finite, non-negative number",
        )
    if body.is_playing and _current_track(session, _ordered_tracks(session)) is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Select a party track before starting playback",
        )
    now = _utcnow()
    if _playback_update_is_noop(session, body, actor_key=actor.key, now=now):
        # The host's keep-alive confirms what listeners already extrapolate:
        # no commit, no revision bump and no full-party fan-out to every member.
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    position_sec = body.position_sec
    if (
        session.is_playing
        and not body.is_playing
        and session.playback_updated_at is not None
        and not _is_host(session, actor)
    ):
        # A participant's pause means "stop where the music is now". A client
        # that sent the stored baseline without extrapolating it (it can be
        # minutes old, since host restatements are no-ops) would otherwise
        # rewind everyone; the host's own position stays authoritative.
        expected = _extrapolated_position(session, now)
        if body.position_sec < expected - _PLAYBACK_NOOP_TOLERANCE_SEC:
            position_sec = expected
    session.is_playing = body.is_playing
    session.position_sec = position_sec
    session.playback_updated_at = now
    session.playback_changed_by = actor.key
    session.playback_revision = (session.playback_revision or 0) + 1
    _touch_session(db, session)
    _commit_state(db, session)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# Same tolerance as the clients' MAX_PARTY_DRIFT_SEC: below it no listener
# would correct its position anyway.
_PLAYBACK_NOOP_TOLERANCE_SEC = 1.5


def _playback_update_is_noop(
    session: PartySession, body: PlaybackUpdate, *, actor_key: str, now: datetime
) -> bool:
    """True when ``body`` only restates the stored, extrapolated playback.

    Only the same actor's restatement counts: a change by someone else must
    still bump the revision so the host sees who last controlled playback.
    """
    if session.playback_updated_at is None:
        return False
    if session.is_playing != body.is_playing or session.playback_changed_by != actor_key:
        return False
    expected = _extrapolated_position(session, now)
    return abs(body.position_sec - expected) < _PLAYBACK_NOOP_TOLERANCE_SEC


def _extrapolated_position(session: PartySession, now: datetime) -> float:
    """The stored position plus the time since it was stored, while playing."""
    updated_at = session.playback_updated_at
    if updated_at is None:
        raise ValueError(f"Party {session.code} has no playback timestamp to extrapolate from")
    if updated_at.tzinfo is None:
        # SQLite returns naive datetimes for values written by _utcnow().
        updated_at = updated_at.replace(tzinfo=timezone.utc)
    if not session.is_playing:
        return session.position_sec
    return session.position_sec + max(0.0, (now - updated_at).total_seconds())


@router.get(
    "/{code}/events",
    response_class=Response,
    responses={
        200: {
            "description": "Server-Sent Events containing party state frames and heartbeat comments.",
            "content": {"text/event-stream": {"schema": {"type": "string"}}},
            "headers": {
                "Cache-Control": {"schema": {"type": "string"}},
                "X-Accel-Buffering": {"schema": {"type": "string"}},
            },
        },
    },
)
async def party_events(
    code: str,
    actor: PartyActor = Depends(get_party_actor),
) -> StreamingResponse:
    """SSE stream of the latest full party state, with idle heartbeats.

    EventSource cannot set headers, but auth is cookie-based so the session
    cookie rides along automatically through the proxy. Subscribe before
    a worker loads the initial canonical state so mutations during connection
    setup cannot disappear. No DB connection stays open for the stream's
    lifetime; revisions order subsequent in-memory frames.
    """
    # Read the actor's identity now; the stream outlives its DB session.
    viewer = _viewer_fields(-1, actor)
    viewer_user_id = actor.user.id if actor.user is not None else None
    subscription = party_bus.subscribe(code)
    try:
        host_id, initial = await run_in_threadpool(_stream_snapshot, code)
    except BaseException:
        party_bus.unsubscribe(code, subscription)
        raise
    viewer["is_host"] = viewer_user_id is not None and viewer_user_id == host_id

    def _stamp_viewer(payload: dict[str, Any]) -> dict[str, Any]:
        stamped = {**payload, **viewer}
        members = payload.get("members") or []
        if viewer_user_id is not None and any(m.get("is_host") for m in members):
            stamped["is_host"] = any(
                m.get("key") == viewer["viewer_key"] and bool(m.get("is_host"))
                for m in members
            )
        return stamped

    async def event_stream() -> AsyncIterator[str]:
        try:
            latest = subscription.take_latest(initial)
            frame = _stamp_viewer(latest.payload)
            yield f"data: {json.dumps(frame)}\n\n"
            if frame.get("ended"):
                return
            while True:
                try:
                    incoming = await asyncio.wait_for(
                        subscription.queue.get(), timeout=_HEARTBEAT_SEC
                    )
                except asyncio.TimeoutError:
                    # Comment frame: keeps proxies/browsers from closing an idle
                    # connection. EventSource ignores comment lines.
                    yield ": ping\n\n"
                    continue
                if incoming.updated_at <= latest.updated_at:
                    continue
                latest = incoming
                frame = _stamp_viewer(latest.payload)
                yield f"data: {json.dumps(frame)}\n\n"
                if frame.get("ended"):
                    return
        finally:
            # Runs on client disconnect (generator cancelled) — no leak.
            party_bus.unsubscribe(code, subscription)

    return _PartyEventResponse(event_stream(), code, subscription)


@router.post("/{code}/leave", status_code=status.HTTP_204_NO_CONTENT)
def leave_party(
    code: str,
    actor: PartyActor = Depends(get_party_actor),
    db: Session = Depends(get_db),
) -> Response:
    """Leave the party. A guest's identity ends with it (cookie cleared)."""
    session = _get_session(db, code)
    _touch_session(db, session)
    karaoke_room.depart(session, actor.key)
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    if actor.user is not None:
        db.execute(
            delete(PartyMember).where(
                PartyMember.session_code == session.code,
                PartyMember.user_id == actor.user.id,
            )
        )
    else:
        assert actor.guest is not None
        db.delete(actor.guest)
        clear_guest_cookie(response, session.code)
    _commit_state(db, session)
    return response
