"""Adapter around the legacy MelodAI ``deezer.py`` module.

Provides:
- a small error taxonomy (AuthExpired, TrackUnavailable, RateLimited, DecryptFailed)
- normalization of legacy search/website dicts into the API's Track shape
- public-Deezer-API browse helpers (charts, album, artist) needing no auth

All functions here are synchronous/blocking (network + crypto). Async routes
must call them via starlette.concurrency.run_in_threadpool.
"""
from __future__ import annotations

import logging
import re
import threading
from contextlib import ExitStack
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import date, datetime, timedelta
from http import cookiejar
from time import monotonic
from typing import TYPE_CHECKING, TypeGuard
from urllib.parse import quote_plus

import requests
from requests.adapters import HTTPAdapter
from urllib3.exceptions import ReadTimeoutError

from ..config import DEEZER_ARL, DEEZER_PUBLIC_API, DEEZER_QUALITY
from ..identifiers import is_deezer_id
from . import catalog_requests, deezer, deezer_settings
from .deezer_rate_limit import (
    DeezerClientError,
    DeezerRateLimiter,
    RateLimited,
    RateLimitBudgetExceeded,
    parse_retry_after,
)
from .loudness import gain_db_for_lufs
from .singleflight_cache import SingleFlightTtlCache
from .track_identity import dedupe_tracks, fold_text, normalize_isrc

if TYPE_CHECKING:
    from ..schemas.track import Track


# --- error taxonomy -------------------------------------------------------
class AuthExpired(DeezerClientError):
    """The ARL/session is no longer valid (Deezer 403)."""


class TrackUnavailable(DeezerClientError):
    """The requested track/resource was not found (Deezer 404)."""


class SearchTimeout(DeezerClientError):
    """The public catalog missed the interactive search deadline."""


class SearchConnectionError(DeezerClientError):
    """The connection to the public search endpoint failed."""


class DecryptFailed(DeezerClientError):
    """Download succeeded but decryption/storage failed."""


def _rewrap_deezer_error(exc: DeezerClientError, context: str) -> DeezerClientError:
    """Add context to a DeezerClientError while preserving rate-limit metadata."""
    message = f"{context}: {exc}"
    if isinstance(exc, RateLimited):
        return RateLimited(message, retry_after_sec=exc.retry_after_sec)
    return type(exc)(message)


# --- session lifecycle ----------------------------------------------------
_HEALTH_TIMEOUT = (3, 5)
_HEALTH_RETRY_TIMEOUT = (2, 3)
_rotation_lock = threading.Lock()


logger = logging.getLogger(__name__)


def init_session() -> None:
    """Configure the HTTP session locally. Provider health is checked separately."""
    # Fail loud: with an empty ARL every authenticated call would break later.
    if not DEEZER_ARL.strip():
        raise RuntimeError(
            "DEEZER_ARL is empty — check api/.env (a UTF-8 BOM on the first line "
            "or a missing DEEZER_ARL key will blank it)."
        )
    try:
        value = deezer_settings.load_arl(DEEZER_ARL)
    except deezer_settings.SettingsError as exc:
        # Fail closed for remote playback, but keep the repair form and local
        # library reachable after a key rotation or a damaged settings file.
        deezer.install_session(None, DEEZER_QUALITY)
        logger.error("Deezer disabled: %s Re-enter the ARL in admin settings.", exc)
        return
    deezer.init_deezer_session(value, quality=DEEZER_QUALITY)


def replace_arl(value: str) -> None:
    """Check, persist and publish a new credential in that order."""
    if not deezer_settings.valid_arl(value):
        raise ValueError("Invalid ARL format")
    with _rotation_lock, ExitStack() as cleanup:
        candidate = deezer.create_session(value)
        cleanup.callback(candidate.close)
        try:
            deezer.check_account(candidate, timeout=_HEALTH_TIMEOUT, retry_timeout=_HEALTH_RETRY_TIMEOUT)
        except deezer.Deezer403Exception:
            raise AuthExpired("Deezer rejected this session or its playback rights") from None
        except deezer.DeezerApiException:
            raise DeezerClientError("Deezer account check failed") from None
        deezer_settings.save_arl(value)
        deezer.install_session(candidate, DEEZER_QUALITY)
        cleanup.pop_all()  # The active client now owns the connection pool.


def health() -> bool:
    """Validate account playback rights within the web proxy's deadline.

    A particular song's page availability does not determine account health.
    Keep provider failures visible instead of reporting an ambiguous False.
    """
    try:
        deezer.get_user_data(timeout=_HEALTH_TIMEOUT, retry_timeout=_HEALTH_RETRY_TIMEOUT)
    except deezer.Deezer403Exception as exc:
        raise AuthExpired(str(exc)) from exc
    except deezer.DeezerApiException as exc:
        raise DeezerClientError(f"Deezer account health check failed: {exc}") from exc
    return True


# --- normalization --------------------------------------------------------
def _cover_from_picture(picture_id: str | None, size: str = "500x500") -> str:
    if not picture_id:
        return ""
    return f"https://e-cdns-images.dzcdn.net/images/cover/{picture_id}/{size}.jpg"


def _optional_float(*values: object) -> float | None:
    for value in values:
        if value in (None, ""):
            continue
        try:
            parsed = float(value)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if parsed == parsed and parsed not in (float("inf"), float("-inf")):
            return parsed
    return None


def _loudness_fields(item: dict) -> dict:
    """Extract loudness fields when an upstream payload has them.

    Deezer's ``GAIN`` / ``gain`` is the track's integrated loudness (LUFS), not
    a ReplayGain adjustment — see :mod:`app.services.loudness`. It fills
    ``loudness_lufs`` and the gain is derived from it, exactly like a locally
    measured track. Real ReplayGain fields still win for the gain.
    """
    lufs = _optional_float(
        item.get("loudness_lufs"),
        item.get("integrated_loudness_lufs"),
        item.get("GAIN"),
        item.get("gain"),
    )
    gain_db = _optional_float(
        item.get("loudness_gain_db"),
        item.get("replaygain_track_gain_db"),
        item.get("REPLAYGAIN_TRACK_GAIN"),
    )
    if gain_db is None and lufs is not None:
        gain_db = gain_db_for_lufs(lufs)
    return {
        "loudness_gain_db": gain_db,
        "loudness_lufs": lufs,
        "loudness_peak": _optional_float(
            item.get("loudness_peak"),
            item.get("replaygain_track_peak"),
            item.get("REPLAYGAIN_TRACK_PEAK"),
        ),
    }


def _optional_bool(*values: object) -> bool | None:
    for value in values:
        if value is None or value == "":
            continue
        if isinstance(value, bool):
            return value
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return bool(value)
        if isinstance(value, str):
            low = value.strip().lower()
            if low in ("1", "true", "yes"):
                return True
            if low in ("0", "false", "no"):
                return False
    return None


def _extra_track_fields(item: dict) -> dict:
    """Extract optional BPM and explicit-lyrics metadata when present."""
    raw_bpm = _optional_float(item.get("bpm"), item.get("BPM"))
    bpm = round(raw_bpm, 2) if raw_bpm is not None and raw_bpm > 0 else None
    explicit = _optional_bool(
        item.get("explicit"),
        item.get("explicit_lyrics"),
        item.get("EXPLICIT_LYRICS"),
    )
    return {
        "bpm": bpm,
        "explicit": explicit,
    }


def _artist_refs(t: dict, primary: dict) -> list[dict]:
    """Build the full performer list from a track's ``contributors``.

    Falls back to the single primary artist when no contributor list is present.
    """
    refs: list[dict] = []
    seen: set[str] = set()
    for c in t.get("contributors") or []:
        name = (c.get("name") or "").strip()
        if not name or name in seen:
            continue
        seen.add(name)
        refs.append({"id": str(c.get("id", "") or ""), "name": name})
    if not refs and primary.get("name"):
        refs.append(
            {"id": str(primary.get("id", "") or ""), "name": primary.get("name", "")}
        )
    return refs


def normalize_public_track(t: dict) -> dict:
    """Map a public Deezer API track object to the Track shape."""
    album = t.get("album") or {}
    artist = t.get("artist") or {}
    return {
        "id": str(t.get("id", "")),
        "title": t.get("title", "") or "",
        "artist": artist.get("name", "") or "",
        "artist_id": artist.get("id", "") or "",
        "artists": _artist_refs(t, artist),
        "album": album.get("title", "") or "",
        "album_id": album.get("id", "") or "",
        "cover": album.get("cover_medium")
        or album.get("cover_big")
        or _artwork_from_id(album)
        or album.get("cover")
        or t.get("cover_medium", "")
        or "",
        "duration_sec": int(t.get("duration", 0) or 0),
        "preview_url": t.get("preview") or None,
        "rank": int(t.get("rank", 0) or 0),
        "release_date": str(t.get("release_date") or ""),
        "isrc": normalize_isrc(t.get("isrc")),
        **_loudness_fields(t),
        **_extra_track_fields(t),
    }


def _gw_text(song: dict, field: str, context: str) -> str:
    value = song.get(field)
    if not isinstance(value, str) or not value.strip():
        raise DeezerClientError(f"{context}: gw song has no valid {field}")
    return value.strip()


