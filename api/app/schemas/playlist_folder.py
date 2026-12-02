"""Playlist folder request/response schemas."""
from datetime import datetime

from pydantic import BaseModel, Field, field_validator

FOLDER_NAME_MAX_LENGTH = 120


def _clean_name(value: str) -> str:
    name = value.strip()
    if not name:
        raise ValueError("Ordnername darf nicht leer sein.")
    if len(name) > FOLDER_NAME_MAX_LENGTH:
        raise ValueError(
            f"Ordnername darf höchstens {FOLDER_NAME_MAX_LENGTH} Zeichen lang sein."
        )
    return name


class PlaylistFolderCreate(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return _clean_name(value)


class PlaylistFolderUpdate(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return _clean_name(value)


class PlaylistFolderOrder(BaseModel):
    """The complete new order of the user's folders (every folder id exactly once)."""

    folder_ids: list[int] = Field(default_factory=list)


class PlaylistFolderPlaylistOrder(BaseModel):
    """The complete new order of one folder's playlists (every playlist id exactly once)."""

    playlist_ids: list[int] = Field(default_factory=list)


class PlaylistFolderOut(BaseModel):
    """A folder with the ids of its playlists in folder order."""

    id: int
    name: str
    position: int
    playlist_ids: list[int]
    created_at: datetime
