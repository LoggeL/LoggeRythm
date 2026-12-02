"""„Angeheftet“: items pinned to the top of the user's library."""
from typing import Literal

from pydantic import BaseModel, Field

LibraryPinKind = Literal["playlist", "folder", "album", "artist", "liked"]

LIBRARY_PIN_KINDS: tuple[LibraryPinKind, ...] = (
    "playlist",
    "folder",
    "album",
    "artist",
    "liked",
)
MAX_LIBRARY_PINS = 8
LIBRARY_PIN_ITEM_ID_MAX_LENGTH = 32
LIBRARY_PIN_ITEM_ID_PATTERN = r"^[A-Za-z0-9_-]+$"
LIKED_PIN_ITEM_ID = "liked"


class LibraryPinRef(BaseModel):
    """One pinned item, identified by kind and id."""

    kind: LibraryPinKind
    item_id: str = Field(
        min_length=1,
        max_length=LIBRARY_PIN_ITEM_ID_MAX_LENGTH,
        pattern=LIBRARY_PIN_ITEM_ID_PATTERN,
    )


class LibraryPinOrder(BaseModel):
    """The complete new order of the user's pins (every pin exactly once)."""

    pins: list[LibraryPinRef]


class LibraryPinOut(BaseModel):
    """A pin with the display snapshot of its target, resolved at read time."""

    kind: LibraryPinKind
    item_id: str
    position: int
    title: str
    subtitle: str = Field(
        description=(
            "Playlist owner name, album artist; empty for folders, artists and "
            "the liked collection."
        ),
    )
    cover: str | None = None
    item_count: int | None = Field(
        default=None,
        description=(
            "Tracks of a playlist or album, playlists of a folder, liked tracks "
            "of the liked collection; null for artists."
        ),
    )