def _gw_artist_refs(song: dict, context: str) -> list[dict]:
    """Main artists (role 0) in credit order, then featured ones (role 5)."""
    raw = song.get("ARTISTS")
    if not isinstance(raw, list) or not raw:
        raise DeezerClientError(f"{context}: gw song has no ARTISTS list")

    def order(artist: dict) -> tuple[int, int]:
        role = 0 if str(artist.get("ROLE_ID")) == "0" else 1
        try:
            position = int(artist.get("ARTISTS_SONGS_ORDER") or 0)
        except (TypeError, ValueError):
            position = 0
        return role, position

    refs: list[dict] = []
    seen: set[str] = set()
    for index, artist in enumerate(sorted(raw, key=order)):
        if not isinstance(artist, dict):
            raise DeezerClientError(f"{context}: gw song ARTISTS[{index}] is not an object")
        name = _gw_text(artist, "ART_NAME", f"{context} ARTISTS[{index}]")
        artist_id = _gw_text(artist, "ART_ID", f"{context} ARTISTS[{index}]")
        if artist_id in seen:
            continue
        seen.add(artist_id)
        refs.append({"id": artist_id, "name": name})
    return refs


def _gw_preview(song: dict) -> str | None:
    for media in song.get("MEDIA") or []:
        if isinstance(media, dict) and media.get("TYPE") == "preview" and media.get("HREF"):
            return str(media["HREF"])
    return None


def normalize_gw_song(song: dict) -> dict:
    """Map a private gw-light song object (``SNG_ID``/``ART_NAME``/...) to Track.

    Identity fields are required; a song without them is a broken upstream
    payload, not a track to show with blanks.
    """
    context = f"Deezer gw song {song.get('SNG_ID')!r}"
    song_id = _gw_text(song, "SNG_ID", context)
    title = _gw_text(song, "SNG_TITLE", context)
    version = song.get("VERSION")
    if isinstance(version, str) and version.strip():
        # The public API's ``title`` carries the version ("… (2007 Remaster)").
        title = f"{title} {version.strip()}"
    try:
        duration = int(song.get("DURATION") or 0)
        rank = int(song.get("RANK") or 0)
    except (TypeError, ValueError) as exc:
        raise DeezerClientError(f"{context}: gw song has a non-numeric DURATION/RANK") from exc
    return {
        "id": song_id,
        "title": title,
        "artist": _gw_text(song, "ART_NAME", context),
        "artist_id": _gw_text(song, "ART_ID", context),
        "artists": _gw_artist_refs(song, context),
        "album": str(song.get("ALB_TITLE") or ""),
        "album_id": str(song.get("ALB_ID") or ""),
        "cover": _cover_from_picture(song.get("ALB_PICTURE")),
        "duration_sec": duration,
        "preview_url": _gw_preview(song),
        "rank": rank,
        "release_date": str(song.get("DIGITAL_RELEASE_DATE") or song.get("PHYSICAL_RELEASE_DATE") or ""),
        "isrc": normalize_isrc(song.get("ISRC")),
        **_loudness_fields(song),
        **_extra_track_fields(song),
    }


def track_mix(deezer_id: str) -> list[dict]:
    """Deezer's "Track mix" for a song, normalized; the seed itself is dropped."""
    try:
        songs = deezer.get_search_track_mix(deezer_id)
    except deezer.Deezer403Exception as e:
        raise AuthExpired(f"Track mix for {deezer_id}: {e}") from e
    except deezer.DeezerApiException as e:
        raise DeezerClientError(f"Track mix for {deezer_id}: {e}") from e
    tracks = [normalize_gw_song(song) for song in songs]
    return [t for t in tracks if t["id"] != str(deezer_id)]


def playlist_songs(playlist_id: str, limit: int = 100) -> list[dict]:
    """A playlist's tracks via the gw playlist page, normalized (no enrichment calls)."""
    try:
        songs = deezer.get_playlist_songs(playlist_id, nb=limit)
    except deezer.Deezer403Exception as e:
        raise AuthExpired(f"Playlist {playlist_id}: {e}") from e
    except deezer.DeezerApiException as e:
        raise DeezerClientError(f"Playlist {playlist_id}: {e}") from e
    tracks: list[dict] = []
    for song in songs:
        playable = _gw_streamable_version(song, f"Playlist {playlist_id} song {song.get('SNG_ID')!r}")
        if playable is not None:
            tracks.append(normalize_gw_song(playable))
    return tracks


def _gw_can_stream(song: dict, context: str) -> bool:
    rights = song.get("RIGHTS")
    if not isinstance(rights, dict):
        raise DeezerClientError(f"{context}: gw song has no RIGHTS object")
    return bool(rights.get("STREAM_ADS_AVAILABLE") or rights.get("STREAM_SUB_AVAILABLE"))


def _gw_streamable_version(song: dict, context: str) -> dict | None:
    """The song itself, Deezer's replacement version (``FALLBACK``), or None.

    Editorial playlists keep entries whose original release was withdrawn;
    Deezer's own apps play the FALLBACK release in their place.
    """
    if _gw_can_stream(song, context):
        return song
    fallback = song.get("FALLBACK")
    if isinstance(fallback, dict) and _gw_can_stream(fallback, f"{context} FALLBACK"):
        return fallback
    return None


def normalize_artist_summary(a: dict) -> dict:
    """Map a public Deezer API artist object to the ArtistSummary shape."""
    return {
        "id": str(a.get("id", "")),
        "name": a.get("name", "") or "",
        "picture": a.get("picture_medium")
        or a.get("picture_big")
        or a.get("picture", "")
        or "",
    }


def normalize_album_summary(a: dict) -> dict:
    """Map a public Deezer API album object to the AlbumSummary shape."""
    artist = a.get("artist")
    if artist is not None and not isinstance(artist, dict):
        raise DeezerClientError(f"Album {a.get('id')} has an invalid artist object")
    return {
        "id": str(a.get("id", "")),
        "title": a.get("title", "") or "",
        "artist": (artist or {}).get("name", "") or "",
        "cover": a.get("cover_medium") or a.get("cover_big") or a.get("cover", "") or "",
        "release_date": a.get("release_date") or "",
    }


def track_public(deezer_id: str) -> dict:
    """Fetch a single track's metadata via the **public** Deezer API (no ARL).

    Returns the normalized Track shape including ``artist_id``, ``album_id`` and
    the full ``artists`` credit list. Raises on any failure (no silent fallback).
    """
    return normalize_public_tracks([_public_get(f"/track/{deezer_id}")])[0]


# --- public Deezer API browse (no auth) -----------------------------------
_PUBLIC_HTTP_TIMEOUT = (3.05, 8.0)
_PUBLIC_POOL_LIFETIME_SEC = 300
# Requests uses separate connect / read timeouts. A listener is waiting on
# search, unlike bulk enrichment. Never repeat a stalled interactive read.
_SEARCH_HTTP_TIMEOUT = (2.0, 4.0)
_INTERACTIVE_SEARCH_RETRIES = 1
_INTERACTIVE_MAX_WAIT_SEC = 1.5
_BULK_DEFAULT_RETRIES = 3
_BULK_MAX_WAIT_SEC = 5.0
_PUBLIC_ACCESS_SCOPE = "public"


class _RejectAllCookies(cookiejar.DefaultCookiePolicy):
    """Prevent the anonymous public API session from storing or sending cookies."""

    def set_ok(self, cookie, request):  # type: ignore[override]
        return False

    def return_ok(self, cookie, request):  # type: ignore[override]
        return False


class _PublicCatalogAdapter(HTTPAdapter):
    """Keep short bursts fast without reusing stale Deezer connections."""

    def __init__(self) -> None:
        super().__init__(pool_connections=16, pool_maxsize=32)
        self._pool_lock = threading.Lock()
        self._renew_at = monotonic() + _PUBLIC_POOL_LIFETIME_SEC

    def get_connection_with_tls_context(self, request, verify, proxies=None, cert=None):
        # After long idle periods seemingly open sockets can all time out in
        # parallel. Cap the age of the entire pool: even a busy pool can have
        # old idle sockets left over from an earlier burst. Only pool lookup
        # is serialized. Network I/O runs after this method returns.
        with self._pool_lock:
            now = monotonic()
            if now >= self._renew_at:
                # HTTPAdapter clears direct and proxy pools. urllib3 lets
                # in-flight requests finish on the previous connections.
                super().close()
                self._renew_at = now + _PUBLIC_POOL_LIFETIME_SEC
            return super().get_connection_with_tls_context(request, verify, proxies, cert)


def _build_public_session() -> requests.Session:
    """Pooled keep-alive session dedicated to unauthenticated public Deezer reads."""
    sess = requests.Session()
    sess.cookies.set_policy(_RejectAllCookies())
    sess.headers.update(
        {
            "Accept": "application/json",
            "User-Agent": deezer.USER_AGENT,
        }
    )
    adapter = _PublicCatalogAdapter()
    sess.mount("https://", adapter)
    sess.mount("http://", adapter)
    return sess


_public_session = _build_public_session()
_public_rate_limiter = DeezerRateLimiter()


def reset_public_rate_limiter() -> None:
    """Reset the shared public Deezer pacer and cooldown window (tests/benchmarks)."""
    _public_rate_limiter.reset()


def _extract_retry_after(resp: object) -> float | None:
    headers = getattr(resp, "headers", None)
    if headers is None:
        return None
    getter = getattr(headers, "get", None)
    if not callable(getter):
        return None
    return parse_retry_after(getter("Retry-After"))


