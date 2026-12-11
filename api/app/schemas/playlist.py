"""Playlist request/response schemas."""
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, field_validator

from .track import Track


class PlaylistCreate(BaseModel):
    name: str
    description: str | None = None
    is_collaborative: bool = False


class PlaylistUpdate(BaseModel):
    name: str | None = None
    description: str | None = None


class PlaylistCollaborativeUpdate(BaseModel):
    is_collaborative: bool


class PlaylistInvitationCreate(BaseModel):
    """Owner invites an existing, approved account picked from the account search."""

    user_id: int = Field(gt=0)


class PlaylistCollaboratorUser(BaseModel):
    """Public-safe user identity used for playlist owners and track attribution."""

    id: int
    display_name: str | None = None
    avatar_url: str | None = None


class PlaylistCollaboratorOut(BaseModel):
    """A non-owner collaborator on a playlist."""

    user_id: int
    display_name: str | None = None
    avatar_url: str | None = None
    role: Literal["owner", "editor"] = "editor"
    joined_at: datetime | None = None


class PlaylistInviteCandidate(BaseModel):
    """An approved account the owner can find by display name and invite."""

    user: PlaylistCollaboratorUser
    status: Literal["available", "invited", "collaborator"]


class PlaylistOutgoingInvitation(BaseModel):
    """Owner view of a pending invitation that the invitee has not answered yet."""

    invitee: PlaylistCollaboratorUser
    invited_by: PlaylistCollaboratorUser | None = None
    created_at: datetime


class PlaylistInvitationPlaylist(BaseModel):
    """What an invitee sees of a playlist before accepting."""

    playlist_id: int
    name: str
    description: str | None = None
    cover_url: str | None = None
    track_count: int = 0
    collaborator_count: int = 0
    owner: PlaylistCollaboratorUser
    # See PlaylistSummary.is_blend / blend_members: the invitee sees the same
    # avatar cover the members do.
    is_blend: bool
    blend_members: list[PlaylistCollaboratorUser]


class PlaylistIncomingInvitation(BaseModel):
    """A pending invitation addressed to the current account."""

    id: int
    playlist: PlaylistInvitationPlaylist
    invited_by: PlaylistCollaboratorUser | None = None
    created_at: datetime


class PlaylistJoinResult(BaseModel):
    """Result of accepting a playlist invitation."""

    playlist_id: int
    playlist_name: str
    joined: bool
    already_member: bool = False
    role: Literal["owner", "editor"]


class PlaylistReorder(BaseModel):
    deezer_ids: list[str]


PlaylistEntryId = Annotated[int, Field(gt=0)]


class PlaylistEntryReorder(BaseModel):
    """Complete ordered playlist-entry identity snapshot.

    This deliberately does not overload ``PlaylistReorder``: v1 clients keep
    their Deezer-ID request while v2 clients can address duplicate occurrences.
    """

    entry_ids: list[PlaylistEntryId]


class PlaylistEntriesRemove(BaseModel):
    """Stable playlist occurrences to remove in one atomic request.

    Every ID must belong to the playlist; duplicate occurrences of the same
    track are addressed independently by their own entry ID.
    """

    entry_ids: list[PlaylistEntryId] = Field(min_length=1, max_length=500)

    @field_validator("entry_ids")
    @classmethod
    def _unique_entry_ids(cls, value: list[int]) -> list[int]:
        if len(set(value)) != len(value):
            raise ValueError("entry_ids must not repeat an entry")
        return value


class PlaylistTrackEntry(Track):
    """A catalog track at one stable occurrence inside a playlist."""

    playlist_entry_id: PlaylistEntryId
    added_by: PlaylistCollaboratorUser | None = None
    added_at: datetime | None = None


class PlaylistSummary(BaseModel):
    id: int
    name: str
    description: str | None = None
    cover_url: str | None = None
    track_count: int
    is_public: bool = False
    owner_name: str | None = None
    owner_id: int | None = None
    owner_avatar_url: str | None = None
    is_collaborative: bool = False
    is_owner: bool = False
    is_collaborator: bool = False
    can_edit_tracks: bool = False
    collaborator_count: int = 0
    # Additive v2 fields keep schema defaults so the OpenAPI ``required`` lists
    # stay v1-compatible (see test_openapi_contract); every builder still sets
    # them explicitly and the server always serializes them.
    is_blend: bool = False
    # Blend: [owner, recorded blend partner]; [owner] once the partner left.
    # Always [] for non-blend playlists.
    blend_members: list[PlaylistCollaboratorUser] = Field(default_factory=list)


