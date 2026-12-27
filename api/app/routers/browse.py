"""Browse + search endpoints (health, search, tracks meta, charts, albums, artists)."""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AfterValidator, BaseModel
from starlette.concurrency import run_in_threadpool

from ..auth import get_current_user
from ..db.models import User
from ..identifiers import is_deezer_id
from ..schemas.track import (
    AlbumDetail,
    AlbumGenre,
    AlbumSummary,
    ArtistDetail,
    ArtistProfile,
    DeezerPlaylistDetail,
    ArtistSummary,
    Genre,
    GenreDetail,
    GenreChart,
    PlaylistSearchResult,
    Track,
)
from ..services import deezer_client as dc
from ..services import deezer, deezer_discovery, lastfm
from ..services.discovery import DiscoveryError
from ..services.lastfm_client import LastfmError
from ..services.singleflight_cache import SingleFlightTtlCache
from .errors import to_http

router = APIRouter(prefix="/api", tags=["browse"])


def _validate_catalog_id(value: str) -> str:
    if not is_deezer_id(value):
        raise ValueError("Erwartet wird eine numerische Deezer-ID mit bis zu 32 Stellen.")
    return value


CatalogId = Annotated[str, AfterValidator(_validate_catalog_id)]


class PlayQuery(BaseModel):
    id: str
    artist: str = ""
    title: str = ""


class PlaysRequest(BaseModel):
    tracks: list[PlayQuery] = []


@router.post("/track-plays")
async def track_plays(
    body: PlaysRequest,
    _user: User = Depends(get_current_user),
) -> dict[str, dict]:
    """Batched Last.fm play counts for a set of tracks → ``{id: {plays, listeners}}``."""
    items = [
        {"id": t.id, "artist": t.artist, "title": t.title} for t in body.tracks
    ][:60]
    if not items:
        return {}
    try:
        return await run_in_threadpool(lastfm.plays_for, items)
    except (LastfmError, DiscoveryError) as error:
        raise to_http(error) from error


# Anyone may call this endpoint and each check is a request to Deezer with the
# server's account. A success is reused briefly; failures are never cached, so
# an outage shows at once and ends at once. The key is the Deezer session, so a
# replaced ARL is checked anew.
_health_checks = SingleFlightTtlCache[object, bool](
    ttl_seconds=30, max_entries=1, max_inflight=1,
)


@router.get("/health/deezer")
async def health_deezer() -> dict:
    try:
        ok = await run_in_threadpool(
            lambda: _health_checks.get(deezer.session, dc.health)
        )
    except dc.RateLimited as exc:
        raise to_http(exc) from exc
    except dc.DeezerClientError as exc:
        raise HTTPException(
            status_code=to_http(exc).status_code,
            detail=f"Deezer health check failed: {exc}",
        ) from exc
    return {"ok": ok}


@router.get("/search", response_model=list[Track])
async def search(
    q: str = Query(default=""),
    type: Literal["track", "album"] = Query(default="track"),
) -> list[dict]:
    q = q.strip()
    if not q:
        return []
    try:
        if type == "album":
            return await run_in_threadpool(dc.search_albums, q)
        return await run_in_threadpool(dc.search_tracks_public, q)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/search/artist", response_model=list[ArtistSummary])
async def search_artist(q: str = Query(default="")) -> list[dict]:
    q = q.strip()
    if not q:
        return []
    try:
        return await run_in_threadpool(dc.search_artists, q)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/search/playlist", response_model=list[PlaylistSearchResult])
async def search_playlist(q: str = Query(default="")) -> list[dict]:
    q = q.strip()
    if not q:
        return []
    try:
        return await run_in_threadpool(dc.search_playlists, q)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/tracks/{deezer_id}", response_model=Track)
async def track_metadata(deezer_id: str) -> dict:
    if not is_deezer_id(deezer_id):
        raise HTTPException(status_code=400, detail="deezer_id must be numeric")
    try:
        return await run_in_threadpool(dc.track_public, deezer_id)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/charts", response_model=list[Track])