def _public_get(
    path: str,
    _retries: int | None = None,
    *,
    interactive: bool = False,
) -> dict:
    """GET the public Deezer API with shared pacing, cooldown, and Retry-After handling.

    Interactive search calls pass ``interactive=True`` so long rate limits fail
    fast and loudly with HTTP 429 + full ``Retry-After`` instead of stalling
    users or hammering Deezer. Bulk callers retain bounded retries while
    honoring the same shared cooldown window.

    Deezer now and then leaves a request unanswered while the next one succeeds
    at once. These calls only read, so a connection error, a timeout or a 5xx is
    asked once more; a second miss fails loud. An interactive search is not
    asked again after a read timeout.
    """
    transport_retry_left = True
    retries_left = (
        _retries
        if _retries is not None
        else (_INTERACTIVE_SEARCH_RETRIES if interactive else _BULK_DEFAULT_RETRIES)
    )
    max_wait_sec = _INTERACTIVE_MAX_WAIT_SEC if interactive else _BULK_MAX_WAIT_SEC
    next_acquire_wait = max_wait_sec

    while True:
        try:
            _public_rate_limiter.acquire(max_wait_sec=next_acquire_wait)
        except RateLimitBudgetExceeded as exc:
            raise RateLimited(
                f"Public Deezer API rate limited before {path}: {exc}",
                retry_after_sec=exc.retry_after_sec,
            ) from exc
        next_acquire_wait = max_wait_sec

        try:
            catalog_requests.attempted()
            resp = _public_session.get(
                f"{DEEZER_PUBLIC_API}{path}",
                timeout=_SEARCH_HTTP_TIMEOUT if interactive else _PUBLIC_HTTP_TIMEOUT,
            )
        except requests.exceptions.RequestException as e:
            err_resp = getattr(e, "response", None)
            if err_resp is not None and getattr(err_resp, "status_code", None) == 429:
                delay = _public_rate_limiter.record_rate_limit(
                    _extract_retry_after(err_resp)
                )
                if retries_left > 0 and delay <= max_wait_sec:
                    retries_left -= 1
                    next_acquire_wait = max(max_wait_sec, delay + 0.25)
                    continue
                raise RateLimited(
                    f"Public Deezer API rate limit reached (HTTP 429) for {path}",
                    retry_after_sec=delay,
                ) from e
            # Requests reports a stall before the headers as ReadTimeout,
            # but a stall inside the body as ConnectionError(ReadTimeoutError).
            # Both have already used the interactive read budget.
            read_timeout = isinstance(e, requests.exceptions.ReadTimeout) or (
                isinstance(e, requests.exceptions.ConnectionError)
                and isinstance(next(iter(e.args), None), ReadTimeoutError)
            )
            transient = isinstance(
                e, (requests.exceptions.ConnectionError, requests.exceptions.Timeout)
            ) and not (interactive and read_timeout)
            if transient and transport_retry_left:
                transport_retry_left = False
                logger.warning("Public Deezer API %s: %s; asking once more", path, type(e).__name__)
                continue
            message = f"Public Deezer API request failed: {e}"
            if interactive and (read_timeout or isinstance(e, requests.exceptions.Timeout)):
                raise SearchTimeout(message) from e
            if interactive and isinstance(e, requests.exceptions.ConnectionError):
                raise SearchConnectionError(message) from e
            raise DeezerClientError(message) from e

        status_code = getattr(resp, "status_code", None)
        if isinstance(status_code, int) and status_code >= 500 and transport_retry_left:
            transport_retry_left = False
            logger.warning("Public Deezer API %s: HTTP %s; asking once more", path, status_code)
            continue
        if status_code == 429:
            delay = _public_rate_limiter.record_rate_limit(_extract_retry_after(resp))
            if retries_left > 0 and delay <= max_wait_sec:
                retries_left -= 1
                next_acquire_wait = max(max_wait_sec, delay + 0.25)
                continue
            raise RateLimited(
                f"Public Deezer API rate limit reached (HTTP 429) for {path}",
                retry_after_sec=delay,
            )
        if status_code == 404:
            raise TrackUnavailable(f"Public Deezer API returned HTTP 404 for {path}")

        try:
            resp.raise_for_status()
            data = resp.json()
        except ValueError as e:
            raise DeezerClientError(
                f"Public Deezer API returned invalid JSON for {path}: {e}"
            ) from e
        except requests.exceptions.RequestException as e:
            raise DeezerClientError(f"Public Deezer API request failed: {e}") from e

        if not isinstance(data, dict):
            raise DeezerClientError(
                f"Public Deezer API returned {type(data).__name__} for {path}; expected an object"
            )
        if "error" in data:
            err = data["error"]
            if not isinstance(err, dict):
                raise DeezerClientError(
                    f"Public Deezer API returned an invalid error object for {path}: {err!r}"
                )
            code = err.get("code")
            if code == 4:  # rate limited / quota
                delay = _public_rate_limiter.record_rate_limit(
                    _extract_retry_after(resp)
                )
                if retries_left > 0 and delay <= max_wait_sec:
                    retries_left -= 1
                    next_acquire_wait = max(max_wait_sec, delay + 0.25)
                    continue
                raise RateLimited(str(err), retry_after_sec=delay)
            if code in (800, 300):
                raise TrackUnavailable(str(err))
            raise DeezerClientError(str(err))

        _public_rate_limiter.record_success()
        return data


_TRACK_ARTISTS_TTL_SEC = 24 * 3600
_TRACK_ARTISTS_CACHE_MAX = 4096
_track_artists_flights = SingleFlightTtlCache[str, list[dict]](
    ttl_seconds=_TRACK_ARTISTS_TTL_SEC,
    max_entries=_TRACK_ARTISTS_CACHE_MAX,
    max_inflight=512,
)
# Keep these aliases for focused tests and callers that clear the cache under
# its lock. In-flight entries are removed after both success and failure.
_track_artists_cache = _track_artists_flights.cache
_track_artists_lock = _track_artists_flights.lock

_track_isrc_flights = SingleFlightTtlCache[str, str](
    ttl_seconds=_TRACK_ARTISTS_TTL_SEC,
    max_entries=_TRACK_ARTISTS_CACHE_MAX,
    max_inflight=512,
)
_track_detail_meta_flights = SingleFlightTtlCache[str, dict](
    ttl_seconds=_TRACK_ARTISTS_TTL_SEC,
    max_entries=_TRACK_ARTISTS_CACHE_MAX,
    max_inflight=512,
)
_ALBUM_RECORD_TYPE_TTL_SEC = 7 * 24 * 3600
_album_record_type_flights = SingleFlightTtlCache[str, str](
    ttl_seconds=_ALBUM_RECORD_TYPE_TTL_SEC,
    max_entries=2048,
    max_inflight=64,
)


_ALBUM_COVER_TTL_SEC = 7 * 24 * 3600
_album_cover_flights = SingleFlightTtlCache[str, str](
    ttl_seconds=_ALBUM_COVER_TTL_SEC,
    max_entries=4096,
    max_inflight=64,
)


def _cache_track_detail_meta(
    track_id: str,
    detail: dict,
    *,
    authoritative_isrc: bool = True,
) -> None:
    """Keep track metadata from /track/{id} for later library writes."""
    isrc = normalize_isrc(detail.get("isrc"))
    if isrc or authoritative_isrc:
        _track_isrc_flights.put(track_id, isrc)
    meta = {
        **_loudness_fields(detail),
        **_extra_track_fields(detail),
        "release_date": str(detail.get("release_date") or ""),
    }
    if isinstance(detail.get("album"), dict):
        meta["cover"] = _direct_artwork(detail["album"])
    _track_detail_meta_flights.put(track_id, meta)


def enrich_track_from_cache(track: Track, *, track_id: str | None = None) -> Track:
    """Merge already-cached full credits, ISRC, and loudness onto ``track`` with 0 network calls."""
    tid = str(track_id or track.id or "").strip()
    if not tid:
        return track

    updates: dict[str, object] = {}
    if len(track.artists) <= 1:
        hit, cached_refs = _track_artists_flights.peek(tid)
        if hit and cached_refs and len(cached_refs) >= len(track.artists):
            from ..schemas.track import ArtistRef

            refs = [
                ArtistRef(id=str(ref.get("id", "") or ""), name=str(ref.get("name", "") or ""))
                for ref in cached_refs
                if isinstance(ref, dict) and ref.get("name")
            ]
            if refs:
                updates["artists"] = refs

    if not normalize_isrc(track.isrc):
        hit, cached_isrc = _track_isrc_flights.peek(tid)
        if hit and cached_isrc:
            updates["isrc"] = cached_isrc

    meta_hit, cached_meta = _track_detail_meta_flights.peek(tid)
    if meta_hit and isinstance(cached_meta, dict):
        if (not track.cover or is_placeholder_cover(track.cover)) and cached_meta.get("cover"):
            updates["cover"] = cached_meta["cover"]
        for key in ("loudness_gain_db", "loudness_lufs", "loudness_peak", "bpm", "explicit"):
            if getattr(track, key) is None and cached_meta.get(key) is not None:
                updates[key] = cached_meta[key]
        if not track.release_date and cached_meta.get("release_date"):
            updates["release_date"] = cached_meta["release_date"]

    return track.model_copy(update=updates) if updates else track


