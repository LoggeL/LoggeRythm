"""SQLAlchemy ORM models for SpotiFrei."""
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    false,
    text,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .session import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        Index(
            "uq_users_google_sub",
            "google_sub",
            unique=True,
            sqlite_where=text("google_sub IS NOT NULL"),
            postgresql_where=text("google_sub IS NOT NULL"),
        ),
        Index(
            "uq_users_webauthn_user_handle",
            "webauthn_user_handle",
            unique=True,
            sqlite_where=text("webauthn_user_handle IS NOT NULL"),
            postgresql_where=text("webauthn_user_handle IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False, index=True)
    # Empty string "" serves as the explicit no-password sentinel for OAuth-only accounts.
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    google_sub: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Set when a signed-in user linked Google from the profile. Such a link
    # may come from someone who never owned the email address, so a password
    # reset (proof of the address) removes links made before it. Accounts
    # created by Google, or linked by the former email match, have no date.
    google_linked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Random WebAuthn user handle (base64url), assigned with the first passkey.
    webauthn_user_handle: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Sessions (JWT iat) issued before this instant are revoked by a password reset or change.
    sessions_valid_after: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    display_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    avatar_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    is_admin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_approved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    crossfade_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    crossfade_duration_sec: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    share_listening_activity: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    preferred_quality: Mapped[str] = mapped_column(
        String(16), nullable=False, default="high", server_default="high"
    )
    # Beat-matched DJ transitions in the Android player (opt-in).
    dj_transitions_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # Adjacent tracks of the same album play gapless, without crossfade or DJ
    # transition, in the Android player (live albums, DJ mixes; opt-out).
    gapless_albums_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )
    # Automatic radio continuation when the queue runs out (opt-out; default on).
    auto_radio_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )
    # Privacy consent for uploading Android diagnostics (all opt-in). See
    # docs/CLIENT_DIAGNOSTICS.md: the server refuses events without consent.
    privacy_diagnostics_transitions: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    privacy_diagnostics_audio_performance: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    privacy_diagnostics_include_tracks: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # Private listening session: until this instant (naive UTC) plays are not
    # recorded and the user is hidden from friends activity. See
    # services/private_session.py.
    private_session_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    playlists: Mapped[list["Playlist"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
        foreign_keys="Playlist.user_id",
    )
    likes: Mapped[list["Like"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    download_templates: Mapped[list["DownloadTemplate"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    follows: Mapped[list["FollowedArtist"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )


class DownloadTemplate(Base):
    """Named filename patterns a user picks when downloading songs or playlists."""

    __tablename__ = "download_templates"
    __table_args__ = (
        UniqueConstraint("user_id", "name", name="uq_download_template_user_name"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    track_pattern: Mapped[str] = mapped_column(String(200), nullable=False)
    playlist_pattern: Mapped[str] = mapped_column(String(200), nullable=False)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    user: Mapped["User"] = relationship(back_populates="download_templates")


class Playlist(Base):
    __tablename__ = "playlists"
    # A pending import or a second device can still hold a deleted playlist ID.
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    cover_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    is_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_collaborative: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    revision: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    # Set by ``POST /api/playlists/blend/{other_user_id}``. Blend covers are
    # drawn from the two members' avatars, so the flag must not be inferred
    # from the (renamable) playlist name at read time.
    is_blend: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # The other user the blend was made with. Recorded at creation so a later
    # collaborator never takes their place on the cover; the partner is shown
    # only while this user is still a collaborator.
    blend_partner_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    user: Mapped["User"] = relationship(
        back_populates="playlists", foreign_keys="Playlist.user_id"
    )
    tracks: Mapped[list["PlaylistTrack"]] = relationship(
        back_populates="playlist",
        cascade="all, delete-orphan",
        # `position` predates stable entry mutation and old rows may contain
        # ties.  The immutable primary key makes reads deterministic without a
        # destructive data rewrite; every new reorder writes unique positions.
        order_by=lambda: (PlaylistTrack.position, PlaylistTrack.id),
    )
    collaborators: Mapped[list["PlaylistCollaborator"]] = relationship(
        back_populates="playlist",
        cascade="all, delete-orphan",
        order_by=lambda: (PlaylistCollaborator.joined_at, PlaylistCollaborator.id),
    )
    invitations: Mapped[list["PlaylistInvitation"]] = relationship(
        back_populates="playlist",
        cascade="all, delete-orphan",
        order_by=lambda: (PlaylistInvitation.created_at, PlaylistInvitation.id),
    )


class PlaylistTrack(Base):
    __tablename__ = "playlist_tracks"
    __table_args__ = (
        # Storage cleanup and loudness updates look tracks up across playlists.
        Index("ix_playlist_tracks_deezer_id", "deezer_id"),
        # A stale edit must never resolve to a newly added occurrence.
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    playlist_id: Mapped[int] = mapped_column(
        ForeignKey("playlists.id"), nullable=False, index=True
    )
    deezer_id: Mapped[str] = mapped_column(String(32), nullable=False)
    isrc: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")
    title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    # Full performer credit list as a JSON string (see schemas.track helpers).
    artists_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    album: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    album_id: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    cover_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    duration_sec: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    loudness_gain_db: Mapped[float | None] = mapped_column(Float, nullable=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    added_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    added_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    playlist: Mapped["Playlist"] = relationship(back_populates="tracks")


class PlaylistCollaborator(Base):
    """Non-owner collaborator on a playlist (owner lives on ``Playlist.user_id``)."""

    __tablename__ = "playlist_collaborators"
    __table_args__ = (
        UniqueConstraint("playlist_id", "user_id", name="uq_playlist_collaborator"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    playlist_id: Mapped[int] = mapped_column(
        ForeignKey("playlists.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    role: Mapped[str] = mapped_column(
        String(24), nullable=False, default="editor", server_default="editor"
    )
    added_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    joined_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)

    playlist: Mapped["Playlist"] = relationship(back_populates="collaborators")


class PlaylistInvitation(Base):
    """Pending invitation of an existing account to collaborate on a playlist.

    The owner picks the account; the invitee accepts (becomes a
    ``PlaylistCollaborator``) or declines. Either answer deletes the row, so a
    row always means "still waiting for the invitee".
    """

    __tablename__ = "playlist_invitations"
    __table_args__ = (
        UniqueConstraint(
            "playlist_id", "invitee_user_id", name="uq_playlist_invitation"
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    playlist_id: Mapped[int] = mapped_column(
        ForeignKey("playlists.id", ondelete="CASCADE"), nullable=False, index=True
    )
    invitee_user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    inviter_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)

    playlist: Mapped["Playlist"] = relationship(back_populates="invitations")


class PlaylistFolder(Base):
    """A user's own grouping of library playlists (owned or collaborated).

    Folders are private to their owner and never change the playlists they
    hold: deleting a folder only returns its playlists to the top level.
    """

    __tablename__ = "playlist_folders"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class PlaylistFolderEntry(Base):
    """Membership of one library playlist in one of the user's folders.

    ``user_id`` repeats the folder owner so a playlist sits in at most one
    folder per user (``uq_playlist_folder_entry_user_playlist``).
    """

    __tablename__ = "playlist_folder_entries"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "playlist_id", name="uq_playlist_folder_entry_user_playlist"
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    folder_id: Mapped[int] = mapped_column(
        ForeignKey("playlist_folders.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    playlist_id: Mapped[int] = mapped_column(
        ForeignKey("playlists.id", ondelete="CASCADE"), nullable=False, index=True
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    added_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class Like(Base):
    __tablename__ = "likes"
    __table_args__ = (
        UniqueConstraint("user_id", "deezer_id", name="uq_like_user_track"),
        Index("ix_likes_user_isrc", "user_id", "isrc"),
        # Storage cleanup and loudness updates look tracks up across users.
        Index("ix_likes_deezer_id", "deezer_id"),
        Index(
            "uq_like_user_isrc",
            "user_id",
            "isrc",
            unique=True,
            sqlite_where=text("isrc != ''"),
            postgresql_where=text("isrc != ''"),
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    deezer_id: Mapped[str] = mapped_column(String(32), nullable=False)
    isrc: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")
    title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    # Full performer credit list as a JSON string (see schemas.track helpers).
    artists_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    album: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    album_id: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    cover_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    duration_sec: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    loudness_gain_db: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    user: Mapped["User"] = relationship(back_populates="likes")


class FollowedArtist(Base):
    __tablename__ = "followed_artists"
    __table_args__ = (
        UniqueConstraint("user_id", "artist_id", name="uq_follow_user_artist"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    artist_id: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    picture_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    user: Mapped["User"] = relationship(back_populates="follows")


class SavedAlbum(Base):
    """An album the user saved to their library ("Gespeicherte Alben")."""

    __tablename__ = "saved_albums"
    __table_args__ = (
        UniqueConstraint("user_id", "album_id", name="uq_saved_album_user_album"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    album_id: Mapped[str] = mapped_column(String(32), nullable=False)
    title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist_id: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    cover_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    release_date: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    track_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)


class InviteCode(Base):
    """An admin-issued invite; registering with it auto-approves the account."""

    __tablename__ = "invite_codes"

    code: Mapped[str] = mapped_column(String(16), primary_key=True)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    used_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)
    used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    @classmethod
    def unused(cls):
        """SQL condition shared by signup, the atomic claim and admin totals.

        Account deletion unlinks the recipient but never resets the claim.
        """
        return cls.used_by.is_(None) & cls.used_at.is_(None)


class Play(Base):
    """A recorded play event, for personal listening statistics."""

    __tablename__ = "plays"
    __table_args__ = (
        Index("uq_play_user_event_id", "user_id", "event_id", unique=True),
        # Nearly every history query filters by user and a played_at range or
        # order (history paging, stats windows, radar, Tagesmix seeds). The
        # implicit rowid makes the (played_at desc, id desc) cursor sort-free.
        Index("ix_plays_user_played_at", "user_id", "played_at"),
        # Each candidate lyric hit checks scope. A user-only index makes a
        # common word scan the entire history once per matching recording.
        Index("ix_plays_user_deezer_id", "user_id", "deezer_id"),
        # The Hörjahr artwork proxy allowlists a URL by looking it up among the
        # user's play covers; without this index that probe scans all plays.
        Index("ix_plays_user_cover_url", "user_id", "cover_url"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    event_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True)
    deezer_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist_id: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    # Full performer credit list as a JSON string (see schemas.track helpers).
    artists_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    album: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    album_id: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    cover_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    duration_sec: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    played_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, index=True)


class PrivateSessionInterval(Base):
    """One private listening session of a user: ``[started_at, ended_at)`` in naive UTC.

    Plays are recorded late (the Android playback journal retries for up to a
    week), so whether a play was private is decided by the time it happened, not
    by the session state when it arrives. ``ended_at`` is the planned expiry
    while the session runs and the actual end once it is switched off early.
    See services/private_session.py.
    """

    __tablename__ = "private_session_intervals"
    __table_args__ = (
        Index("ix_private_session_intervals_user_ended", "user_id", "ended_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    started_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    ended_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)


class PartySession(Base):
    __tablename__ = "party_sessions"

    code: Mapped[str] = mapped_column(String(12), primary_key=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    host_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    current_index: Mapped[int] = mapped_column(Integer, nullable=False, default=-1)
    # Host-authoritative playback state, broadcast to guests via SSE.
    is_playing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    position_sec: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    playback_updated_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    # Spotify Jam-style permission: allow non-host participants to control
    # playback, reorder the queue, and remove upcoming non-playing tracks.
    guests_can_control: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # Member key ("u:<id>" or "g:<id>") of whoever last changed playback/current.
    playback_changed_by: Mapped[str] = mapped_column(
        String(24), nullable=False, default="", server_default=""
    )
    # Strictly monotonic counter incremented on explicit playback/current changes.
    playback_revision: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    # A Karaoke Jam owns its own catalog and turns, never the player's music queue.
    karaoke_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Party Auto-DJ: automatically append radio picks when queue runs low.
    auto_dj: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    tracks: Mapped[list["PartyTrack"]] = relationship(
        back_populates="session",
        cascade="all, delete-orphan",
        order_by="PartyTrack.position",
    )
    members: Mapped[list["PartyMember"]] = relationship(
        back_populates="session", cascade="all, delete-orphan"
    )
    guests: Mapped[list["PartyGuest"]] = relationship(
        back_populates="session",
        cascade="all, delete-orphan",
        order_by="PartyGuest.id",
    )


class PartyTrack(Base):
    __tablename__ = "party_tracks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    session_code: Mapped[str] = mapped_column(
        ForeignKey("party_sessions.code"), nullable=False, index=True
    )
    deezer_id: Mapped[str] = mapped_column(String(32), nullable=False)
    title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist_id: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    # Full performer credit list as a JSON string (see schemas.track helpers).
    artists_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    album: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    album_id: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    cover_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    duration_sec: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    loudness_gain_db: Mapped[float | None] = mapped_column(Float, nullable=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    added_by: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    # Who added it, as a party member key ("u:<user id>" or "g:<guest id>").
    # Lets members remove their own additions. "" for rows from before this.
    added_by_member: Mapped[str] = mapped_column(
        String(24), nullable=False, default="", server_default=""
    )
    added_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    session: Mapped["PartySession"] = relationship(back_populates="tracks")


class PartyMember(Base):
    __tablename__ = "party_members"
    __table_args__ = (
        UniqueConstraint("session_code", "user_id", name="uq_party_member"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    session_code: Mapped[str] = mapped_column(
        ForeignKey("party_sessions.code"), nullable=False, index=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    last_seen: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    session: Mapped["PartySession"] = relationship(back_populates="members")


class PartyGuest(Base):
    """An anonymous party participant: a nickname and nothing else.

    Guests have no account. They hold a random token in a cookie scoped to
    their party's API path; only its SHA-256 is stored. A guest can see the
    party, add tracks and remove their own additions — never anything outside
    this one party.
    """

    __tablename__ = "party_guests"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    session_code: Mapped[str] = mapped_column(
        ForeignKey("party_sessions.code"), nullable=False, index=True
    )
    nickname: Mapped[str] = mapped_column(String(40), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)
    last_seen: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)

    session: Mapped["PartySession"] = relationship(back_populates="guests")


class WeeklySelection(Base):
    """The first non-empty weekly draw is shared by the app, Web and download jobs."""
    __tablename__ = "weekly_selections"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    monday: Mapped[str] = mapped_column(String(10), nullable=False)
    ticket: Mapped[str] = mapped_column(String(32), nullable=False)
    tracks_json: Mapped[str | None] = mapped_column(Text, nullable=True)


class RadarFollowOverride(Base):
    """Correct an imported follow for radar only. A null target mutes a duplicate.

    The original subscription remains in the library. An explicit unfollow
    ends its correction, so following that artist again starts clean.
    """
    __tablename__ = "radar_follow_overrides"
    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "artist_id"], ["followed_artists.user_id", "followed_artists.artist_id"],
            ondelete="CASCADE",
        ),
        CheckConstraint(
            "(target_id IS NULL AND target_name IS NULL) OR "
            "(target_id IS NOT NULL AND target_id <> '' AND target_id <> artist_id "
            "AND target_name IS NOT NULL AND trim(target_name) <> '')",
            name="ck_radar_follow_target",
        ),
    )

    user_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    artist_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    target_id: Mapped[str | None] = mapped_column(String(32))
    target_name: Mapped[str | None] = mapped_column(String(500))


class RadarExcludedAlbum(Base):
    """An unrelated release on a shared artist page, scoped to one listener and source."""
    __tablename__ = "radar_excluded_albums"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    artist_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    album_id: Mapped[str] = mapped_column(String(32), primary_key=True)


class RadarArtistLabel(Base):
    """Approved record labels for one listener watching a shared artist ID.

    No rows means the ordinary, unrestricted discography. Independent of
    RadarSource so rotating out of the watch list does not lose a correction.
    """
    __tablename__ = "radar_artist_labels"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    artist_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    label: Mapped[str] = mapped_column(String(255), primary_key=True)


class RadarSource(Base):
    """Last successful response for one listener and artist, across server restarts."""
    __tablename__ = "radar_sources"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    artist_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    checked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    retry_after: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    tracks_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")


class StoredLyrics(Base):
    __tablename__ = "stored_lyrics"

    deezer_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    lines_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    synced: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    source: Mapped[str] = mapped_column(String(40), nullable=False, default="lrclib")
    ai_generated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Local transcription in the legacy whisper_* columns so existing clients
    # can toggle between provider lyrics and the AI transcription. NULL until a
    # client requests variant=ai; unused when the primary is already AI.
    whisper_lines_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    whisper_source: Mapped[str | None] = mapped_column(String(40), nullable=True)
    instrumental: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)


class StoredLyricsTranslation(Base):
    """Groq translation of one stored lyrics variant into one target language.

    ``source_hash`` fingerprints the exact source line texts that were
    translated; when the stored lyrics change (e.g. a word-timed refresh), the
    hash no longer matches and the translation is redone instead of serving
    lines that no longer align with the original.
    """

    __tablename__ = "stored_lyrics_translations"

    deezer_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    language: Mapped[str] = mapped_column(String(8), primary_key=True)
    variant: Mapped[str] = mapped_column(String(16), primary_key=True)
    source_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    source_language: Mapped[str] = mapped_column(String(16), nullable=False)
    already_in_target: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # JSON list of translated line texts, index-aligned with the source lines.
    # NULL when the lyrics already are in the target language.
    lines_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    model: Mapped[str] = mapped_column(String(120), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)


class StoredTrack(Base):
    __tablename__ = "stored_tracks"

    deezer_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    file_path: Mapped[str] = mapped_column(String(1000), nullable=False)
    title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    album: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    cover_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    duration_sec: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="ready")
    audio_format: Mapped[str] = mapped_column(
        String(16), nullable=False, default="mp3", server_default="mp3"
    )
    loudness_gain_db: Mapped[float | None] = mapped_column(Float, nullable=True)
    loudness_lufs: Mapped[float | None] = mapped_column(Float, nullable=True)
    loudness_peak: Mapped[float | None] = mapped_column(Float, nullable=True)
    bpm: Mapped[float | None] = mapped_column(Float, nullable=True)
    # User whose request originally materialized this cached audio file on disk.
    # NULL for pre-existing files from before tracking existed or anonymous party guests.
    requested_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    request_source: Mapped[str | None] = mapped_column(String(32), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow)
    # Updated on every play; tracks not accessed within the retention window are evicted.
    last_accessed: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, index=True)


class TrackRequest(Base):
    """A recorded server-side track request or upstream Deezer materialization."""

    __tablename__ = "track_requests"
    __table_args__ = (
        Index("ix_track_requests_user_requested_at", "user_id", "requested_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    deezer_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    # stream | preload | playlist_export | party_preload | radar_preload | lyrics_ai
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    materialized: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    artist: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    cover_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    requested_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, index=True)


class PasswordResetToken(Base):
    """Single-use password reset link. Only the SHA-256 of the token is stored."""

    __tablename__ = "password_reset_tokens"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class OAuthState(Base):
    """Single-use OAuth 2.0 / OIDC login state with PKCE verifier and client binding."""

    __tablename__ = "oauth_states"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    state_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    flow: Mapped[str] = mapped_column(String(16), nullable=False)
    code_verifier: Mapped[str] = mapped_column(String(128), nullable=False)
    nonce: Mapped[str] = mapped_column(String(128), nullable=False)
    binding_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    next_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    origin_path: Mapped[str] = mapped_column(String(32), nullable=False, default="/login")
    invite_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Set when a signed-in user links Google from the profile: the flow then
    # links this account instead of signing anyone in.
    link_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class OAuthExchangeCode(Base):
    """Short-lived, single-use code handed back to the mobile app after Google OAuth."""

    __tablename__ = "oauth_exchange_codes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    verifier_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    # Link flow only: the Google account to link to ``user_id`` at exchange time.
    google_sub: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class ImportJob(Base):
    """A Spotify link import running (or finished) in the background.

    The client starts it, may leave, and fetches the result later. The result
    (a ``ResolveResult``) is stored as JSON once matching is done.
    """

    __tablename__ = "import_jobs"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    url: Mapped[str] = mapped_column(Text, nullable=False)
    # queued | running | done | failed
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="queued")
    type: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    name: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    image: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    source_total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    processed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    matched: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed_lookups: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    lookup_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    result_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    target_playlist_id: Mapped[int | None] = mapped_column(
        ForeignKey("playlists.id", ondelete="SET NULL"), nullable=True
    )
    create_playlist_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_playlist_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class UserPlaybackState(Base):
    """Persisted Connect playback snapshot for async cross-device continuity."""

    __tablename__ = "user_playback_states"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    queue_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    origins_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    queue_context: Mapped[str | None] = mapped_column(String(500), nullable=True)
    current_index: Mapped[int] = mapped_column(Integer, nullable=False, default=-1)
    position_sec: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    duration_sec: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    shuffle: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    repeat: Mapped[str] = mapped_column(String(8), nullable=False, default="off")
    updated_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class Passkey(Base):
    """A WebAuthn credential (passkey) a user can sign in with."""

    __tablename__ = "passkeys"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # base64url credential ID as the authenticator reports it.
    credential_id: Mapped[str] = mapped_column(String(1400), nullable=False, unique=True)
    public_key: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    sign_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    transports_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    aaguid: Mapped[str] = mapped_column(String(36), nullable=False)
    backed_up: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    device_type: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class PasskeyChallenge(Base):
    """Single-use WebAuthn ceremony state; clients hold the token, we store its SHA-256.

    ``purpose`` is ``login`` (discoverable sign-in), ``register`` (add a passkey
    to ``user_id``) or ``signup`` (create a passwordless account from the stored
    email/display name/invite with the reserved ``user_handle``).
    """

    __tablename__ = "passkey_challenges"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    purpose: Mapped[str] = mapped_column(String(16), nullable=False)
    challenge: Mapped[str] = mapped_column(String(128), nullable=False)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )
    user_handle: Mapped[str | None] = mapped_column(String(64), nullable=True)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    display_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    invite_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class DiagnosticEvent(Base):
    """A structured diagnostic event uploaded by the Android app with consent.

    Rows exist only for categories the user allowed in their privacy settings;
    revoking a category deletes its rows. Retention: see
    ``services.diagnostics.RETENTION_DAYS``.
    """

    __tablename__ = "diagnostic_events"
    __table_args__ = (
        Index("uq_diagnostic_events_user_event", "user_id", "event_id", unique=True),
        Index("ix_diagnostic_events_user_received", "user_id", "received_at"),
        Index("ix_diagnostic_events_kind_code_received", "kind", "code", "received_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    event_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    code: Mapped[str] = mapped_column(String(80), nullable=False)
    detail_json: Mapped[str] = mapped_column(Text, nullable=False)
    from_track_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    to_track_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    app_version: Mapped[str] = mapped_column(String(64), nullable=False)
    device_model: Mapped[str] = mapped_column(String(120), nullable=False)
    android_sdk: Mapped[int] = mapped_column(Integer, nullable=False)
    # Naive UTC (server clock), the basis for retention and the rate guard.
    received_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)


class DataMigration(Base):
    """Ledger of one-shot data rewrites, so each runs exactly once per database.

    Schema changes stay in ``main._run_column_migrations``; this is for
    rewriting existing values whose meaning was wrong.
    """

    __tablename__ = "data_migrations"

    name: Mapped[str] = mapped_column(String(120), primary_key=True)
    applied_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class UserFollow(Base):
    """One account following another inside LoggeRythm (directed edge).

    Following is what makes someone a friend for "An Freund:in senden": an
    item may go to accounts the sender follows or that follow the sender.
    """

    __tablename__ = "user_follows"
    __table_args__ = (
        UniqueConstraint("follower_id", "followee_id", name="uq_user_follow_pair"),
        Index("ix_user_follows_followee", "followee_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    follower_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    followee_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class InboxItem(Base):
    """A track, album or playlist one account sent to another ("Gesendet an dich").

    Title, subtitle and cover are a snapshot taken at send time so the inbox
    renders without catalog lookups; a sent track also keeps its full Track
    JSON so the recipient can play it directly.
    """

    __tablename__ = "inbox_items"
    __table_args__ = (
        Index("ix_inbox_items_recipient_created", "recipient_id", "created_at"),
        Index("ix_inbox_items_recipient_read", "recipient_id", "read_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    sender_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    recipient_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    item_type: Mapped[str] = mapped_column(String(16), nullable=False)
    item_id: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    subtitle: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    cover_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    track_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    message: Mapped[str | None] = mapped_column(String(280), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)
    read_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class HiddenRecommendation(Base):
    """A track or artist the user marked "Nicht interessiert".

    Hidden items are filtered out of recommendations (mixes, radio, playlist
    suggestions, release radar) per user, after the shared caches. Explicit
    browsing (album, playlist, search and artist pages) still shows them.
    Title, subtitle and cover are a snapshot so the management list renders
    without catalog lookups.
    """

    __tablename__ = "hidden_recommendations"
    __table_args__ = (
        UniqueConstraint("user_id", "kind", "item_id", name="uq_hidden_recommendation"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    item_id: Mapped[str] = mapped_column(String(32), nullable=False)
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    subtitle: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    cover_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class LibraryPin(Base):
    """An item the user pinned to the top of Bibliothek („Angeheftet“).

    ``kind`` is one of playlist, folder, album, artist or liked; ``item_id`` is
    the playlist/folder id, the Deezer album/artist id, or ``"liked"`` for the
    liked-tracks collection. Every path that removes the target from the
    user's library deletes the pin in the same transaction; the listing treats
    a leftover pin as a bug, deletes it and logs it at ERROR level.
    """

    __tablename__ = "library_pins"
    __table_args__ = (
        UniqueConstraint("user_id", "kind", "item_id", name="uq_library_pin"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    item_id: Mapped[str] = mapped_column(String(32), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class WrappedSnapshot(Base):
    """A built „Hörjahr“ exhibition payload, reused while the user's plays are unchanged.

    Valid while ``watermark_max_id``/``watermark_count`` still match the
    user's plays, the edition is a finished year or the snapshot was built
    today (local date), and ``expires_at`` (set when enrichment failed, so a
    retry happens soon) has not passed. At most four rows per user.
    """

    __tablename__ = "wrapped_snapshots"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "year", "tz", "schema_version", name="uq_wrapped_snapshot_key"
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    year: Mapped[int] = mapped_column(Integer, nullable=False)
    tz: Mapped[str] = mapped_column(String(64), nullable=False)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False)
    watermark_max_id: Mapped[int] = mapped_column(Integer, nullable=False)
    watermark_count: Mapped[int] = mapped_column(Integer, nullable=False)
    built_local_date: Mapped[str] = mapped_column(String(10), nullable=False)
    built_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    snapshot_id: Mapped[str] = mapped_column(String(64), nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)


class CoverSwatch(Base):
    """12×12 OKLab measurement of one cover image, shared across users.

    Only successful measurements are stored; a failed fetch is retried on
    the next build and reported in that build's diagnostics.
    """

    __tablename__ = "cover_swatches"

    url_sha256: Mapped[str] = mapped_column(String(64), primary_key=True)
    url: Mapped[str] = mapped_column(String(500), nullable=False)
    # 144 × [L, a, b] rounded to 4 decimals, row-major.
    pixels_json: Mapped[str] = mapped_column(Text, nullable=False)
    # [L, a, b] of the largest cluster of a seeded 3-means over the pixels.
    dominant_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class ArtistMeta(Base):
    """Cached Deezer artist portrait (``picture_xl``); refreshed after 30 days."""

    __tablename__ = "artist_meta"

    artist_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    # Indexed: the artwork proxy allowlists portraits by URL.
    picture_url: Mapped[str] = mapped_column(String(500), nullable=False, index=True)
    fetched_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class AlbumMeta(Base):
    """Cached Deezer album facts (track count, release date, genres); 90-day TTL."""

    __tablename__ = "album_meta"

    album_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    nb_tracks: Mapped[int] = mapped_column(Integer, nullable=False)
    release_date: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    genres_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    fetched_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)
