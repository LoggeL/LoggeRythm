"""Recommendations from Deezer alone: moods, similar artists, artist bios.

Last.fm answers every method with error 33 ("Pro Required") for the server's
key, so the discovery surfaces it fed (mood shelves, "Weil du … gehört hast",
the home mixes, artist bios) are rebuilt on sources Deezer itself curates:

- Moods and tags: playlists from Deezer's editorial accounts ("Rudy - Deezer
  Moods Editor", "Yannick - Deezer Deutschland Editor", ...), found through the
  public playlist search. User playlists with the same name are ignored.
- Similar artists: the public ``/artist/{id}/related`` graph plus each related
  artist's top tracks.
- Similar songs: Deezer's song-seeded Track mix (``deezer_client.track_mix``).
- Artist bio: the web app's artist page (gw ``deezer.pageArtist``).

Every upstream failure is raised; an empty result only means Deezer really has
nothing (no editorial playlist for a tag, no related artists, no bio).
"""
from __future__ import annotations

import hashlib
import html
import random
import re
from copy import deepcopy

from . import deezer
from . import deezer_client as dc
from .discovery import run_jobs
from .singleflight_cache import SingleFlightTtlCache
from .track_identity import TrackDescriptor, descriptor_from_mapping, same_recording

# A Deezer editor account: "Rudy - Deezer Moods Editor", "Yannick - Soul & Funk
# Deezer Editor", "Laeti - Deezer Pop Editor". Users cannot carry that name
# pattern by accident often enough to matter, and their playlists are what the
# public search otherwise ranks first ("chill" by a random user, 20 tracks).
_EDITOR = re.compile(r"\bdeezer\b.*\beditor\b", re.IGNORECASE)
_PLAYLISTS_PER_TAG = 3
_PLAYLIST_TRACKS = 100
_SEARCH_LIMIT = 100

_tag_pool_cache = SingleFlightTtlCache[str, list[dict]](
    ttl_seconds=6 * 3600, max_entries=256, max_inflight=4,
)
_artist_about_cache = SingleFlightTtlCache[str, dict | None](
    ttl_seconds=24 * 3600, max_entries=1024, max_inflight=4,
)
# "Passende Titel", Smart Shuffle, song radio, the blend bridge and the home
# mixes all draw on the same per-song Track mixes and per-artist related/top
# lists. Caching each one per Deezer id for 6 h turns a repeated request (a new
# batch, the next Smart Shuffle top-up, another listener with the same seeds)
# into zero Deezer calls. Bounded LRU; failures are never cached.
_DISCOVERY_TTL_SEC = 6 * 3600
_track_mix_cache = SingleFlightTtlCache[str, list[dict]](
    ttl_seconds=_DISCOVERY_TTL_SEC, max_entries=2048, max_inflight=16,
)
_related_artist_ids_cache = SingleFlightTtlCache[tuple[str, int], list[str]](
    ttl_seconds=_DISCOVERY_TTL_SEC, max_entries=1024, max_inflight=16,
)
_artist_top_tracks_cache = SingleFlightTtlCache[tuple[str, int], list[dict]](
    ttl_seconds=_DISCOVERY_TTL_SEC, max_entries=4096, max_inflight=16,
)

_CACHES = (
    _tag_pool_cache,
    _artist_about_cache,
    _track_mix_cache,
    _related_artist_ids_cache,
    _artist_top_tracks_cache,
)


def clear_caches() -> None:
    """Drop every cached discovery result (tests that mock Deezer call this)."""
    for cache in _CACHES:
        with cache.lock:
            cache.cache.clear()


def editorial_playlists(tag: str) -> list[dict]:
    """Deezer editorial playlists matching `tag`, in search relevance order."""
    query = tag.strip()
    if not query:
        raise dc.DeezerClientError("Editorial playlist search needs a non-empty tag")
    found: list[dict] = []
    for index, item in enumerate(dc._search_items(query, "playlist", limit=_SEARCH_LIMIT)):
        context = f"Deezer playlist search for {query!r}: data[{index}]"
        user = item.get("user")
        if not isinstance(user, dict) or not isinstance(user.get("name"), str):
            raise dc.DeezerClientError(f"{context} has no valid user.name")
        if not _EDITOR.search(user["name"]):
            continue
        playlist_id = item.get("id")
        if playlist_id in (None, ""):
            raise dc.DeezerClientError(f"{context} has no playlist id")
        found.append({"id": str(playlist_id), "title": str(item.get("title") or ""), "editor": user["name"]})
    return found


def _tag_pool(tag: str) -> list[dict]:
    """Normalized tracks of the top editorial playlists for one tag.

    Loaded through the gw playlist page, which carries contributors inline, so
    a pool costs one search plus one request per playlist and nothing per
    track. Interleaved across playlists so one long playlist cannot fill the
    pool, de-duplicated by recording.
    """
    lists = [
        dc.playlist_songs(playlist["id"], _PLAYLIST_TRACKS)
        for playlist in editorial_playlists(tag)[:_PLAYLISTS_PER_TAG]
    ]
    raw: list[dict] = []
    for position in range(max((len(items) for items in lists), default=0)):
        for items in lists:
            if position < len(items):
                raw.append(items[position])
    return dc.dedupe_public_tracks(raw)