def hydrate_track_for_persistence(track: Track, *, track_id: str | None = None) -> Track:
    """Hydrate a single Deezer track on demand before persisting it to Likes/Playlists.

    - Reuses cached credits/ISRC/loudness immediately when warm (0 upstream calls).
    - When a cold single-artist search hit (``len(artists) <= 1``) is persisted
      directly without an intermediate detail fetch, loads ONLY that one track
      via singleflight ``_full_public_artist_refs(tid)`` so guest/featured
      performer credits are preserved permanently.
    - Locally stored, withdrawn catalog entries (``TrackUnavailable``) keep their track
      metadata; rate limits and other provider failures raise loudly.
    """
    enriched = enrich_track_from_cache(track, track_id=track_id)
    tid = str(track_id or enriched.id or "").strip()
    if not tid or not tid.isdigit() or len(enriched.artists) > 1:
        return enriched
    hit, _cached_refs = _track_artists_flights.peek(tid)
    if hit:
        return enriched
    try:
        refs = _full_public_artist_refs(tid)
    except TrackUnavailable:
        from . import storage

        if storage.is_ready(tid):
            return enriched
        raise
    # Merge directly in case ``_full_public_artist_refs`` was mocked without
    # populating ``_track_artists_flights``, and still pick up any cached meta.
    hydrated = enrich_track_from_cache(enriched, track_id=tid)
    if len(hydrated.artists) <= 1 and refs:
        from ..schemas.track import ArtistRef

        parsed_refs = [
            ArtistRef(id=str(ref.get("id", "") or ""), name=str(ref.get("name", "") or ""))
            for ref in refs
            if isinstance(ref, dict) and ref.get("name")
        ]
        if parsed_refs:
            hydrated = hydrated.model_copy(update={"artists": parsed_refs})
    return hydrated


def _validated_track_detail(track_id: str, *, context: str) -> dict:
    try:
        detail = _public_get(f"/track/{track_id}")
    except DeezerClientError as e:
        raise _rewrap_deezer_error(e, context) from e

    if not isinstance(detail, dict):
        raise DeezerClientError(
            f"{context}: Deezer returned {type(detail).__name__}; expected an object"
        )
    returned_id = str(detail.get("id", "") or "")
    if returned_id != track_id:
        raise DeezerClientError(
            f"{context}: Deezer returned track {returned_id or '<missing>'}"
        )
    return detail


def _full_public_artist_refs(track_id: str) -> list[dict]:
    """Load and cache the authoritative performer credits for one track.

    Deezer's collection endpoints (including ``/search``) omit
    ``contributors`` even for collaborations. Only ``/track/{id}`` reliably
    contains the complete ordered credit list, so accepting the collection
    item's primary artist here would silently lose data.
    """
    def load() -> list[dict]:
        detail = _validated_track_detail(
            track_id,
            context=f"Could not load complete artist credits for track {track_id}",
        )
        contributors = detail.get("contributors")
        if contributors is not None and (
            not isinstance(contributors, list)
            or any(not isinstance(contributor, dict) for contributor in contributors)
        ):
            raise DeezerClientError(
                f"Deezer track {track_id} has an invalid contributor list"
            )
        refs = _artist_refs(detail, {})
        if not refs:
            raise DeezerClientError(
                f"Deezer track {track_id} has no contributor list; "
                "complete artist credits cannot be determined"
            )
        _cache_track_detail_meta(track_id, detail)
        return refs

    return _track_artists_flights.get(track_id, load)


def track_isrc(track_id: str) -> str:
    """Load and cache the normalized ISRC for one track (``""`` if Deezer has none)."""
    tid = str(track_id or "").strip()
    if not tid or not tid.isdigit():
        return ""

    def load() -> str:
        detail = _validated_track_detail(
            tid,
            context=f"Could not load ISRC for track {tid}",
        )
        refs = _artist_refs(detail, {})
        if refs:
            _track_artists_flights.put(tid, refs)
        _cache_track_detail_meta(tid, detail)
        return normalize_isrc(detail.get("isrc"))

    return _track_isrc_flights.get(tid, load)


def album_record_type(album_id: str) -> str:
    """Return Deezer's album ``record_type`` (``album``/``ep``/``single``/``compile``)."""
    aid = str(album_id or "").strip()
    if not aid or not aid.isdigit():
        return ""

    def load() -> str:
        try:
            detail = _public_get(f"/album/{aid}")
        except DeezerClientError as e:
            raise _rewrap_deezer_error(
                e, f"Could not load release type for album {aid}"
            ) from e
        if not isinstance(detail, dict):
            raise DeezerClientError(
                f"Could not load release type for album {aid}: "
                f"Deezer returned {type(detail).__name__}; expected an object"
            )
        return str(detail.get("record_type") or "").strip().lower()

    return _album_record_type_flights.get(aid, load)


_CDN_COVER = re.compile(r"https://(?:[a-z0-9-]+\.)+dzcdn\.net/images/cover/([a-zA-Z0-9]+)/[a-zA-Z0-9._-]+")
_COVER_FIELDS = ("cover_big", "cover_medium", "cover_xl", "cover_small")
# The first CDN key redirects to the second. Both denote the same generic
# grey disc, even though the final response is a perfectly valid JPEG.
PLACEHOLDER_ART_IDS = frozenset({
    "d167d9a9b2f3f49ed72878a00530415b",
    "d41d8cd98f00b204e9800998ecf8427e",
})


class PlaceholderCover(DeezerClientError):
    """The album has no artwork. A recording may have another edition."""

    def __init__(self, album_id: str, track: dict | None) -> None:
        super().__init__(f"Deezer album {album_id} only has placeholder artwork")
        self.track = track


def is_placeholder_cover(address: object) -> bool:
    match = _CDN_COVER.fullmatch(address) if isinstance(address, str) else None
    return match is not None and match.group(1).lower() in PLACEHOLDER_ART_IDS


def is_cdn_cover(address: object) -> TypeGuard[str]:
    match = _CDN_COVER.fullmatch(address) if isinstance(address, str) else None
    return match is not None and match.group(1).lower() not in PLACEHOLDER_ART_IDS


def _artwork_from_id(album: dict) -> str | None:
    # Some releases include the CDN image identifier but no size URLs.
    key = album.get("md5_image")
    if (isinstance(key, str) and re.fullmatch(r"[a-fA-F0-9]{32}", key)
            and key.lower() not in PLACEHOLDER_ART_IDS):
        return _cover_from_picture(key)
    return None


def _direct_artwork(album: dict) -> str | None:
    for field in _COVER_FIELDS:
        cover = album.get(field)
        if is_cdn_cover(cover):
            return cover
    return _artwork_from_id(album)


def _placeholder_artwork(album: dict) -> bool:
    return (
        str(album.get("md5_image")).lower() in PLACEHOLDER_ART_IDS
        or any(is_placeholder_cover(album.get(field)) for field in _COVER_FIELDS)
    )


def album_cover(album_id: str, *, track_id: str | None = None) -> str:
    """The CDN address of an album's artwork.

    Not the ``/album/{id}/image`` address: that one answers with a redirect,
    which the Android app does not follow.
    """
    aid = str(album_id).strip()

    def load() -> str:
        track = None
        try:
            detail = _public_get(f"/album/{aid}")
        except TrackUnavailable as missing:
            # A withdrawn album can still have an authoritative album entry
            # inside a track. Only a definitive catalogue miss qualifies.
            if track_id is None:
                raise
            logger.info("Deezer album %s unavailable (%s); checking track %s", aid, missing, track_id)
            track = _public_get(f"/track/{track_id}")
            detail = track.get("album")
            if (str(track.get("id")) != track_id or not isinstance(detail, dict)
                    or str(detail.get("id")) != aid):
                raise TrackUnavailable(
                    f"Deezer track {track_id} does not confirm the missing album {aid}"
                ) from missing
        except DeezerClientError as e:
            raise _rewrap_deezer_error(e, f"Could not load the cover of album {aid}") from e
        if "id" in detail and str(detail["id"]) != aid:
            raise DeezerClientError(f"Deezer returned the wrong album for cover {aid}")
        cover = _direct_artwork(detail)
        if cover is not None:
            return cover
        if _placeholder_artwork(detail):
            raise PlaceholderCover(aid, track)
        raise DeezerClientError(f"Deezer album {aid} has no CDN cover address")

    return _album_cover_flights.get(aid, load)


def track_cover(track_id: str, title: str, artist: str, album: str, album_id: str) -> str:
    """Look up artwork by exact track ID for journals without a release ID."""
    if not is_deezer_id(track_id):
        raise DeezerClientError("Artwork requires a numeric track ID")
    detail = _validated_track_detail(track_id, context=f"Artwork for track {track_id}")
    release, performer = detail.get("album"), detail.get("artist")
    # Display credits and version suffixes can change. Require the exact
    # album name and at least one unchanged display field as corroboration.
    if (
        not isinstance(release, dict) or release.get("title") != album
        or not is_deezer_id(str(release.get("id")))
        or (album_id and str(release.get("id")) != album_id)
        or not isinstance(performer, dict)
        or (detail.get("title") != title and performer.get("name") != artist)
    ):
        raise TrackUnavailable(f"Track {track_id} does not confirm the stored release")
    cover = _direct_artwork(release)
    if cover is not None:
        return cover
    if _placeholder_artwork(release):
        return recording_cover(str(release["id"]), track_id, known_track=detail)
    raise DeezerClientError(f"Track {track_id} has no CDN cover address")


