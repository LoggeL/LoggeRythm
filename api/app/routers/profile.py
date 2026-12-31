"""User profile: avatar upload/serving and public profile pages."""
import glob
import os
from contextlib import ExitStack
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session

from ..auth import (
    clear_session_cookie,
    create_token,
    get_current_user,
    has_password,
    hash_password,
    revoke_sessions,
    set_session_cookie,
    verify_password,
)
from ..config import STORAGE_DIR
from ..db.accounts import lock_account
from ..db.models import (
    FollowedArtist,
    RadarArtistLabel,
    RadarExcludedAlbum,
    RadarFollowOverride,
    RadarSource,
    WeeklySelection,
    HiddenRecommendation,
    ImportJob,
    InboxItem,
    InviteCode,
    OAuthExchangeCode,
    OAuthState,
    PartyMember,
    Passkey,
    PasskeyChallenge,
    PartySession,
    PasswordResetToken,
    Play,
    Playlist,
    PlaylistCollaborator,
    PlaylistInvitation,
    PlaylistTrack,
    PrivateSessionInterval,
    SavedAlbum,
    StoredTrack,
    TrackRequest,
    User,
    UserFollow,
    UserPlaybackState,
    WrappedSnapshot,
)
from ..db.session import begin_sqlite_write, get_db
from ..email_identity import find_user_by_email, normalize_email
from ..schemas.auth import UserOut
from ..schemas.playlist import PlaylistSummary
from ..schemas.track import ArtistSummary
from ..services import connect_hub, party_bus, playlist_bus, social_bus
from ..services import diagnostics as diagnostics_service
from ..services import library_pins as pin_service
from ..services import playlist_folders as folder_service
from ..services import private_session as private_session_service
from ..services import prompt_mix as prompt_mix_service
from ..uploads import preserve_uploads, remove_uploads, stage_image_upload
from .playlists import build_playlist_summaries

router = APIRouter(prefix="/api", tags=["profile"])

_AVATARS_DIR = os.path.join(STORAGE_DIR, "avatars")


class PublicProfile(BaseModel):
    id: int
    display_name: str | None = None
    avatar_url: str | None = None
    playlists: list[PlaylistSummary]
    top_artists: list[ArtistSummary]


class MeUpdate(BaseModel):
    display_name: str | None = Field(default=None, max_length=120)
    email: EmailStr | None = None
    password: str | None = Field(default=None, min_length=8, max_length=128)
    current_password: str | None = Field(
        default=None,
        max_length=128,
        description="Required to change `email` or `password` when the account has a password "
        "(`has_password`); a missing or wrong one is answered with 403.",
    )


class PrivacySettings(BaseModel):
    """Account-level privacy choices. Every field is opt-in (default off)."""

    share_listening_activity: bool = Field(
        default=False,
        description="Show mutual follows the current track, device name and active Jam code "
        "(same value as the top-level "
        "`share_listening_activity`, which stays for older clients).",
    )
    diagnostics_transitions: bool = Field(
        default=False,
        description="Allow uploading transition diagnostics (kinds `smart`, `dj`).",
    )
    diagnostics_audio_performance: bool = Field(
        default=False,
        description="Allow uploading mixer performance diagnostics (kind `mixer`: "
        "underruns, clipping).",
    )
    diagnostics_include_tracks: bool = Field(
        default=False,
        description="Allow `from_track_id`/`to_track_id` in uploaded diagnostics.",
    )


class PrivacySettingsUpdate(BaseModel):
    """Partial privacy update; omitted or null fields stay unchanged.

    Turning a diagnostics category off deletes the account's stored events of
    that category; turning `diagnostics_include_tracks` off removes the track
    ids from stored events.
    """

    model_config = ConfigDict(extra="forbid")

    share_listening_activity: bool | None = None
    diagnostics_transitions: bool | None = None
    diagnostics_audio_performance: bool | None = None
    diagnostics_include_tracks: bool | None = None


class PlaybackSettings(BaseModel):
    crossfade_enabled: bool
    crossfade_duration_sec: int
    preferred_quality: Literal["lossless", "high", "saver"] = "high"
    share_listening_activity: bool = False
    # Response only. Older servers shared with every approved account.
    listening_activity_audience: Literal["mutual_follows"]
    dj_transitions_enabled: bool = False
    gapless_albums_enabled: bool = True
    auto_radio_enabled: bool = True
    privacy: PrivacySettings
    # End (UTC) of the active private listening session, ``null`` when off.
    # While set, plays are not recorded and friends activity hides the user.
    private_session_until: datetime | None = None


