"""Saved albums ("Gespeicherte Alben") request/response schemas."""
from datetime import datetime

from pydantic import BaseModel, Field

ALBUM_TITLE_MAX_LENGTH = 500
ALBUM_ARTIST_MAX_LENGTH = 500
ALBUM_ARTIST_ID_MAX_LENGTH = 32
ALBUM_COVER_MAX_LENGTH = 500
ALBUM_RELEASE_DATE_MAX_LENGTH = 16
ALBUM_TRACK_COUNT_MAX = 10_000


class SavedAlbumIn(BaseModel):
    """Album metadata snapshot stored with the library entry."""

    title: str = Field(min_length=1, max_length=ALBUM_TITLE_MAX_LENGTH)
    artist: str = Field(default="", max_length=ALBUM_ARTIST_MAX_LENGTH)
    artist_id: str = Field(default="", max_length=ALBUM_ARTIST_ID_MAX_LENGTH)
    cover: str = Field(default="", max_length=ALBUM_COVER_MAX_LENGTH)
    release_date: str = Field(default="", max_length=ALBUM_RELEASE_DATE_MAX_LENGTH)
    track_count: int = Field(default=0, ge=0, le=ALBUM_TRACK_COUNT_MAX)


class SavedAlbumOut(BaseModel):
    id: str
    title: str
    artist: str
    artist_id: str
    cover: str
    release_date: str
    track_count: int
    saved_at: datetime
