"""„Nicht interessiert": tracks and artists hidden from recommendations."""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

HiddenKind = Literal["track", "artist"]

HIDDEN_ITEM_ID_MAX_LENGTH = 32
HIDDEN_ITEM_ID_PATTERN = r"^[A-Za-z0-9_-]+$"


class HiddenItemIn(BaseModel):
    """Display snapshot stored with a hidden track or artist."""

    title: str = Field(
        min_length=1,
        max_length=500,
        description="Track title (kind=track) or artist name (kind=artist).",
    )
    subtitle: str = Field(
        default="",
        max_length=500,
        description="Artist name for a hidden track; empty for an artist.",
    )
    cover: str | None = Field(default=None, max_length=1000)


class HiddenItemOut(BaseModel):
    """One track or artist the user does not want recommended."""

    kind: HiddenKind
    id: str
    title: str
    subtitle: str
    cover: str | None
    hidden_at: datetime