async def charts() -> list[dict]:
    try:
        return await run_in_threadpool(dc.charts)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/genres", response_model=list[Genre])
async def genres() -> list[dict]:
    try:
        return await run_in_threadpool(dc.genres)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/new-releases", response_model=list[AlbumSummary])
async def new_releases() -> list[dict]:
    try:
        return await run_in_threadpool(dc.new_releases)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/genres/{genre_id}/profile", response_model=Genre)
async def genre_profile(genre_id: CatalogId):
    try:
        return await run_in_threadpool(dc.genre_profile, genre_id)
    except dc.DeezerClientError as e:
        raise to_http(e) from e


@router.get("/genres/{genre_id}/chart", response_model=GenreChart)
async def genre_chart(genre_id: CatalogId):
    try:
        return await run_in_threadpool(dc.genre_chart, genre_id)
    except dc.DeezerClientError as e:
        raise to_http(e) from e


@router.get("/albums/{album_id}/genres", response_model=list[AlbumGenre])
async def album_genres(album_id: CatalogId):
    try:
        return await run_in_threadpool(dc.album_genres, album_id)
    except dc.DeezerClientError as e:
        raise to_http(e) from e


@router.get("/genres/{genre_id}", response_model=GenreDetail)
async def genre(genre_id: CatalogId, summary: bool = False) -> dict:
    try:
        return await run_in_threadpool(dc.genre_detail, genre_id, enrich=not summary)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/albums/{album_id}", response_model=AlbumDetail)
async def album(album_id: CatalogId, summary: bool = False) -> dict:
    try:
        return await run_in_threadpool(dc.album_detail, album_id, enrich=not summary)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/artists/{artist_id}", response_model=ArtistDetail)
async def artist(artist_id: CatalogId) -> dict:
    try:
        return await run_in_threadpool(dc.artist_detail, artist_id)
    except dc.DeezerClientError as e:
        raise to_http(e)


@router.get("/artists/{artist_id}/profile", response_model=ArtistProfile)
async def artist_profile(artist_id: CatalogId) -> dict:
    try:
        return await run_in_threadpool(dc.artist_profile, artist_id)
    except dc.DeezerClientError as e:
        raise to_http(e) from e


@router.get("/artists/{artist_id}/top", response_model=list[Track])
async def artist_top(artist_id: CatalogId) -> list[dict]:
    try:
        return await run_in_threadpool(dc.artist_top, artist_id)
    except dc.DeezerClientError as e:
        raise to_http(e) from e


@router.get("/artists/{artist_id}/albums", response_model=list[AlbumSummary])
async def artist_discography(artist_id: CatalogId) -> list[dict]:
    try:
        return await run_in_threadpool(dc.artist_discography, artist_id)
    except dc.DeezerClientError as e:
        raise to_http(e) from e


@router.get("/artists/{artist_id}/related", response_model=list[ArtistSummary])
async def related_artists(artist_id: CatalogId) -> list[dict]:
    try:
        return await run_in_threadpool(dc.related_artists, artist_id)
    except dc.DeezerClientError as e:
        raise to_http(e) from e


class ArtistAbout(BaseModel):
    bio: str = ""
    listeners: int = 0
    playcount: int = 0
    tags: list[str] = []


@router.get("/artist-about", response_model=ArtistAbout)
async def artist_about(name: str = Query(default="")) -> dict:
    """Last.fm artist biography + stats for the "About" section (lazy-loaded)."""
    try:
        info = await run_in_threadpool(deezer_discovery.artist_about, name)
    except (dc.DeezerClientError, DiscoveryError) as error:
        raise to_http(error) from error
    return info if info is not None else {}


@router.get("/deezer-playlist/{playlist_id}", response_model=DeezerPlaylistDetail)
async def deezer_playlist(playlist_id: CatalogId, summary: bool = False) -> dict:
    try:
        return await run_in_threadpool(dc.playlist_detail, playlist_id, enrich=not summary)
    except dc.DeezerClientError as e:
        raise to_http(e)