def _keyed_order(items: list[dict], seed: str) -> list[dict]:
    """Order that depends only on `seed` and each track id (stable draws)."""
    return sorted(
        items,
        key=lambda t: hashlib.sha256(f"{seed}\x00{t.get('id')}".encode("utf-8")).digest(),
    )


def mood_tracks(tags: list[str], limit: int, *, seed: str | None = None) -> list[dict]:
    """Playable tracks for a mood or genre tag from Deezer's editorial playlists.

    Tries each tag in order until one has editorial playlists. With `seed` the
    selection is a stable draw (same seed → same tracks); without it the
    playlists' own order is kept, which puts each editor's top picks first.
    """
    if limit < 1:
        raise ValueError("mood_tracks limit must be positive")
    for tag in tags:
        key = tag.strip().casefold()
        if not key:
            continue
        pool = deepcopy(_tag_pool_cache.get(key, lambda tag=tag: _tag_pool(tag)))
        if not pool:
            continue
        if seed is not None:
            pool = _keyed_order(pool, f"{seed}\x00{key}")
        return pool[:limit]
    return []


def track_mix(deezer_id: str) -> list[dict]:
    """Deezer's Track mix for one song (``dc.track_mix``), cached per song id.

    Returns a copy, so callers may annotate the tracks freely.
    """
    key = str(deezer_id).strip()
    if not key:
        raise dc.DeezerClientError("Track mix needs a Deezer track id")
    return deepcopy(_track_mix_cache.get(key, lambda: dc.track_mix(key)))


def track_mix_pool(deezer_ids: list[str], *, exclude: set[str] | None = None) -> list[dict]:
    """Deezer Track mixes for several seed songs, merged without duplicates.

    The seeds and `exclude` ids are left out; mixes are interleaved so every
    seed contributes to the head of the pool.
    """
    seeds = [str(i).strip() for i in dict.fromkeys(deezer_ids) if str(i).strip()]
    if not seeds:
        return []
    mixes = run_jobs({seed: lambda seed=seed: track_mix(seed) for seed in seeds}, max_workers=3)
    skip = set(seeds) | set(exclude or ())
    pool: list[dict] = []
    seen_descs: list[TrackDescriptor] = []
    for position in range(max(len(mix) for mix in mixes.values())):
        for seed in seeds:
            mix = mixes[seed]
            if position >= len(mix):
                continue
            track = mix[position]
            if str(track["id"]) in skip:
                continue
            desc = descriptor_from_mapping(track)
            if any(same_recording(existing, desc) for existing in seen_descs):
                continue
            seen_descs.append(desc)
            pool.append(track)
    return pool


def _related_artist_ids(artist_id: str, limit: int) -> list[str]:
    path = f"/artist/{artist_id}/related?limit={limit}"
    related = dc._catalog_items(dc._public_get(path), path)[:limit]
    ids = []
    for index, artist in enumerate(related):
        rid = artist.get("id")
        if rid in (None, ""):
            raise dc.DeezerClientError(f"{path}: related artist {index} has no id")
        ids.append(str(rid))
    return ids


def _artist_top_tracks(artist_id: str, limit: int) -> list[dict]:
    """An artist's normalized top tracks, in Deezer's order."""
    path = f"/artist/{artist_id}/top"
    raw = dc._catalog_items(dc._public_get(f"{path}?limit={limit}"), path)
    return dc.normalize_public_tracks(raw)


def related_artists_tracks(artist_id: str, *, artists: int = 8, per_artist: int = 3) -> list[dict]:
    """Top tracks of the artists Deezer relates to `artist_id`.

    The related-artist list and every artist's top tracks are cached (6 h), so
    the same seed artist again costs no Deezer calls.
    """
    artist_id = str(artist_id).strip()
    if not artist_id:
        raise dc.DeezerClientError("Related-artist discovery needs a Deezer artist id")
    ids = _related_artist_ids_cache.get(
        (artist_id, artists), lambda: _related_artist_ids(artist_id, artists),
    )
    if not ids:
        return []
    tops = run_jobs(
        {rid: lambda rid=rid: _artist_top_tracks_cache.get(
            (rid, per_artist), lambda: _artist_top_tracks(rid, per_artist),
        ) for rid in ids},
        max_workers=4,
    )
    merged: list[dict] = []
    for position in range(per_artist):
        for rid in ids:
            items = tops[rid]
            if position < len(items):
                merged.append(items[position])
    return dc.dedupe_public_tracks(deepcopy(merged))