class PlaybackSettingsUpdate(BaseModel):
    crossfade_enabled: bool | None = None
    crossfade_duration_sec: int | None = None
    preferred_quality: Literal["lossless", "high", "saver"] | None = None
    share_listening_activity: bool | None = None
    dj_transitions_enabled: bool | None = None
    gapless_albums_enabled: bool | None = None
    auto_radio_enabled: bool | None = None
    privacy: PrivacySettingsUpdate | None = None
    # ``true`` (re)starts a 6-hour private listening session, ``false`` ends it.
    private_session: bool | None = None


def _user_out(u: User) -> UserOut:
    return UserOut(
        id=u.id,
        email=u.email,
        display_name=u.display_name,
        avatar_url=u.avatar_url,
        is_admin=u.is_admin,
        is_approved=u.is_approved,
        has_password=has_password(u.password_hash),
        google_linked=bool(u.google_sub),
    )


def _playback_settings(user: User) -> PlaybackSettings:
    quality = (
        user.preferred_quality
        if user.preferred_quality in ("lossless", "high", "saver")
        else "high"
    )
    return PlaybackSettings(
        crossfade_enabled=bool(user.crossfade_enabled),
        crossfade_duration_sec=int(user.crossfade_duration_sec or 0),
        preferred_quality=quality,  # type: ignore[arg-type]
        share_listening_activity=bool(user.share_listening_activity),
        listening_activity_audience="mutual_follows",
        dj_transitions_enabled=bool(user.dj_transitions_enabled),
        gapless_albums_enabled=bool(user.gapless_albums_enabled),
        auto_radio_enabled=bool(user.auto_radio_enabled),
        privacy=PrivacySettings(
            share_listening_activity=bool(user.share_listening_activity),
            diagnostics_transitions=bool(user.privacy_diagnostics_transitions),
            diagnostics_audio_performance=bool(user.privacy_diagnostics_audio_performance),
            diagnostics_include_tracks=bool(user.privacy_diagnostics_include_tracks),
        ),
        private_session_until=private_session_service.private_session_until(user),
    )


def _remove_avatar_files(user_id: int, keep_path: str | None = None) -> None:
    remove_uploads(_AVATARS_DIR, str(user_id), keep_path)


@router.put("/me/avatar", response_model=UserOut)
def set_avatar(
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserOut:
    with stage_image_upload(file, _AVATARS_DIR) as image:
        user = _lock_account(db, user)
        user.avatar_url = f"/api/users/{user.id}/avatar?v={image.version}"
        db.flush()
        with image.install(str(user.id)):
            db.commit()
    db.refresh(user)
    return _user_out(user)


def _require_current_password(user: User, given: str | None) -> None:
    """An open session alone must not be enough to take an account over.

    Accounts that sign in with Google or a passkey only have nothing to ask for.
    403, not 401: clients end their session on a 401.
    """
    if not has_password(user.password_hash):
        return
    if not given:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bitte gib dein aktuelles Passwort ein. "
            "Fehlt das Feld dafür, aktualisiere die App.",
        )
    if not verify_password(given, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Das aktuelle Passwort stimmt nicht.",
        )


