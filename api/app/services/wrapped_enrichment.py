"""Bounded, loud enrichment for „Hörjahr – Die Ausstellung“.

* Cover swatches: fetch the user's most-heard covers (≤ 200), measure them in
  OKLab and cache the result in ``cover_swatches`` (shared across users).
* Artist portraits: the user's followed-artist picture, else the
  ``artist_meta`` cache, else Deezer ``picture_xl``. Never an album cover.
* Album facts: the saved-album track count, else ``album_meta``, else Deezer.

Every failure is returned to the caller (it lands in the payload's
diagnostics) and logged at ERROR level with user, year and item id. Nothing
is retried silently or replaced by a stand-in.

Each phase fetches first and writes afterwards: the cache rows are upserted
and committed in one short transaction once no fetch is pending, so a slow
cover host or Deezer never holds the SQLite write lock. Cover fetches run
under a per-cover download deadline and a phase budget, so a slow-drip host
cannot pin a request thread.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor, wait
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import numpy as np
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session

from ..db.models import AlbumMeta, ArtistMeta, CoverSwatch, FollowedArtist, SavedAlbum
from . import deezer_client
from .wrapped import _load_local_artwork, fetch_remote_artwork
from .wrapped_palette import SWATCH_PIXELS, Swatch, compute_swatch

log = logging.getLogger(__name__)

SWATCH_TOP_N = 200
SWATCH_WORKERS = 8
SWATCH_TIMEOUT_SEC = 4  # connect and per-read socket timeout
SWATCH_DOWNLOAD_DEADLINE_SEC = 8  # wall clock for one cover's whole body
SWATCH_PHASE_BUDGET_SEC = 20  # wall clock for all cover fetches of one build
DEEZER_WORKERS = 4
ARTIST_META_TTL = timedelta(days=30)
ALBUM_META_TTL = timedelta(days=90)
_ERROR_MAX = 200
_IN_CHUNK = 500
_DZCDN_SIZE = re.compile(r"/(\d+)x(\d+)-")


def url_sha256(url: str) -> str:
    return hashlib.sha256(url.encode("utf-8")).hexdigest()


def describe_error(exc: BaseException) -> str:
    if isinstance(exc, HTTPException):
        text = str(exc.detail)
    else:
        text = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
    return text[:_ERROR_MAX]


def swatch_fetch_url(url: str) -> str:
    """A small rendition of the cover: 12×12 pixels are all the swatch needs.

    Deezer CDN files carry their size in the path (``/500x500-…``); the album
    image redirect takes a ``size`` query (``medium`` = 250 px).
    """
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host.endswith(".dzcdn.net"):
        return _DZCDN_SIZE.sub("/120x120-", url, count=1)
    if host == "api.deezer.com" and parsed.path.endswith("/image"):
        query = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k != "size"]
        query.append(("size", "medium"))
        return urlunparse(parsed._replace(query=urlencode(query)))
    return url


def fetch_cover_bytes(url: str) -> bytes:
    """Raw bytes of one cover; raises HTTPException (or requests/OSError) on failure."""
    if url.startswith("/"):
        data, _ = _load_local_artwork(url)
        return data
    data, _ = fetch_remote_artwork(
        swatch_fetch_url(url), timeout=SWATCH_TIMEOUT_SEC, total_timeout=SWATCH_DOWNLOAD_DEADLINE_SEC
    )
    return data


def _measure_cover(url: str, sha: str) -> Swatch:
    return compute_swatch(fetch_cover_bytes(url), sha)


def _chunks(values: list[str], size: int = _IN_CHUNK):
    for i in range(0, len(values), size):
        yield values[i : i + size]


def _upsert(db: Session, model, values: dict, key: str, update_cols: tuple[str, ...]) -> None:
    dialect = db.get_bind().dialect.name
    if dialect == "sqlite":
        stmt = sqlite.insert(model).values(**values)
    elif dialect == "postgresql":
        stmt = postgresql.insert(model).values(**values)
    else:  # pragma: no cover - the app runs on SQLite or PostgreSQL only
        raise RuntimeError(f"Kein Upsert für Datenbank-Dialekt {dialect!r}.")
    if update_cols:
        stmt = stmt.on_conflict_do_update(
            index_elements=[key], set_={col: values[col] for col in update_cols}
        )
    else:
        stmt = stmt.on_conflict_do_nothing(index_elements=[key])
    db.execute(stmt)


def _persist(db: Session, model, rows: list[dict], key: str, update_cols: tuple[str, ...]) -> None:
    """Upsert ``rows`` and commit right away: called only once every fetch of a phase is done."""
    if not rows:
        return
    for values in rows:
        _upsert(db, model, values, key, update_cols)
    db.commit()


# --- cover swatches -------------------------------------------------------------


def load_swatches(
    db: Session, urls: list[str], *, user_id: int, year: int
) -> tuple[dict[str, Swatch], dict[str, str]]:
    """Swatches for ``urls`` (cache first, then a bounded parallel fetch).

    Returns ``(swatches by url, errors by url)``; successes are persisted and
    committed after the last fetch finished. Covers still unmeasured when
    :data:`SWATCH_PHASE_BUDGET_SEC` runs out are reported as failures.
    """
    shas = {url: url_sha256(url) for url in urls}
    by_sha = {sha: url for url, sha in shas.items()}
    swatches: dict[str, Swatch] = {}
    for chunk in _chunks(list(by_sha)):
        for row in db.execute(
            select(CoverSwatch.url_sha256, CoverSwatch.pixels_json, CoverSwatch.dominant_json).where(
                CoverSwatch.url_sha256.in_(chunk)
            )
        ):
            pixels = np.asarray(json.loads(row.pixels_json), dtype=float)
            dominant = np.asarray(json.loads(row.dominant_json), dtype=float)
            if pixels.shape != (SWATCH_PIXELS, 3) or dominant.shape != (3,):
                raise RuntimeError(
                    f"cover_swatches row {row.url_sha256} hat eine ungültige Form "
                    f"{pixels.shape}/{dominant.shape}."
                )
            swatches[by_sha[row.url_sha256]] = Swatch(pixels=pixels, dominant=dominant)

    missing = [url for url in urls if url not in swatches]
    errors: dict[str, str] = {}
    rows: list[dict] = []
    if missing:
        pool = ThreadPoolExecutor(max_workers=SWATCH_WORKERS, thread_name_prefix="hoerjahr-cover")
        try:
            futures = {url: pool.submit(_measure_cover, url, shas[url]) for url in missing}
            finished, _ = wait(futures.values(), timeout=SWATCH_PHASE_BUDGET_SEC)
        finally:
            # Never block the request on a straggler: queued fetches are
            # cancelled, running ones finish in the background (the body
            # download has its own deadline) and are reported below.
            pool.shutdown(wait=False, cancel_futures=True)
        for url, future in futures.items():
            if future not in finished:
                errors[url] = (
                    f"Zeitbudget der Cover-Messung ({SWATCH_PHASE_BUDGET_SEC} s) überschritten, "
                    "Cover nicht gemessen."
                )
            else:
                try:
                    swatch = future.result()
                except Exception as exc:  # noqa: BLE001 - every failure is reported, not hidden
                    errors[url] = describe_error(exc)
                else:
                    swatches[url] = swatch
                    rows.append(
                        {
                            "url_sha256": shas[url],
                            "url": url[:500],
                            "pixels_json": json.dumps(swatch.pixels.tolist(), separators=(",", ":")),
                            "dominant_json": json.dumps(swatch.dominant.tolist(), separators=(",", ":")),
                            "created_at": datetime.now(timezone.utc).replace(tzinfo=None),
                        }
                    )
                    continue
            log.error(
                "Hörjahr cover swatch failed user=%s year=%s url=%s: %s",
                user_id,
                year,
                url,
                errors[url],
            )
    _persist(db, CoverSwatch, rows, "url_sha256", ())
    return swatches, errors


# --- artist portraits -------------------------------------------------------------


@dataclass(frozen=True)
class PortraitRequest:
    key: str
    artist_id: str
    name: str


MISSING_ARTIST_ID = "Keine Deezer-Künstler-ID"
MISSING_ALBUM_ID = "Keine Deezer-Album-ID"


@dataclass(frozen=True)
class PortraitResult:
    picture: str | None
    error: str | None
    # False when no retry can help (the play carries no Deezer artist id):
    # still reported, but it must not shorten the snapshot's lifetime.
    retryable: bool = True


def load_artist_pictures(
    db: Session,
    requests_: list[PortraitRequest],
    *,
    user_id: int,
    year: int,
    now_naive_utc: datetime,
) -> dict[str, PortraitResult]:
    ids = [r.artist_id for r in requests_ if r.artist_id]
    followed: dict[str, str] = {}
    cached: dict[str, str] = {}
    if ids:
        for artist_id, picture in db.execute(
            select(FollowedArtist.artist_id, FollowedArtist.picture_url).where(
                FollowedArtist.user_id == user_id, FollowedArtist.artist_id.in_(ids)
            )
        ):
            if picture and picture.strip():
                followed[artist_id] = picture.strip()
        fresh_after = now_naive_utc - ARTIST_META_TTL
        for artist_id, picture in db.execute(
            select(ArtistMeta.artist_id, ArtistMeta.picture_url).where(
                ArtistMeta.artist_id.in_(ids), ArtistMeta.fetched_at >= fresh_after
            )
        ):
            cached[artist_id] = picture

    results: dict[str, PortraitResult] = {}
    to_fetch: list[PortraitRequest] = []
    for req in requests_:
        if not req.artist_id:
            results[req.key] = PortraitResult(None, MISSING_ARTIST_ID, retryable=False)
        elif req.artist_id in followed:
            results[req.key] = PortraitResult(followed[req.artist_id], None)
        elif req.artist_id in cached:
            results[req.key] = PortraitResult(cached[req.artist_id], None)
        else:
            to_fetch.append(req)

    rows: list[dict] = []
    if to_fetch:
        with ThreadPoolExecutor(max_workers=DEEZER_WORKERS, thread_name_prefix="hoerjahr-artist") as pool:
            futures = {req.key: pool.submit(deezer_client.artist_picture_xl, req.artist_id) for req in to_fetch}
            for req in to_fetch:
                try:
                    picture = futures[req.key].result()
                except Exception as exc:  # noqa: BLE001 - recorded per artist and shown in the payload
                    results[req.key] = PortraitResult(None, describe_error(exc))
                    continue
                results[req.key] = PortraitResult(picture, None)
                rows.append({"artist_id": req.artist_id, "picture_url": picture[:500], "fetched_at": now_naive_utc})
    _persist(db, ArtistMeta, rows, "artist_id", ("picture_url", "fetched_at"))
    for req in requests_:
        if results[req.key].error is not None:
            log.error(
                "Hörjahr artist picture failed user=%s year=%s artist_id=%r name=%r: %s",
                user_id,
                year,
                req.artist_id,
                req.name,
                results[req.key].error,
            )
    return results


# --- album facts ---------------------------------------------------------------------


@dataclass(frozen=True)
class AlbumRequest:
    key: str
    album_id: str
    title: str


@dataclass(frozen=True)
class AlbumFacts:
    track_count: int | None
    track_count_source: str | None  # "saved" | "deezer"
    release_year: int | None
    error: str | None
    # False when no retry can help (the play carries no Deezer album id).
    retryable: bool = True


def _release_year(release_date: str | None) -> int | None:
    text = (release_date or "").strip()
    if len(text) >= 4 and text[:4].isdigit():
        year = int(text[:4])
        return year if year > 0 else None
    return None


def load_album_facts(
    db: Session,
    requests_: list[AlbumRequest],
    *,
    user_id: int,
    year: int,
    now_naive_utc: datetime,
) -> dict[str, AlbumFacts]:
    ids = [r.album_id for r in requests_ if r.album_id]
    saved: dict[str, tuple[int, str]] = {}
    cached: dict[str, tuple[int, str]] = {}
    if ids:
        for album_id, track_count, release_date in db.execute(
            select(SavedAlbum.album_id, SavedAlbum.track_count, SavedAlbum.release_date).where(
                SavedAlbum.user_id == user_id, SavedAlbum.album_id.in_(ids)
            )
        ):
            saved[album_id] = (int(track_count or 0), release_date or "")
        fresh_after = now_naive_utc - ALBUM_META_TTL
        for album_id, nb_tracks, release_date in db.execute(
            select(AlbumMeta.album_id, AlbumMeta.nb_tracks, AlbumMeta.release_date).where(
                AlbumMeta.album_id.in_(ids), AlbumMeta.fetched_at >= fresh_after
            )
        ):
            cached[album_id] = (int(nb_tracks), release_date or "")

    results: dict[str, AlbumFacts] = {}
    to_fetch: list[AlbumRequest] = []
    for req in requests_:
        if not req.album_id:
            results[req.key] = AlbumFacts(None, None, None, MISSING_ALBUM_ID, retryable=False)
            continue
        saved_row = saved.get(req.album_id)
        if saved_row is not None and saved_row[0] > 0:
            results[req.key] = AlbumFacts(saved_row[0], "saved", _release_year(saved_row[1]), None)
        elif req.album_id in cached:
            nb, release = cached[req.album_id]
            year_value = (_release_year(saved_row[1]) if saved_row else None) or _release_year(release)
            results[req.key] = AlbumFacts(nb if nb > 0 else None, "deezer" if nb > 0 else None, year_value, None)
        else:
            to_fetch.append(req)

    rows: list[dict] = []
    if to_fetch:
        with ThreadPoolExecutor(max_workers=DEEZER_WORKERS, thread_name_prefix="hoerjahr-album") as pool:
            futures = {req.key: pool.submit(deezer_client.album_meta_basic, req.album_id) for req in to_fetch}
            for req in to_fetch:
                try:
                    meta = futures[req.key].result()
                except Exception as exc:  # noqa: BLE001 - recorded per album and shown in the payload
                    results[req.key] = AlbumFacts(None, None, None, describe_error(exc))
                    continue
                nb = int(meta["nb_tracks"])
                release = str(meta["release_date"])
                rows.append(
                    {
                        "album_id": req.album_id,
                        "nb_tracks": nb,
                        "release_date": release[:16],
                        "genres_json": json.dumps(meta["genres"], ensure_ascii=False),
                        "fetched_at": now_naive_utc,
                    }
                )
                saved_row = saved.get(req.album_id)
                year_value = (_release_year(saved_row[1]) if saved_row else None) or _release_year(release)
                results[req.key] = AlbumFacts(nb if nb > 0 else None, "deezer" if nb > 0 else None, year_value, None)
    _persist(db, AlbumMeta, rows, "album_id", ("nb_tracks", "release_date", "genres_json", "fetched_at"))
    for req in requests_:
        if results[req.key].error is not None:
            log.error(
                "Hörjahr album meta failed user=%s year=%s album_id=%r title=%r: %s",
                user_id,
                year,
                req.album_id,
                req.title,
                results[req.key].error,
            )
    return results