# "Passende Titel" under a playlist: Track mixes of a few playlist songs, one
# of them from the recently added end so the suggestions follow where the
# playlist is heading.
_PLAYLIST_SEED_TRACKS = 3
_PLAYLIST_RECENT_WINDOW = 10
# Suggestions are drawn from this many times `limit` of the pool head: varied
# across refreshes, but still from the most related part of the mixes.
_PLAYLIST_DRAW_FACTOR = 3


def playlist_recommendations(entries: list[dict], *, seed: str, limit: int) -> list[dict]:
    """Deezer tracks that fit a playlist and are not in it yet.

    `entries` are the playlist's tracks in playlist order (``id``, ``title``,
    ``artist``, ``artist_id``, ``duration_sec``, ``isrc``). The same `seed`
    gives the same draw; another seed picks other seed songs and another
    sample, which is how clients load a new batch. Songs already in the
    playlist are left out by id and by recording (ISRC, title+artist+duration).
    When the mixes run short, the related artists of the newest seed's artist
    fill up. An empty result means Deezer had nothing new to suggest; upstream
    failures are raised.
    """
    if limit < 1:
        raise ValueError("playlist_recommendations limit must be positive")
    catalog = [e for e in entries if str(e.get("id") or "").strip().isdigit()]
    if not catalog:
        return []
    rng = random.Random(f"playlist-recs\x00{seed}")
    recent = catalog[-_PLAYLIST_RECENT_WINDOW:]
    first = rng.choice(recent)
    others = [e for e in catalog if e is not first]
    picks = [first, *rng.sample(others, min(_PLAYLIST_SEED_TRACKS - 1, len(others)))]

    existing = [descriptor_from_mapping(e) for e in entries]
    existing_ids = {str(e.get("id") or "").strip() for e in entries}
    fresh: list[dict] = []
    fresh_descs: list[TrackDescriptor] = []

    def take(tracks: list[dict]) -> None:
        for track in tracks:
            if str(track.get("id") or "").strip() in existing_ids:
                continue
            desc = descriptor_from_mapping(track)
            if any(same_recording(d, desc) for d in existing) or any(
                same_recording(d, desc) for d in fresh_descs
            ):
                continue
            fresh_descs.append(desc)
            fresh.append(track)

    want = limit * _PLAYLIST_DRAW_FACTOR
    take(track_mix_pool([str(p["id"]) for p in picks], exclude=existing_ids))
    if len(fresh) < want:
        artist_id = str(first.get("artist_id") or "").strip()
        if artist_id:
            take(related_artists_tracks(artist_id))
    head = fresh[:want]
    rng.shuffle(head)
    return head[:limit]


_TAG_RE = re.compile(r"<[^>]+>")
_BREAK_RE = re.compile(r"<\s*(br|/p)\s*/?\s*>", re.IGNORECASE)


def _bio_text(raw: str) -> str:
    """Deezer's bio HTML as plain text (clients render it with pre-line)."""
    text = _BREAK_RE.sub("\n", raw)
    text = html.unescape(_TAG_RE.sub("", text))
    lines = [line.strip() for line in text.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _artist_id_for_name(name: str) -> str | None:
    """The Deezer artist whose name is exactly `name` (case-insensitive)."""
    wanted = name.strip().casefold()
    for hit in dc.search_artists(name):
        if hit["name"].strip().casefold() == wanted:
            return str(hit["id"])
    return None


def _load_artist_about(name: str) -> dict | None:
    artist_id = _artist_id_for_name(name)
    if artist_id is None:
        return None
    try:
        page = deezer.get_artist_page(artist_id)
    except deezer.Deezer403Exception as e:
        raise dc.AuthExpired(f"Artist page for {name!r} ({artist_id}): {e}") from e
    except deezer.DeezerApiException as e:
        raise dc.DeezerClientError(f"Artist page for {name!r} ({artist_id}): {e}") from e
    bio_block = page.get("BIO")
    if bio_block is False or bio_block is None:
        bio = ""
    elif isinstance(bio_block, dict) and isinstance(bio_block.get("BIO"), str):
        bio = _bio_text(bio_block["BIO"])
    else:
        raise dc.DeezerClientError(
            f"Artist page for {name!r} ({artist_id}) has an unexpected BIO value: {type(bio_block).__name__}"
        )
    tags: list[str] = []
    for track in dc.artist_top(artist_id)[:3]:
        album_id = str(track.get("album_id") or "")
        if not album_id:
            continue
        for genre in dc.album_genres(album_id):
            if genre["name"] not in tags:
                tags.append(genre["name"])
    # Deezer has fans, not Last.fm's listeners/scrobbles; the clients label
    # these fields "Hörer*innen"/"Wiedergaben", so they stay 0 (hidden).
    return {"bio": bio, "listeners": 0, "playcount": 0, "tags": tags[:5]}


def artist_about(name: str) -> dict | None:
    """Bio and genre tags for an artist name; None when Deezer has no such artist."""
    name = name.strip()
    if not name:
        return None
    return deepcopy(_artist_about_cache.get(name.casefold(), lambda: _load_artist_about(name)))
