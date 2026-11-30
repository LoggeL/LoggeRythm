"""Download filename template request/response schemas."""
from pydantic import BaseModel, Field, field_validator

from ..services.download_templates import MAX_PATTERN_LENGTH, validate_pattern


def _clean_name(value: str) -> str:
    stripped = value.strip()
    if not stripped:
        raise ValueError("Der Name der Vorlage ist leer.")
    return stripped


class DownloadTemplateOut(BaseModel):
    id: int
    name: str
    track_pattern: str
    playlist_pattern: str
    is_default: bool


class DownloadTemplateCreate(BaseModel):
    name: str = Field(max_length=60)
    track_pattern: str = Field(max_length=MAX_PATTERN_LENGTH + 20)
    playlist_pattern: str = Field(max_length=MAX_PATTERN_LENGTH + 20)
    is_default: bool = False

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return _clean_name(value)

    @field_validator("track_pattern")
    @classmethod
    def _track(cls, value: str) -> str:
        return validate_pattern(value, kind="track")

    @field_validator("playlist_pattern")
    @classmethod
    def _playlist(cls, value: str) -> str:
        return validate_pattern(value, kind="playlist")


class DownloadTemplateUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=60)
    track_pattern: str | None = Field(default=None, max_length=MAX_PATTERN_LENGTH + 20)
    playlist_pattern: str | None = Field(default=None, max_length=MAX_PATTERN_LENGTH + 20)
    is_default: bool | None = None

    @field_validator("name")
    @classmethod
    def _name(cls, value: str | None) -> str | None:
        return None if value is None else _clean_name(value)

    @field_validator("track_pattern")
    @classmethod
    def _track(cls, value: str | None) -> str | None:
        return None if value is None else validate_pattern(value, kind="track")

    @field_validator("playlist_pattern")
    @classmethod
    def _playlist(cls, value: str | None) -> str | None:
        return None if value is None else validate_pattern(value, kind="playlist")


class DownloadPlaceholder(BaseModel):
    name: str
    description: str
    playlist_only: bool


class DownloadTemplateList(BaseModel):
    """The user's templates plus the built-in patterns used when none is default."""

    templates: list[DownloadTemplateOut]
    builtin_track_pattern: str
    builtin_playlist_pattern: str
    placeholders: list[DownloadPlaceholder]