@router.patch("/me", response_model=UserOut)
def update_me(
    body: MeUpdate,
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserOut:
    normalized_email = normalize_email(str(body.email if body.email is not None else user.email))
    email_changes = normalized_email != normalize_email(user.email)
    if body.password or email_changes:
        _require_current_password(user, body.current_password)
    if body.display_name is not None:
        user.display_name = body.display_name.strip() or user.display_name
    if email_changes:
        taken = find_user_by_email(
            db,
            normalized_email,
            exclude_user_id=user.id,
        )
        if taken is not None:
            raise HTTPException(status_code=409, detail="E-Mail ist bereits vergeben.")
        user.email = normalized_email
    if body.password:
        user.password_hash = hash_password(body.password)
        # Whoever still holds an older session must not outlive the new password.
        revoke_sessions(user)
    db.commit()
    db.refresh(user)
    if body.password:
        connect_hub.hub.evict_user(
            user.id,
            close_reason="Sessions revoked",
            command_error="The account's sessions were revoked by a password change",
        )
        # The client that changed the password stays signed in.
        set_session_cookie(response, create_token(user.id))
    return _user_out(user)


def _lock_account(db: Session, user: User) -> User:
    current = lock_account(db, user)
    if current is None:
        raise HTTPException(status_code=409, detail="Das Konto hat sich inzwischen geändert.")
    return current


@router.delete("/me", status_code=status.HTTP_204_NO_CONTENT)
def delete_me(
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    """Delete the current user's account and all of their data.

    Playlists (+tracks), likes and follows cascade via the ORM; play events,
    party memberships, hosted parties and invite codes have no ORM cascade and
    are cleaned up explicitly so no orphaned rows survive.
    """
    if user.is_admin:
        # Two simultaneous departures must not each count the other admin.
        # Acquire the rows in a consistent order before locking one account.
        begin_sqlite_write(db)
        admins = db.scalars(
            select(User.id).where(User.is_admin.is_(True)).order_by(User.id).with_for_update()
        ).all()
        if not any(other != user.id for other in admins):
            raise HTTPException(
                status_code=400,
                detail="Der letzte Admin kann sein Konto nicht löschen.",
            )

    purge_user_account(db, user)
    clear_session_cookie(response)


def purge_user_account(db: Session, user: User) -> None:
    """Delete a user plus all rows, files, and in-memory live state."""
    from . import home as home_router
    from . import party as party_router

    # Lock before reading dependent rows so concurrent uploads cannot outlive
    # their owner, even if they started while the account still existed.
    user = _lock_account(db, user)
    user_id = user.id
    owned_playlists = list(
        db.scalars(select(Playlist).where(Playlist.user_id == user_id)).all()
    )
    playlist_revs = [(pl.id, int(pl.revision or 0) + 1) for pl in owned_playlists]

    # Capture terminal SSE frames for hosted parties before removing rows.
    hosted_party_frames: list[tuple[str, party_bus.StateFrame]] = []
    for session in list(
        db.scalars(select(PartySession).where(PartySession.host_id == user_id)).all()
    ):
        party_router._touch_session(db, session)
        revision = party_bus.utc_revision(session.updated_at)
        terminal_payload = party_router._state_dict(db, session, ended=True)
        hosted_party_frames.append(
            (session.code, party_bus.StateFrame(revision, terminal_payload))
        )
        db.delete(session)

    db.execute(delete(Play).where(Play.user_id == user_id))
    db.execute(delete(RadarFollowOverride).where(RadarFollowOverride.user_id == user_id))
    db.execute(delete(RadarExcludedAlbum).where(RadarExcludedAlbum.user_id == user_id))
    db.execute(delete(RadarArtistLabel).where(RadarArtistLabel.user_id == user_id))
    db.execute(delete(RadarSource).where(RadarSource.user_id == user_id))
    db.execute(delete(WeeklySelection).where(WeeklySelection.user_id == user_id))
    db.execute(delete(WrappedSnapshot).where(WrappedSnapshot.user_id == user_id))
    db.execute(
        delete(PrivateSessionInterval).where(PrivateSessionInterval.user_id == user_id)
    )
    db.execute(delete(SavedAlbum).where(SavedAlbum.user_id == user_id))
    # Folders are private; owned playlists also leave every other user's folders.
    folder_service.purge_user_folders(db, user_id)
    folder_service.detach_playlists(db, playlist_ids=[pl.id for pl in owned_playlists])
    # Pins are private; owned playlists also leave every collaborator's pins.
    pin_service.purge_user_pins(db, user_id)
    pin_service.unpin(db, "playlist", [pl.id for pl in owned_playlists], user_id=None)
    diagnostics_service.delete_user_events(db, user_id)
    db.execute(delete(TrackRequest).where(TrackRequest.user_id == user_id))
    db.execute(
        update(StoredTrack)
        .where(StoredTrack.requested_by_user_id == user_id)
        .values(requested_by_user_id=None)
    )
    db.execute(delete(PasswordResetToken).where(PasswordResetToken.user_id == user_id))
    db.execute(delete(OAuthExchangeCode).where(OAuthExchangeCode.user_id == user_id))
    db.execute(delete(OAuthState).where(OAuthState.link_user_id == user_id))
    db.execute(delete(Passkey).where(Passkey.user_id == user_id))
    db.execute(delete(PasskeyChallenge).where(PasskeyChallenge.user_id == user_id))
    db.execute(delete(ImportJob).where(ImportJob.user_id == user_id))
    db.execute(delete(UserPlaybackState).where(UserPlaybackState.user_id == user_id))
    db.execute(delete(HiddenRecommendation).where(HiddenRecommendation.user_id == user_id))
    db.execute(delete(PartyMember).where(PartyMember.user_id == user_id))
    db.execute(
        delete(InboxItem).where(
            or_(InboxItem.sender_id == user_id, InboxItem.recipient_id == user_id)
        )
    )
    db.execute(
        delete(UserFollow).where(
            or_(UserFollow.follower_id == user_id, UserFollow.followee_id == user_id)
        )
    )
    db.execute(delete(PlaylistCollaborator).where(PlaylistCollaborator.user_id == user_id))
    db.execute(
        update(Playlist)
        .where(Playlist.blend_partner_user_id == user_id)
        .values(blend_partner_user_id=None)
    )
    db.execute(
        update(PlaylistCollaborator)
        .where(PlaylistCollaborator.added_by_user_id == user_id)
        .values(added_by_user_id=None)
    )
    db.execute(
        update(PlaylistTrack)
        .where(PlaylistTrack.added_by_user_id == user_id)
        .values(added_by_user_id=None)
    )
    db.execute(
        delete(PlaylistInvitation).where(PlaylistInvitation.invitee_user_id == user_id)
    )
    db.execute(
        update(PlaylistInvitation)
        .where(PlaylistInvitation.inviter_user_id == user_id)
        .values(inviter_user_id=None)
    )
    db.execute(delete(InviteCode).where(InviteCode.created_by == user_id))
    # Older invitations only recorded the user. Claims happen at signup,
    # so preserve that time before removing the reference to the account.
    db.execute(
        update(InviteCode)
        .where(InviteCode.used_by == user_id)
        .values(used_by=None, used_at=func.coalesce(InviteCode.used_at, user.created_at))
    )
    db.delete(user)
    db.flush()
    # Before the commit: if an image cannot be deleted, the error must mean
    # "account still there, try again", not a half-deleted account whose image
    # the next user with this id would inherit.
    covers = os.path.join(STORAGE_DIR, "covers")
    failures: list[Exception] = []
    with ExitStack() as images:
        for directory, remove, owner_id in (
            *((covers, _remove_playlist_cover_files, pid) for pid, _rev in playlist_revs),
            (_AVATARS_DIR, _remove_avatar_files, user_id),
        ):
            try:
                images.enter_context(preserve_uploads(directory, str(owner_id)))
                remove(owner_id)
            except (OSError, RuntimeError) as exc:
                failures.append(exc)
        if failures:
            raise ExceptionGroup(
                f"Account {user_id} was not deleted: its images could not be removed", failures
            )
        db.commit()

    # Evict live in-memory state after commit so no zombie WS/SSE state lingers.
    connect_hub.hub.evict_user(user_id)
    # SQLite reuses a deleted user's id: the next account must not inherit
    # this one's cached Tagesmix, „Für dich" mixes or KI-Mixe (the keys also
    # carry created_at, which covers a load still in flight right now).
    home_router.discard_daypart_mixes(user_id)
    home_router.discard_release_radar(user_id)
    home_router.discard_personal_mixes(user_id)
    prompt_mix_service.discard_user(user_id)
    social_bus.notify()
    for code, terminal_frame in hosted_party_frames:
        party_bus.clear_party_ephemeral(code)
        party_bus.publish(code, terminal_frame)
    for pid, next_rev in playlist_revs:
        playlist_bus.publish_deleted(pid, next_rev)


def _remove_playlist_cover_files(playlist_id: int) -> None:
    remove_uploads(os.path.join(STORAGE_DIR, "covers"), str(playlist_id))


@router.get("/me/settings", response_model=PlaybackSettings)
def get_settings(user: User = Depends(get_current_user)) -> PlaybackSettings:
    return _playback_settings(user)


@router.patch("/me/settings", response_model=PlaybackSettings)
def update_settings(
    body: PlaybackSettingsUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PlaybackSettings:
    user = _lock_account(db, user)
    activity_changed = False
    privacy = body.privacy
    share = body.share_listening_activity
    if privacy is not None and privacy.share_listening_activity is not None:
        if share is not None and share != privacy.share_listening_activity:
            raise HTTPException(
                status_code=422,
                detail=(
                    "share_listening_activity and privacy.share_listening_activity "
                    "disagree; send one of them, or both with the same value."
                ),
            )
        share = privacy.share_listening_activity
    if body.crossfade_duration_sec is not None:
        if body.crossfade_duration_sec < 0 or body.crossfade_duration_sec > 12:
            raise HTTPException(
                status_code=422,
                detail="Die Crossfade-Dauer muss zwischen 0 und 12 Sekunden liegen.",
            )
        user.crossfade_duration_sec = body.crossfade_duration_sec
    if body.crossfade_enabled is not None:
        user.crossfade_enabled = body.crossfade_enabled
    if body.preferred_quality is not None:
        user.preferred_quality = body.preferred_quality
    if share is not None:
        if bool(user.share_listening_activity) != share:
            activity_changed = True
        user.share_listening_activity = share
    if body.dj_transitions_enabled is not None:
        user.dj_transitions_enabled = body.dj_transitions_enabled
    if body.gapless_albums_enabled is not None:
        user.gapless_albums_enabled = body.gapless_albums_enabled
    if body.auto_radio_enabled is not None:
        user.auto_radio_enabled = body.auto_radio_enabled
    if privacy is not None:
        _apply_diagnostics_privacy(db, user, privacy)
    if body.private_session is not None:
        if body.private_session:
            private_session_service.start_private_session(db, user)
        else:
            private_session_service.end_private_session(db, user)
        # Friends activity must drop (or re-show) the user right away.
        activity_changed = True
    db.commit()
    db.refresh(user)
    if activity_changed:
        social_bus.notify()
    return _playback_settings(user)


def _apply_diagnostics_privacy(
    db: Session, user: User, privacy: PrivacySettingsUpdate
) -> None:
    """Store diagnostics consent; revoking it deletes the affected data now.

    Runs in the settings request's transaction, so the consent flag and the
    deletion of already uploaded events commit together. The user row is
    locked first (a no-op on SQLite, whose write lock already serializes this
    with uploads) so an upload in flight either commits before the deletion
    below sees its rows, or re-reads the revoked consent and is refused.
    """
    diagnostics_service.lock_user_consents(db, user.id)
    if privacy.diagnostics_transitions is not None:
        user.privacy_diagnostics_transitions = privacy.diagnostics_transitions
        if not privacy.diagnostics_transitions:
            diagnostics_service.delete_user_events(
                db,
                user.id,
                diagnostics_service.SETTING_KINDS["diagnostics_transitions"],
            )
    if privacy.diagnostics_audio_performance is not None:
        user.privacy_diagnostics_audio_performance = privacy.diagnostics_audio_performance
        if not privacy.diagnostics_audio_performance:
            diagnostics_service.delete_user_events(
                db,
                user.id,
                diagnostics_service.SETTING_KINDS["diagnostics_audio_performance"],
            )
    if privacy.diagnostics_include_tracks is not None:
        user.privacy_diagnostics_include_tracks = privacy.diagnostics_include_tracks
        if not privacy.diagnostics_include_tracks:
            diagnostics_service.strip_user_track_ids(db, user.id)


@router.get("/users/{user_id}/avatar")
def get_avatar(user_id: int) -> FileResponse:
    for f in glob.glob(os.path.join(glob.escape(_AVATARS_DIR), f"{user_id}.*")):
        if os.path.isfile(f):
            return FileResponse(f)
    raise HTTPException(status_code=404, detail="Kein Avatar")


@router.get("/users/{user_id}", response_model=PublicProfile)
def public_profile(
    user_id: int,
    db: Session = Depends(get_db),
) -> PublicProfile:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")

    public_rows = list(
        db.scalars(
            select(Playlist)
            .where(Playlist.user_id == user.id, Playlist.is_public.is_(True))
            .order_by(Playlist.created_at.desc(), Playlist.id.desc())
        ).all()
    )
    playlists = build_playlist_summaries(db, public_rows, viewer=None)

    follows = list(
        db.scalars(
            select(FollowedArtist)
            .where(FollowedArtist.user_id == user.id)
            .order_by(FollowedArtist.created_at.desc())
        ).all()
    )
    followed_pictures_by_id = {
        fa.artist_id: (fa.picture_url or "") for fa in follows if fa.artist_id
    }
    followed_pictures_by_name = {
        fa.name.casefold(): (fa.picture_url or "") for fa in follows if fa.name
    }

    play_rows = db.execute(
        select(
            Play.artist_id,
            Play.artist,
            func.max(Play.cover_url).label("cover_url"),
            func.count(Play.id).label("plays"),
        )
        .where(Play.user_id == user.id, Play.artist != "")
        .group_by(Play.artist_id, Play.artist)
        .order_by(func.count(Play.id).desc())
        .limit(10)
    ).all()

    if play_rows:
        top_artists = [
            ArtistSummary(
                id=str(r.artist_id or ""),
                name=r.artist or "",
                picture=(
                    followed_pictures_by_id.get(str(r.artist_id or ""))
                    or followed_pictures_by_name.get((r.artist or "").casefold())
                    or r.cover_url
                    or ""
                ),
            )
            for r in play_rows
        ]
    else:
        top_artists = [
            ArtistSummary(
                id=fa.artist_id,
                name=fa.name,
                picture=fa.picture_url or "",
            )
            for fa in follows
        ]

    return PublicProfile(
        id=user.id,
        display_name=user.display_name,
        avatar_url=user.avatar_url,
        playlists=playlists,
        top_artists=top_artists,
    )