class PlaylistDetail(BaseModel):
    id: int
    name: str
    description: str | None = None
    cover_url: str | None = None
    is_public: bool = False
    is_owner: bool = False
    owner_name: str | None = None
    owner_id: int | None = None
    owner_avatar_url: str | None = None
    is_collaborative: bool = False
    is_collaborator: bool = False
    can_edit_tracks: bool = False
    collaborators: list[PlaylistCollaboratorOut] = Field(default_factory=list)
    collaborator_count: int = 0
    revision: int = 0
    # See PlaylistSummary.is_blend / blend_members.
    is_blend: bool = False
    blend_members: list[PlaylistCollaboratorUser] = Field(default_factory=list)
    tracks: list[PlaylistTrackEntry]


class OfflineLyricsEntry(BaseModel):
    lines: list[dict[str, Any]] = Field(default_factory=list)
    synced: bool = False
    source: str = ""
    ai_generated: bool = False
    instrumental: bool = False


class PlaylistSyncTrackItem(BaseModel):
    playlist_entry_id: PlaylistEntryId
    deezer_id: str
    title: str = ""
    artist: str = ""
    duration_sec: int = 0
    is_stored: bool = False
    size_bytes: int | None = None
    audio_format: str | None = None
    loudness_gain_db: float | None = None
    loudness_lufs: float | None = None
    loudness_peak: float | None = None
    has_lyrics: bool = False


class PlaylistSyncManifest(BaseModel):
    playlist_id: int
    revision: int
    track_count: int
    stored_count: int
    total_known_bytes: int
    tracks: list[PlaylistSyncTrackItem] = Field(default_factory=list)
    lyrics: dict[str, OfflineLyricsEntry] | None = None


class PlaylistDuplicateGroup(BaseModel):
    keep_entry_id: PlaylistEntryId
    duplicate_entry_ids: list[PlaylistEntryId]
    title: str = ""
    artist: str = ""
    isrc: str = ""


class PlaylistDuplicatesOut(BaseModel):
    playlist_id: int
    revision: int
    total_duplicates: int
    groups: list[PlaylistDuplicateGroup] = Field(default_factory=list)


class PlaylistDeduplicatePreview(BaseModel):
    """The exact preview that the user approved, including release choices."""

    expected_revision: int = Field(ge=0)
    expected_removed_entry_ids: list[PlaylistEntryId] = Field(min_length=1)


class PlaylistAddDuplicate(BaseModel):
    """A candidate track that is already in the playlist (same ID or same recording)."""

    track_id: str = Field(description="Deezer ID of the candidate track that was checked.")
    entry_id: PlaylistEntryId = Field(description="Existing playlist entry it duplicates.")
    title: str = Field(default="", description="Title of the existing playlist entry.")
    artist: str = Field(default="", description="Artist of the existing playlist entry.")
    match: Literal["id", "recording"] = Field(
        description="`id`: the same Deezer track; `recording`: same recording (ISRC or "
        "artist+title+duration) on another release.",
    )


class PlaylistAddDuplicateCheck(BaseModel):
    """Dry run of an add: which candidates are already in the playlist. Nothing is added."""

    playlist_id: int
    checked: int = Field(description="Number of candidate tracks checked.")
    duplicate_count: int = Field(description="Candidates that are already in the playlist.")
    duplicates: list[PlaylistAddDuplicate] = Field(default_factory=list)


class PlaylistDeduplicateResult(BaseModel):
    playlist_id: int
    groups_merged: int
    removed_count: int
    removed_entry_ids: list[PlaylistEntryId] = Field(default_factory=list)
    revision: int


class PlaylistBlendOut(BaseModel):
    playlist: PlaylistDetail
    match_percent: int = Field(ge=0, le=100)
    shared_artists: list[str] = Field(default_factory=list)
    shared_tracks_count: int = 0
    other_user: PlaylistCollaboratorUser
