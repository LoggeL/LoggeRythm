"""„Mix beschreiben": a playable mix generated from a free-text description."""
from pydantic import BaseModel, Field, field_validator

from .track import Track

PROMPT_MIX_PROMPT_MIN_LENGTH = 3
PROMPT_MIX_PROMPT_MAX_LENGTH = 200


class PromptMixRequest(BaseModel):
    prompt: str = Field(
        description=(
            "Mood or scene to build the mix from, e.g. „Regenabend mit Indie-Folk“. "
            f"{PROMPT_MIX_PROMPT_MIN_LENGTH}–{PROMPT_MIX_PROMPT_MAX_LENGTH} characters "
            "after trimming."
        ),
    )
    reroll: bool = Field(
        default=False,
        description="Bypass the cached mix for this prompt and ask for a different selection.",
    )

    @field_validator("prompt")
    @classmethod
    def trimmed_prompt_length(cls, value: str) -> str:
        trimmed = value.strip()
        if len(trimmed) < PROMPT_MIX_PROMPT_MIN_LENGTH:
            raise ValueError(
                f"prompt must have at least {PROMPT_MIX_PROMPT_MIN_LENGTH} characters "
                "after trimming"
            )
        if len(trimmed) > PROMPT_MIX_PROMPT_MAX_LENGTH:
            raise ValueError(
                f"prompt must have at most {PROMPT_MIX_PROMPT_MAX_LENGTH} characters "
                "after trimming"
            )
        return trimmed


class PromptMixPair(BaseModel):
    """An artist/title pair the model suggested."""

    artist: str
    title: str


class PromptMixResponse(BaseModel):
    title: str = Field(description="Short German title the model gave the mix.")
    prompt: str = Field(description="The trimmed prompt the mix was built from.")
    tracks: list[Track] = Field(
        description=(
            "Playable tracks in the model's order: de-duplicated, without the "
            "listener's hidden tracks/artists, at most 30."
        )
    )
    requested: int = Field(description="Number of artist/title pairs the model suggested.")
    matched: int = Field(
        description=(
            "Number of suggested pairs found on Deezer by the requested artist "
            "within the limit of 3 tracks per artist (before de-duplication, "
            "hidden filtering and the 30-track cap); matched + len(unmatched) "
            "== requested."
        )
    )
    unmatched: list[PromptMixPair] = Field(
        description=(
            "Suggested pairs not in the mix: no Deezer recording by the requested "
            "artist, or beyond the limit of 3 tracks per artist."
        )
    )