def recording_cover(album_id: str, track_id: str, *, known_track: dict | None = None) -> str:
    """Artwork for this recording only, never the entire compilation.

    Only called after a confirmed placeholder. Match public catalog records
    by full ISRC, main artist ID and base title. Prefer the same album name,
    otherwise keep the catalog's order among verified editions.
    """
    if not is_deezer_id(track_id):
        raise DeezerClientError("Recording artwork requires a numeric track ID")

    def load() -> str:
        source = known_track
        if source is None or str(source.get("id")) != track_id:
            source = _validated_track_detail(track_id, context=f"Artwork for track {track_id}")
        album, artist = source.get("album"), source.get("artist")
        if not isinstance(album, dict) or str(album.get("id")) != album_id:
            raise TrackUnavailable(f"Track {track_id} does not confirm album {album_id}")
        original = _direct_artwork(album)
        if original is not None:
            return original
        isrc = normalize_isrc(source.get("isrc"))
        title = source.get("title_short") or source.get("title")
        if (
            re.fullmatch(r"[A-Z]{2}[A-Z0-9]{3}[0-9]{7}", isrc) is None
            or not isinstance(artist, dict) or not is_deezer_id(str(artist.get("id")))
            or not fold_text(artist.get("name")) or not fold_text(title)
        ):
            raise TrackUnavailable(f"Track {track_id} lacks a complete ISRC, artist or title")
        query = quote_plus(f"{artist['name']} {title}")
        results = _catalog_items(_public_get(f"/search?q={query}&limit=25"), "artwork search")
        matches: list[tuple[bool, str]] = []
        for item in results:
            release, performer = item.get("album"), item.get("artist")
            if (
                normalize_isrc(item.get("isrc")) != isrc
                or not isinstance(performer, dict) or str(performer.get("id")) != str(artist["id"])
                or fold_text(item.get("title_short") or item.get("title")) != fold_text(title)
                or not isinstance(release, dict) or not is_deezer_id(str(release.get("id")))
            ):
                continue
            artwork = _direct_artwork(release)
            if artwork is not None:
                same_album = fold_text(release.get("title")) == fold_text(album.get("title"))
                matches.append((same_album, artwork))
        if not matches:
            raise TrackUnavailable(f"No verified artwork for recording {track_id} on album {album_id}")
        return max(matches, key=lambda match: match[0])[1]

    return _album_cover_flights.get(f"recording:{album_id}:{track_id}", load)


def _peek_album_record_type(album_id: str) -> str:
    """Return cached album ``record_type`` without contacting Deezer."""
    aid = str(album_id or "").strip()
    if not aid or not aid.isdigit():
        return ""
    hit, record_type = _album_record_type_flights.peek(aid)
    return record_type if hit and record_type else ""


def dedupe_public_tracks(
    tracks: list[dict],
    *,
    preserve_fields: tuple[str, ...] = (),
    fetch_record_types: bool = True,
) -> list[dict]:
    """Merge duplicate recordings across Singles/EPs/Albums (Album > EP > Single).

    When ``fetch_record_types`` is False (fast search path), uses only already
    cached album ``record_type`` values and falls back to Deezer popularity
    ``rank`` without blocking on ``/album/{id}`` requests.
    """
    return dedupe_tracks(
        tracks,
        resolve_record_type=album_record_type if fetch_record_types else _peek_album_record_type,
        preserve_fields=preserve_fields,
    )


def normalize_public_tracks(
    items: list[dict],
    *,
    require_isrc: bool = False,
    enrich_missing_details: bool = True,
) -> list[dict]:
    """Normalize track summaries while preserving performer credits and metadata.

    Inline ``contributors`` and already-cached per-track credits/metadata are
    always reused with zero extra upstream requests. When
    ``enrich_missing_details`` is True (detail/browse/discovery/import paths),
    tracks missing ``contributors`` (or ``isrc`` when ``require_isrc=True``)
    are enriched concurrently from ``/track/{id}`` and errors abort loudly.
    When ``enrich_missing_details`` is False (interactive ``/search`` path),
    no secondary ``/track/{id}`` requests are fired; tracks use their primary
    artist plus any already-cached full credits/metadata.
    """
    if not items:
        return []

    inline_refs: dict[str, list[dict]] = {}
    inline_isrcs: dict[str, str] = {}
    missing_ids: list[str] = []
    seen_missing: set[str] = set()
    missing_isrc_ids: list[str] = []
    seen_missing_isrc: set[str] = set()

    for item in items:
        if not isinstance(item, dict):
            raise DeezerClientError(
                f"Cannot normalize public track list: expected object, got {type(item).__name__}"
            )
        track_id = str(item.get("id", "") or "")
        if not track_id:
            raise DeezerClientError(
                "Cannot normalize public track list: an item has no track id"
            )
        raw_artist = item.get("artist")
        if raw_artist is not None and not isinstance(raw_artist, dict):
            raise DeezerClientError(
                f"Deezer track {track_id} has an invalid artist object"
            )
        raw_album = item.get("album")
        if raw_album is not None and not isinstance(raw_album, dict):
            raise DeezerClientError(
                f"Deezer track {track_id} has an invalid album object"
            )
        contributors = item.get("contributors")
        if contributors is not None and (
            not isinstance(contributors, list)
            or any(not isinstance(contributor, dict) for contributor in contributors)
        ):
            raise DeezerClientError(
                f"Deezer track {track_id} has an invalid contributor list"
            )

        isrc = normalize_isrc(item.get("isrc"))
        if isrc:
            inline_isrcs[track_id] = isrc
            _track_isrc_flights.put(track_id, isrc)

        refs = _artist_refs(item, {})
        if refs:
            inline_refs[track_id] = refs
            _track_artists_flights.put(track_id, refs)
            if any(
                item.get(field) not in (None, "")
                for field in (
                    "gain",
                    "GAIN",
                    "loudness_gain_db",
                    "bpm",
                    "BPM",
                    "release_date",
                )
            ):
                _cache_track_detail_meta(
                    track_id, item, authoritative_isrc=bool(isrc)
                )
            if (
                enrich_missing_details
                and require_isrc
                and not isrc
                and track_id not in seen_missing_isrc
            ):
                hit, cached_isrc = _track_isrc_flights.peek(track_id)
                if hit and cached_isrc is not None:
                    inline_isrcs[track_id] = cached_isrc
                else:
                    seen_missing_isrc.add(track_id)
                    missing_isrc_ids.append(track_id)
        else:
            hit, cached_refs = _track_artists_flights.peek(track_id)
            if hit and cached_refs:
                inline_refs[track_id] = cached_refs
                if (
                    enrich_missing_details
                    and require_isrc
                    and not isrc
                    and track_id not in seen_missing_isrc
                ):
                    isrc_hit, cached_isrc = _track_isrc_flights.peek(track_id)
                    if isrc_hit and cached_isrc is not None:
                        inline_isrcs[track_id] = cached_isrc
                    else:
                        seen_missing_isrc.add(track_id)
                        missing_isrc_ids.append(track_id)
            elif enrich_missing_details and track_id not in seen_missing:
                seen_missing.add(track_id)
                missing_ids.append(track_id)

    fetched_refs: dict[str, list[dict]] = {}
    if missing_ids:
        worker_count = min(8, len(missing_ids))
        with ThreadPoolExecutor(max_workers=worker_count) as pool:
            for track_id, refs in zip(
                missing_ids,
                pool.map(catalog_requests.worker(_full_public_artist_refs), missing_ids),
                strict=True,
            ):
                fetched_refs[track_id] = refs

    fetched_isrcs: dict[str, str] = {}
    if missing_isrc_ids:
        worker_count = min(8, len(missing_isrc_ids))
        with ThreadPoolExecutor(max_workers=worker_count) as pool:
            for track_id, isrc in zip(
                missing_isrc_ids,
                pool.map(catalog_requests.worker(track_isrc), missing_isrc_ids),
                strict=True,
            ):
                fetched_isrcs[track_id] = isrc

    normalized: list[dict] = []
    for item in items:
        track_id = str(item["id"])
        enriched = dict(item)
        resolved_refs = inline_refs.get(track_id) or fetched_refs.get(track_id)
        if resolved_refs:
            enriched["contributors"] = resolved_refs
        resolved_isrc = inline_isrcs.get(track_id) or fetched_isrcs.get(track_id, "")
        if not resolved_isrc:
            hit, cached_isrc = _track_isrc_flights.peek(track_id)
            if hit and cached_isrc:
                resolved_isrc = cached_isrc
        if resolved_isrc:
            enriched["isrc"] = resolved_isrc
        meta_hit, cached_meta = _track_detail_meta_flights.peek(track_id)
        if meta_hit and isinstance(cached_meta, dict):
            for key in (
                "loudness_gain_db",
                "loudness_lufs",
                "loudness_peak",
                "bpm",
                "explicit",
            ):
                if enriched.get(key) is None and cached_meta.get(key) is not None:
                    enriched[key] = cached_meta[key]
            if not enriched.get("release_date") and cached_meta.get("release_date"):
                enriched["release_date"] = cached_meta["release_date"]
        normalized.append(normalize_public_track(enriched))
    return normalized


_SEARCH_CACHE_TTL_SEC = 60
_SEARCH_CACHE_MAX_ENTRIES = 512
_SEARCH_CACHE_MAX_INFLIGHT = 64
# Keep alias for existing tests that inspect the track search TTL constant.
_SEARCH_TRACKS_TTL_SEC = _SEARCH_CACHE_TTL_SEC

