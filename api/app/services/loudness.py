"""Shared loudness-normalization semantics for every server-side source.

``loudness_gain_db`` is always the adjustment that brings a track to
``TARGET_LUFS`` (``TARGET_LUFS - integrated loudness``); clients apply it as an
attenuation-only volume. ``loudness_lufs`` is the measured integrated loudness.

Deezer's ``GAIN`` (gateway) / ``gain`` (public ``/track/{id}``) is NOT such an
adjustment despite its name: it is the track's integrated loudness (≈ LUFS;
loud masters sit near -6, quiet ones near -14). Treating it as a gain inverted
normalization — quiet tracks were attenuated the most — so every Deezer value
must go through :func:`gain_db_for_lufs`.
"""

from __future__ import annotations

TARGET_LUFS = -14.0


def gain_db_for_lufs(lufs: float) -> float:
    """Return the normalization gain that moves ``lufs`` to ``TARGET_LUFS``."""
    return round(TARGET_LUFS - lufs, 2)


_LOUDNESS_FIELDS = ("loudness_gain_db", "loudness_lufs", "loudness_peak")


def with_server_loudness(db, track, *, track_id: str | None = None):
    """Replace a track's loudness with what the server itself knows.

    Clients send whole ``Track`` objects when they like, add to a playlist or
    queue a track, and their copies can predate the GAIN fix (offline
    playlists, restored queues, persisted screen caches): there the raw Deezer
    loudness sits in ``loudness_gain_db``. Such a value must never be stored
    again after the one-shot migration, so client loudness is dropped and
    refilled from, in order:

    1. the ``stored_tracks`` row (measured or Deezer-derived, migrated),
    2. the Deezer detail cache filled by this server (new semantics),
    3. nothing — the analysis backfill fills ``NULL`` gains later.
    """
    from ..db.models import StoredTrack
    from . import deezer_client as dc

    tid = str(track_id or track.id or "").strip()
    cleared = track.model_copy(update={key: None for key in _LOUDNESS_FIELDS})
    if not tid:
        return cleared
    row = db.get(StoredTrack, tid)
    if row is not None and row.loudness_gain_db is not None:
        return cleared.model_copy(update={key: getattr(row, key) for key in _LOUDNESS_FIELDS})
    return dc.enrich_track_from_cache(cleared, track_id=tid)
