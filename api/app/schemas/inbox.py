"""Friends (user follows) and the "Gesendet an dich" inbox."""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from .track import Track

# Items that can be sent now. Playlists can no longer be sent, but playlist
# items received before that stay in the inbox, so the inbox output keeps them.
SendableItemType = Literal["track", "album"]
InboxItemType = Literal["track", "album", "playlist"]

PLAYLIST_SEND_REMOVED = (
    "Playlists können nicht mehr an Freund:innen gesendet werden; "
    "sende einzelne Titel oder Alben."
)

MESSAGE_MAX_LENGTH = 280
MAX_RECIPIENTS = 20


class SocialUser(BaseModel):
    """Public-safe identity of another account."""

    id: int
    display_name: str | None = None
    avatar_url: str | None = None


class Friend(SocialUser):
    """An account the viewer follows, or that follows the viewer."""

    following: bool = Field(description="The viewer follows this account.")
    follows_you: bool = Field(description="This account follows the viewer.")


USER_SEARCH_MIN_LENGTH = 2
USER_SEARCH_LIMIT = 20


class UserSearchResult(Friend):
    """An approved account whose display name matches a people search.

    Same shape as ``Friend``; both follow flags may be false here.
    """


class SendItemRequest(BaseModel):
    """Send one track or album to one or more friends."""

    recipient_ids: list[int] = Field(min_length=1, max_length=MAX_RECIPIENTS)
    item_type: SendableItemType
    item_id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=300)
    subtitle: str = Field(default="", max_length=300)
    cover_url: str | None = Field(default=None, max_length=1000)
    track: Track | None = Field(
        default=None,
        description="The full track; required when item_type is 'track', else absent.",
    )
    message: str | None = Field(default=None, max_length=MESSAGE_MAX_LENGTH)

    @field_validator("item_type", mode="before")
    @classmethod
    def _reject_playlist(cls, value: object) -> object:
        # Older clients still offer "An Freund:innen senden" for playlists; name
        # the removal instead of a bare "Input should be 'track' or 'album'".
        if value == "playlist":
            raise ValueError(PLAYLIST_SEND_REMOVED)
        return value

    @field_validator("item_id", "title")
    @classmethod
    def _strip_required(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("must not be blank")
        return stripped

    @field_validator("message")
    @classmethod
    def _strip_message(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None

    @field_validator("recipient_ids")
    @classmethod
    def _unique_recipients(cls, value: list[int]) -> list[int]:
        if len(set(value)) != len(value):
            raise ValueError("recipient_ids must not contain duplicates")
        if any(rid <= 0 for rid in value):
            raise ValueError("recipient_ids must be positive account ids")
        return value

    @model_validator(mode="after")
    def _track_matches_type(self) -> "SendItemRequest":
        if self.item_type == "track":
            if self.track is None:
                raise ValueError("track is required when item_type is 'track'")
            if str(self.track.id) != self.item_id:
                raise ValueError("track.id must equal item_id")
        elif self.track is not None:
            raise ValueError("track is only allowed when item_type is 'track'")
        if self.item_type == "album" and not self.item_id.isdigit():
            raise ValueError("album item_id must be numeric")
        return self


class SendItemResult(BaseModel):
    sent: int


class InboxEntry(BaseModel):
    id: int
    sender: SocialUser
    item_type: InboxItemType = Field(
        description=(
            "'playlist' only appears on items received before playlists could no "
            "longer be sent."
        ),
    )
    item_id: str
    title: str
    subtitle: str
    cover_url: str | None = None
    track: Track | None = None
    message: str | None = None
    created_at: datetime
    read: bool


class InboxResponse(BaseModel):
    items: list[InboxEntry]
    unread_count: int


class InboxUnreadCount(BaseModel):
    unread_count: int


class InboxMarkReadRequest(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)


class InboxMarkAllReadRequest(BaseModel):
    up_to_id: int = Field(
        gt=0,
        description=(
            "Newest inbox item id the client has seen (its listed items). Every unread "
            "item up to and including it is marked read, also older ones beyond the "
            "listed page; items that arrived later stay unread."
        ),
    )