SearchCacheKey = tuple[str, str, str, int, bool]

_search_tracks_flights = SingleFlightTtlCache[SearchCacheKey, list[dict]](
    ttl_seconds=_SEARCH_CACHE_TTL_SEC,
    max_entries=_SEARCH_CACHE_MAX_ENTRIES,
    max_inflight=_SEARCH_CACHE_MAX_INFLIGHT,
)
_search_albums_flights = SingleFlightTtlCache[SearchCacheKey, list[dict]](
    ttl_seconds=_SEARCH_CACHE_TTL_SEC,
    max_entries=_SEARCH_CACHE_MAX_ENTRIES,
    max_inflight=_SEARCH_CACHE_MAX_INFLIGHT,
)
_search_artists_flights = SingleFlightTtlCache[SearchCacheKey, list[dict]](
    ttl_seconds=_SEARCH_CACHE_TTL_SEC,
    max_entries=_SEARCH_CACHE_MAX_ENTRIES,
    max_inflight=_SEARCH_CACHE_MAX_INFLIGHT,
)
_search_playlists_flights = SingleFlightTtlCache[SearchCacheKey, list[dict]](
    ttl_seconds=_SEARCH_CACHE_TTL_SEC,
    max_entries=_SEARCH_CACHE_MAX_ENTRIES,
    max_inflight=_SEARCH_CACHE_MAX_INFLIGHT,
)


def clear_search_caches() -> None:
    """Clear all public catalog search caches (tests/benchmarks)."""
    for flights in (
        _search_tracks_flights,
        _search_albums_flights,
        _search_artists_flights,
        _search_playlists_flights,
    ):
        with flights.lock:
            flights.cache.clear()


def _search_cache_key(
    *,
    entity: str,
    query: str,
    limit: int,
    enrich: bool = False,
) -> SearchCacheKey:
    """Build a boundary-safe cache key over active public-search dimensions.

    Uses outer trim only (preserving case and internal whitespace) and encodes
    the anonymous ``public`` access scope, catalog entity, upstream limit, and
    enrichment mode so distinct boundaries never collide.
    """
    return (
        _PUBLIC_ACCESS_SCOPE,
        entity,
        query.strip(),
        limit,
        bool(enrich),
    )


def search_tracks_public(
    query: str,
    limit: int = 40,
    *,
    enrich: bool = False,
) -> list[dict]:
    """Track search over the public Deezer API with singleflight & boundary-safe caching.

    By default (``enrich=False``), issues a single ``/search`` call and reuses
    any already-cached per-track credits/metadata and album release types with
    zero blocking N+1 requests. Callers needing authoritative full credits
    (imports, recommendations) pass ``enrich=True`` explicitly.
    """
    if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 100:
        raise ValueError(f"search track limit must be between 1 and 100, got {limit}")
    trimmed = query.strip()
    if not trimmed:
        return []
    key = _search_cache_key(
        entity="track",
        query=trimmed,
        limit=limit,
        enrich=enrich,
    )

    def load() -> list[dict]:
        data = _public_get(
            f"/search?q={quote_plus(trimmed)}&limit={limit}",
            interactive=not enrich,
        )
        items = data.get("data")
        if not isinstance(items, list) or any(not isinstance(item, dict) for item in items):
            raise DeezerClientError(
                f"Public Deezer track search returned invalid data for query {trimmed!r}"
            )
        normalized = normalize_public_tracks(
            items, enrich_missing_details=enrich
        )
        return dedupe_public_tracks(
            normalized, fetch_record_types=enrich
        )

    return deepcopy(_search_tracks_flights.get(key, load))


def _search_items(query: str, entity: str, *, limit: int) -> list[dict]:
    data = _public_get(
        f"/search/{entity}?q={quote_plus(query)}&limit={limit}",
        interactive=True,
    )
    items = data.get("data")
    context = f"Public Deezer {entity} search"
    if not isinstance(items, list):
        raise DeezerClientError(f"{context}: data must be an array")
    for idx, item in enumerate(items):
        if not isinstance(item, dict):
            raise DeezerClientError(f"{context}: data[{idx}] must be an object")
    return items


def _search_id(item: dict, context: str) -> str:
    value = item.get("id")
    if isinstance(value, bool) or not (
        isinstance(value, int) and 0 < value <= 2**53 - 1
        or isinstance(value, str) and value.isascii() and value.isdigit() and bool(value.lstrip("0"))
    ):
        raise DeezerClientError(
            f"{context}: id must be a positive numeric identifier; numeric IDs must be safe for JavaScript clients"
        )
    return str(value)


def _search_text(item: dict, field: str, context: str) -> str:
    value = item.get(field)
    if not isinstance(value, str) or not value.strip():
        raise DeezerClientError(f"{context}: {field} must be nonempty text")
    return value


def _search_artwork(item: dict, prefix: str, context: str) -> str:
    fields = (f"{prefix}_medium", f"{prefix}_big", prefix)
    for field in fields:
        value = item.get(field)
        if value is not None and not isinstance(value, str):
            raise DeezerClientError(f"{context}: {field} must be text or null")
    # Artwork is optional in provider results. A supplied malformed value must
    # still fail even when a different resolution happens to be available.
    return next((item[field] for field in fields if item.get(field)), "")


def search_albums(query: str) -> list[dict]:
    """Public album search, retaining the catalog's existing Track projection."""
    trimmed = query.strip()
    if not trimmed:
        return []
    key = _search_cache_key(entity="album", query=trimmed, limit=25)

    def load() -> list[dict]:
        out = []
        for idx, item in enumerate(_search_items(trimmed, "album", limit=25)):
            context = f"Public Deezer album search: data[{idx}]"
            album_id = _search_id(item, context)
            title = _search_text(item, "title", context)
            artist = item.get("artist")
            if not isinstance(artist, dict):
                raise DeezerClientError(f"{context}: artist must be an object")
            record_type = item.get("record_type")
            if isinstance(record_type, str) and record_type.strip():
                _album_record_type_flights.put(album_id, record_type.strip().lower())
            out.append({
                "id": album_id,
                "title": title,
                "artist": _search_text(artist, "name", f"{context}.artist"),
                "album": title,
                "album_id": item["id"],
                "cover": _search_artwork(item, "cover", context),
                "duration_sec": 0,
                "preview_url": None,
            })
        return out

    return deepcopy(_search_albums_flights.get(key, load))


def search_artists(query: str) -> list[dict]:
    trimmed = query.strip()
    if not trimmed:
        return []
    key = _search_cache_key(entity="artist", query=trimmed, limit=24)

    def load() -> list[dict]:
        out = []
        for idx, item in enumerate(_search_items(trimmed, "artist", limit=24)):
            context = f"Public Deezer artist search: data[{idx}]"
            out.append({
                "id": _search_id(item, context),
                "name": _search_text(item, "name", context),
                "picture": _search_artwork(item, "picture", context),
            })
        return out

    return deepcopy(_search_artists_flights.get(key, load))


def search_playlists(query: str) -> list[dict]:
    trimmed = query.strip()
    if not trimmed:
        return []
    key = _search_cache_key(entity="playlist", query=trimmed, limit=24)

    def load() -> list[dict]:
        out = []
        for idx, item in enumerate(_search_items(trimmed, "playlist", limit=24)):
            context = f"Public Deezer playlist search: data[{idx}]"
            count = item.get("nb_tracks")
            if isinstance(count, bool) or not isinstance(count, int) or not 0 <= count <= 2**53 - 1:
                raise DeezerClientError(
                    f"{context}: nb_tracks must be a nonnegative integer safe for JavaScript clients"
                )
            out.append({
                "id": _search_id(item, context),
                "title": _search_text(item, "title", context),
                "cover": _search_artwork(item, "picture", context),
                "track_count": count,
            })
        return out

    return deepcopy(_search_playlists_flights.get(key, load))


# Global charts and the genre list are the same for every listener; cache them
# so /api/charts and /api/genres stop spending the shared public quota on every
# call. Failures raise and are never cached; callers get deep copies.
_CHARTS_TTL_SEC = 1800
_charts_flights = SingleFlightTtlCache[str, list[dict]](
    ttl_seconds=_CHARTS_TTL_SEC, max_entries=1, max_inflight=1,
)
_GENRES_TTL_SEC = 24 * 3600
_genres_flights = SingleFlightTtlCache[str, list[dict]](
    ttl_seconds=_GENRES_TTL_SEC, max_entries=1, max_inflight=1,
)


def charts() -> list[dict]:
    return deepcopy(_charts_flights.get("global", _load_charts))


def _load_charts() -> list[dict]:
    data = _public_get("/chart")
    tracks = _catalog_items(data.get("tracks"), "/chart")
    return dedupe_public_tracks(normalize_public_tracks(tracks, enrich_missing_details=False), fetch_record_types=False)


def genres() -> list[dict]:
    return deepcopy(_genres_flights.get("all", _load_genres))


def _load_genres() -> list[dict]:
    data = _public_get("/genre")
    out = []
    for g in _catalog_items(data, "/genre"):
        gid = str(g.get("id", ""))
        if gid == "0":  # "All" pseudo-genre
            continue
        out.append(
            {
                "id": gid,
                "name": g.get("name", "") or "",
                "picture": g.get("picture_medium")
                or g.get("picture_big")
                or g.get("picture", "")
                or "",
            }
        )
    return out


