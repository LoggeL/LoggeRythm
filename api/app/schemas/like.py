"""Liked-tracks request schemas."""
from typing import Annotated

from pydantic import BaseModel, Field, field_validator

LikedDeezerId = Annotated[str, Field(min_length=1, max_length=64)]


class LikesRemove(BaseModel):
    """Liked tracks to unlike in one atomic request (selection mode "Entfernen")."""

    deezer_ids: list[LikedDeezerId] = Field(min_length=1, max_length=500)

    @field_validator("deezer_ids")
    @classmethod
    def _unique_ids(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("deezer_ids must not repeat a track")
        return value
