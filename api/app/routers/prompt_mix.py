"""„Mix beschreiben": POST /api/me/prompt-mix builds a mix from a description."""
from __future__ import annotations

import math

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import User
from ..db.session import get_db
from ..http_failure import UPSTREAM_FAILURE_STATUS
from ..schemas.prompt_mix import PromptMixPair, PromptMixRequest, PromptMixResponse
from ..schemas.track import Track
from ..services import deezer_client as dc
from ..services import prompt_mix
from ..services.discovery import DiscoveryError
from ..services.hidden_recommendations import hidden_sets
from .errors import to_http

router = APIRouter(prefix="/api/me", tags=["prompt-mix"])


def _retry_minutes(seconds: int) -> int:
    return max(1, math.ceil(seconds / 60))


@router.post(
    "/prompt-mix",
    response_model=PromptMixResponse,
    responses={
        422: {"description": "Too few playable tracks found for the description."},
        429: {"description": "Per-user limit of 20 mixes per hour reached (Retry-After)."},
        503: {"description": "GROQ_API_KEY is not configured on this server."},
    },
)
def create_prompt_mix(
    body: PromptMixRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PromptMixResponse:
    """Turn a mood or scene into a playable mix of up to 30 tracks.

    A Groq chat model suggests artist/title pairs, each resolved through the
    Deezer search and accepted only when the hit is by the requested artist.
    Results are cached per user and prompt for 6 hours; ``reroll`` asks for a
    fresh selection.
    """
    hidden = hidden_sets(db, user.id)
    try:
        result = prompt_mix.build_prompt_mix(
            user_id=user.id,
            account_created_at=user.created_at,
            prompt=body.prompt,
            reroll=body.reroll,
            hidden=hidden,
        )
    except prompt_mix.PromptMixNotConfigured as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="KI-Mix ist auf diesem Server nicht eingerichtet (GROQ_API_KEY fehlt)",
        ) from exc
    except prompt_mix.PromptMixRateLimited as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"Stundenlimit von {prompt_mix.RATE_LIMIT_REQUESTS} KI-Mixen erreicht. "
                f"Bitte in {_retry_minutes(exc.retry_after_sec)} Min. erneut versuchen."
            ),
            headers={"Retry-After": str(exc.retry_after_sec)},
        ) from exc
    except prompt_mix.PromptMixTooFew as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Zu wenige passende Titel gefunden ({exc.found} von {exc.requested})",
        ) from exc
    except prompt_mix.PromptMixError as exc:
        print(f"Prompt mix failed for user {user.id} (field={exc.field!r}): {exc}")
        raise HTTPException(
            status_code=UPSTREAM_FAILURE_STATUS,
            detail=f"KI-Mix fehlgeschlagen: {exc}",
        ) from exc
    except (DiscoveryError, dc.DeezerClientError) as exc:
        raise to_http(exc) from exc
    return PromptMixResponse(
        title=result.title,
        prompt=result.prompt,
        tracks=[Track.model_validate(track) for track in result.tracks],
        requested=result.requested,
        matched=result.matched,
        unmatched=[PromptMixPair(artist=p.artist, title=p.title) for p in result.unmatched],
    )