# Deezer's ``/editorial/{id}/releases`` feed answers ``{"data": [], "total": 0}``
# for every editorial (verified 2026-11-18), so new releases are assembled from
# the staff-picked ``/editorial/{id}/selection`` lists. Those lists carry no
# ``release_date`` and mix this week's picks with years-old ones, so every
# candidate's date is looked up and only recent releases are returned.
_NEW_RELEASES_LIMIT = 24
# Same notion of "recent" as the Release Radar cutoff in routers/home.py.
_NEW_RELEASES_MAX_AGE_DAYS = 90
# (editorial id, picks taken from the top of its selection). "0" is the
# all-genres editorial; the rest are Pop, Rap/Hip Hop, Rock, Dance, R&B,
# Alternative, Electro, Folk, Country, Heavy Metal and Latin: the genre
# editorials whose leading picks were recent when the feed was chosen. Fresh
# picks sit at the top of a list, and the small per-genre depth keeps a cold
# load near Deezer's quota of 50 requests per 5 seconds (12 lists + <= 43 dates).
_NEW_RELEASES_SOURCES: tuple[tuple[str, int], ...] = (
    ("0", 10),
    ("132", 3),
    ("116", 3),
    ("152", 3),
    ("113", 3),
    ("165", 3),
    ("85", 3),
    ("106", 3),
    ("466", 3),
    ("84", 3),
    ("464", 3),
    ("197", 3),
)
_NEW_RELEASES_TTL_SEC = 3600
_new_releases_flights = SingleFlightTtlCache[str, list[dict]](
    ttl_seconds=_NEW_RELEASES_TTL_SEC,
    max_entries=1,
    max_inflight=1,
)
# A published album's release date does not change, so hourly refreshes of the
# merged list only look up picks that are new since the previous refresh.
_ALBUM_RELEASE_DATE_TTL_SEC = 7 * 24 * 3600
_album_release_date_flights = SingleFlightTtlCache[str, date](
    ttl_seconds=_ALBUM_RELEASE_DATE_TTL_SEC,
    max_entries=512,
    max_inflight=64,
)


def _editorial_selection_path(editorial_id: str) -> str:
    return f"/editorial/{editorial_id}/selection"


def _editorial_selection(source: tuple[str, int]) -> list[tuple[str, dict]]:
    """The leading ``(album id, album)`` picks of one editorial selection."""
    editorial_id, limit = source
    path = _editorial_selection_path(editorial_id)
    items = _public_get(path).get("data")
    context = f"Public Deezer editorial selection {path}"
    if not isinstance(items, list):
        raise DeezerClientError(
            f"{context}: data must be an array, got {type(items).__name__}"
        )
    picks: list[tuple[str, dict]] = []
    for index, item in enumerate(items[:limit]):
        item_context = f"{context}: data[{index}]"
        if not isinstance(item, dict):
            raise DeezerClientError(f"{item_context} must be an object")
        album_id = _search_id(item, item_context)
        _search_text(item, "title", item_context)
        artist = item.get("artist")
        if not isinstance(artist, dict):
            raise DeezerClientError(f"{item_context}: artist must be an object")
        _search_text(artist, "name", f"{item_context}.artist")
        picks.append((album_id, item))
    return picks


def _album_release_date(album_id: str) -> date:
    """Release date of one album, cached because selections do not include it."""
    def load() -> date:
        try:
            detail = _public_get(f"/album/{album_id}")
        except TrackUnavailable as e:
            # A missing album must not surface as "new releases not found".
            raise DeezerClientError(
                f"Could not load the release date of editorial pick album {album_id}: "
                f"Deezer no longer has the album ({e})"
            ) from e
        except DeezerClientError as e:
            raise _rewrap_deezer_error(
                e, f"Could not load the release date of editorial pick album {album_id}"
            ) from e
        if detail.get("record_type"):
            _album_record_type_flights.put(
                str(album_id), str(detail["record_type"]).strip().lower()
            )
        value = detail.get("release_date")
        if isinstance(value, str):
            try:
                return datetime.strptime(value, "%Y-%m-%d").date()
            except ValueError:
                pass
        raise DeezerClientError(
            f"Deezer album {album_id} has an invalid release_date {value!r}; "
            "expected YYYY-MM-DD"
        )

    return _album_release_date_flights.get(album_id, load)


def _load_new_releases(progressed=None) -> list[dict]:
    def read_source(source):
        result = _editorial_selection(source)
        if progressed:
            progressed()
        return result

    def read_date(album_id):
        result = _album_release_date(album_id)
        if progressed:
            progressed()
        return result

    with ThreadPoolExecutor(max_workers=4) as pool:
        selections = list(pool.map(read_source, _NEW_RELEASES_SOURCES))
    picks: dict[str, dict] = {}
    for selection in selections:
        for album_id, item in selection:
            picks.setdefault(album_id, item)
    sources = ", ".join(
        _editorial_selection_path(editorial_id)
        for editorial_id, _limit in _NEW_RELEASES_SOURCES
    )
    if not picks:
        raise DeezerClientError(
            "Deezer returned no editorial picks from any new-release source "
            f"({sources}); the feed may have been retired"
        )

    if progressed:
        progressed(completed=0, additional=len(picks))
    with ThreadPoolExecutor(max_workers=4) as pool:
        released = list(pool.map(read_date, picks))
    oldest = date.today() - timedelta(days=_NEW_RELEASES_MAX_AGE_DAYS)
    recent = [
        (released_on, item)
        for released_on, item in zip(released, picks.values(), strict=True)
        if released_on >= oldest
    ]
    if not recent:
        raise DeezerClientError(
            f"None of the {len(picks)} Deezer editorial picks was released in the "
            f"last {_NEW_RELEASES_MAX_AGE_DAYS} days (newest: {max(released).isoformat()}; "
            f"sources: {sources}); the feed appears to be stale"
        )
    # Stable sort: picks released on the same day keep their source order.
    recent.sort(key=lambda entry: entry[0], reverse=True)
    return [
        normalize_album_summary({**item, "release_date": released_on.isoformat()})
        for released_on, item in recent[:_NEW_RELEASES_LIMIT]
    ]


def new_release_source_count() -> int:
    return len(_NEW_RELEASES_SOURCES)


def new_releases(*, refresh: bool = False, progressed=None) -> list[dict]:
    """Up to 24 staff-picked albums of the last 90 days, newest first.

    Merges the leading picks of several editorial selections, drops duplicate
    albums, and adds each album's release date. A malformed list, an album
    without a valid date, and a merge without any recent release all raise
    instead of producing an empty section.
    """
    return deepcopy(_new_releases_flights.get("editorial-selections", lambda: _load_new_releases(progressed), refresh=refresh))


def genre_profile(genre_id: str) -> dict:
    info = _public_get(f"/genre/{genre_id}")
    if not info.get("name") or info.get("id") is None:
        raise DeezerClientError(f"Deezer genre {genre_id} has no id or name")
    return {"id": str(info["id"]), "name": info["name"],
            "picture": info.get("picture_medium") or info.get("picture_big") or info.get("picture") or ""}


def genre_chart(genre_id: str, *, enrich: bool = False) -> dict:
    path = f"/chart/{genre_id}"
    chart = _public_get(path)
    tracks, albums, artists = (_catalog_items(chart.get(key), f"{path}/{key}")
                              for key in ("tracks", "albums", "artists"))
    return {
        "tracks": dedupe_public_tracks(normalize_public_tracks(tracks, enrich_missing_details=enrich), fetch_record_types=enrich),
        "albums": [normalize_album_summary(a) for a in albums],
        "artists": [normalize_artist_summary(a) for a in artists],
    }


def genre_detail(genre_id: str, *, enrich: bool = True) -> dict:
    return {**genre_profile(genre_id), **genre_chart(genre_id, enrich=enrich)}


# Per-artist release lists change rarely; cache them in-process for 24h so
# the release-radar fan-out (one call per followed/top artist) doesn't hammer
# the public API on every home-page load.
_ARTIST_ALBUMS_TTL_SEC = 24 * 3600
_artist_albums_flights = SingleFlightTtlCache[str, list[dict]](
    ttl_seconds=_ARTIST_ALBUMS_TTL_SEC, max_entries=4096, max_inflight=16,
)


def artist_albums(artist_id: str, *, refresh: bool = False) -> list[dict]:
    """An artist's releases as AlbumSummary dicts, cached for 24h.

    ``refresh=True`` bypasses a cached value and replaces it with a fresh
    response. Release Radar uses this only for an explicit user refresh.
    """
    def load() -> list[dict]:
        path = f"/artist/{artist_id}/albums?limit=50"
        return [normalize_album_summary(a) for a in _catalog_items(_public_get(path), path)]

    return _artist_albums_flights.get(artist_id, load, refresh=refresh)


def related_artists(artist_id: str) -> list[dict]:
    path = f"/artist/{artist_id}/related?limit=12"
    items = _catalog_items(_public_get(path), path)
    return [normalize_artist_summary(a) for a in items]


def track_by_isrc(isrc: str) -> dict | None:
    """Resolve a playable Deezer track by ISRC (exact cross-catalog match).

    None when Deezer has no track for the ISRC, or only a withdrawn one
    (``readable: false``, e.g. a dead compilation entry that 404s on
    download). Any other upstream failure raises.
    """
    if not isrc:
        return None
    try:
        data = _public_get(f"/track/isrc:{isrc}")
    except TrackUnavailable:
        return None
    if not data.get("id"):
        raise DeezerClientError(f"Deezer ISRC lookup {isrc} returned a track without id")
    readable = data.get("readable")
    if not isinstance(readable, bool):
        raise DeezerClientError(
            f"Deezer ISRC lookup {isrc} (track {data['id']}) returned no boolean "
            f"'readable' flag: {readable!r}"
        )
    if not readable:
        return None
    return normalize_public_tracks([data])[0]


def match_track(title: str, artist: str, isrc: str = "") -> dict | None:
    """Map external metadata to a playable Deezer track.

    Prefers an exact, playable ISRC match; falls back to a text search on
    artist+title (Deezer's public search only lists playable tracks). Upstream
    failures raise so the caller can report them instead of a silent no-hit.
    """
    hit = track_by_isrc(isrc)
    if hit:
        return hit
    query = f"{artist} {title}".strip()
    if not query:
        return None
    results = search_tracks_public(query, limit=1, enrich=True)
    return results[0] if results else None


def album_genres(album_id: str) -> list[dict]:
    return _album_genres(_public_get(f"/album/{album_id}"), album_id)


def _album_genres(data: dict, album_id: str) -> list[dict]:
    """Genres from a public /album object, validated: Deezer always sends a
    ``genres`` object (``{"data": []}`` when the album has none)."""
    genres = data.get("genres")
    if not isinstance(genres, dict) or not isinstance(genres.get("data"), list):
        raise DeezerClientError(
            f"Album {album_id} has no valid genres object: {genres!r}"
        )
    parsed = []
    for index, genre in enumerate(genres["data"]):
        if not isinstance(genre, dict) or genre.get("id") in (None, "") or not genre.get("name"):
            raise DeezerClientError(
                f"Album {album_id} has an invalid genre at index {index}: {genre!r}"
            )
        parsed.append({"id": str(genre["id"]), "name": str(genre["name"])})
    return parsed


def album_detail(album_id: str, *, track_limit: int | None = None, enrich: bool = True) -> dict:
    if track_limit is not None and track_limit < 1:
        raise ValueError("Album track_limit must be positive")
    return _album_detail(_public_get(f"/album/{album_id}"), album_id, track_limit, enrich)


def record_label_key(value: str) -> str:
    return " ".join(value.split()).casefold()


def album_for_labels(album_id: str, track_limit: int, labels: frozenset[str]) -> dict | None:
    """Check a shared artist's release before spending any slots or fetching credits.

    None means a verified label mismatch. Missing metadata is a provider
    failure, so the radar can retain the previous successful answer.
    """
    if not labels or track_limit < 1:
        raise ValueError("A label-filtered album needs labels and a positive track limit")
    data = _public_get(f"/album/{album_id}")
    if str(data.get("id")) != str(album_id):
        raise DeezerClientError(f"Album {album_id} returned a different catalog ID")
    label = data.get("label")
    if not isinstance(label, str) or not label.strip():
        raise DeezerClientError(f"Album {album_id} has no valid record label")
    if record_label_key(label) not in labels:
        return None
    return _album_detail(data, album_id, track_limit, True)


def _album_detail(data: dict, album_id: str, track_limit: int | None, enrich: bool) -> dict:
    if data.get("record_type"):
        _album_record_type_flights.put(
            str(data.get("id") or album_id),
            str(data["record_type"]).strip().lower(),
        )
    artist = data.get("artist")
    if artist is None:
        artist = {}
    elif not isinstance(artist, dict):
        raise DeezerClientError(f"Album {album_id} has an invalid artist object")
    tracks = _catalog_items(data.get("tracks"), f"/album/{album_id}")
    if track_limit is not None:
        tracks = tracks[:track_limit]
    norm_tracks = []
    for t in tracks:
        # Album track summaries can omit the parent or explicitly send null.
        # Use the enclosing record without mutating provider/cache objects.
        embedded = t.get("album")
        if embedded is not None and not isinstance(embedded, dict):
            raise DeezerClientError(f"Album {album_id}, track {t.get('id')}: invalid album object")
        parent = dict(embedded or {})
        for field in ("id", "title", "cover_medium", "cover_big", "cover"):
            if not parent.get(field) and data.get(field) is not None:
                parent[field] = data[field]
        norm_tracks.append({**t, "album": parent})
    norm_tracks = normalize_public_tracks(norm_tracks, enrich_missing_details=enrich)
    return {
        "id": str(data.get("id", album_id)),
        "title": data.get("title", "") or "",
        "artist": artist.get("name", "") or "",
        "artist_id": str(artist.get("id", "") or ""),
        "cover": data.get("cover_medium") or data.get("cover_big") or data.get("cover", "") or "",
        "release_date": data.get("release_date") or "",
        "nb_tracks": int(data.get("nb_tracks", len(norm_tracks)) or 0),
        "genres": _album_genres(data, album_id),
        "tracks": norm_tracks,
    }


def playlist_detail(playlist_id: str, *, enrich: bool = True) -> dict:
    data = _public_get(f"/playlist/{playlist_id}")
    track_path = f"/playlist/{playlist_id}/tracks"
    tracks = list(_catalog_items(data.get("tracks"), track_path))
    # Deezer embeds at most 400 entries and can omit the continuation link.
    # Use the advertised size and preserve repeated tracks at page boundaries.
    total = data.get("nb_tracks", len(tracks))
    if type(total) is not int or total < len(tracks):
        raise DeezerClientError(f"Deezer playlist {playlist_id} has an invalid track count")
    checksum = data["tracks"].get("checksum")
    while len(tracks) < total:
        path = f"{track_path}?index={len(tracks)}&limit=400"
        page = _public_get(path)
        more = _catalog_items(page, path)
        changed = page.get("total", total) != total or (checksum and page.get("checksum") != checksum)
        if changed or not more or len(tracks) + len(more) > total:
            raise DeezerClientError(
                f"Deezer playlist {playlist_id} changed or returned an incomplete page at track {len(tracks)}"
            )
        tracks.extend(more)
    return {
        "id": str(data.get("id", playlist_id)),
        "name": data.get("title", "") or "",
        "cover": data.get("picture_medium")
        or data.get("picture_big")
        or data.get("picture", "")
        or "",
        "tracks": normalize_public_tracks(tracks, enrich_missing_details=enrich),
    }


def _catalog_items(section: object, path: str) -> list[dict]:
    items = section.get("data") if isinstance(section, dict) else None
    if not isinstance(items, list) or any(not isinstance(item, dict) for item in items):
        raise DeezerClientError(f"Deezer {path} has no valid data list")
    return items


def artist_profile(artist_id: str) -> dict:
    data = _public_get(f"/artist/{artist_id}")
    if not data.get("id") or not data.get("name"):
        raise DeezerClientError(f"Deezer artist {artist_id} has no id or name")
    return {
        **normalize_artist_summary(data),
        "fans": data.get("nb_fan", 0) or 0,
        "albums_count": data.get("nb_album", 0) or 0,
    }


def artist_picture_xl(artist_id: str) -> str:
    """The artist's 1000×1000 portrait URL; raises when Deezer has none.

    Deezer answers artists without a photo with a placeholder whose image
    hash is empty (``/images/artist//1000x1000-…``); that is not a portrait.
    """
    data = _public_get(f"/artist/{artist_id}")
    picture = data.get("picture_xl")
    if not isinstance(picture, str) or not picture.strip():
        raise DeezerClientError(f"Deezer artist {artist_id} has no picture_xl")
    picture = picture.strip()
    if "/images/artist//" in picture:
        raise DeezerClientError(f"Deezer artist {artist_id} has only a placeholder picture")
    return picture


def album_meta_basic(album_id: str) -> dict:
    """Track count, release date and genre names of a public Deezer album."""
    data = _public_get(f"/album/{album_id}")
    nb_tracks = data.get("nb_tracks")
    if type(nb_tracks) is not int or nb_tracks < 0:
        raise DeezerClientError(f"Deezer album {album_id} has an invalid nb_tracks: {nb_tracks!r}")
    release_date = data.get("release_date")
    if release_date is None:
        release_date = ""
    if not isinstance(release_date, str):
        raise DeezerClientError(
            f"Deezer album {album_id} has an invalid release_date: {release_date!r}"
        )
    return {
        "nb_tracks": nb_tracks,
        "release_date": release_date.strip(),
        "genres": [genre["name"] for genre in _album_genres(data, album_id)],
    }


def artist_top(artist_id: str, *, enrich: bool = False) -> list[dict]:
    path = f"/artist/{artist_id}/top?limit=25"
    tracks = normalize_public_tracks(
        _catalog_items(_public_get(path), path),
        require_isrc=enrich,
        enrich_missing_details=enrich,
    )
    return dedupe_public_tracks(tracks, fetch_record_types=enrich)


def artist_discography(artist_id: str) -> list[dict]:
    path = f"/artist/{artist_id}/albums?limit=24"
    return [normalize_album_summary(a) for a in _catalog_items(_public_get(path), path)]


def artist_detail(artist_id: str) -> dict:
    return {
        **artist_profile(artist_id),
        "top": artist_top(artist_id, enrich=True),
        "albums": artist_discography(artist_id),
        "related": related_artists(artist_id),
    }
