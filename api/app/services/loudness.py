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
# gain_db_for_lufs rounds to 0.01 dB; anything further off was not derived
# from that LUFS by this rule.
_CONSISTENCY_TOLERANCE_DB = 0.05


def has_trusted_loudness(track) -> bool:
    """Whether a track's loudness follows the current rule (gain = target - LUFS).

    The server sends both fields together since the GAIN fix. Copies from
    before it carry a gain without LUFS (raw Deezer loudness) or, after an old
    re-download, a LUFS with a gain that does not match it.
    """
    gain, lufs = track.loudness_gain_db, track.loudness_lufs
    return (
        gain is not None
        and lufs is not None
        and abs(gain - gain_db_for_lufs(lufs)) <= _CONSISTENCY_TOLERANCE_DB
    )


def drop_untrusted_loudness(track):
    """The track itself, or a copy without loudness when it is not trusted."""
    if has_trusted_loudness(track):
        return track
    return track.model_copy(update={key: None for key in _LOUDNESS_FIELDS})


def with_server_loudness(db, track, *, track_id: str | None = None):
    """Keep trusted loudness; otherwise replace it with what the server knows.

    Clients send whole ``Track`` objects when they like, add to a playlist or
    queue a track, and their copies can predate the GAIN fix (offline
    playlists, restored queues, persisted screen caches): there the raw Deezer
    loudness sits in ``loudness_gain_db``. Such a value must never be stored
    again after the one-shot migration. Loudness that follows the current rule
    (see :func:`has_trusted_loudness`) is kept as is — it is what this server
    produced, e.g. for Track mix or Auto-DJ candidates. Anything else is
    dropped and refilled from, in order:

    1. the ``stored_tracks`` row (measured or Deezer-derived, migrated),
    2. the Deezer detail cache filled by this server (new semantics),
    3. nothing — the NULL-gain backfill fills it once the track is stored.
    """
    from ..db.models import StoredTrack
    from . import deezer_client as dc

    if has_trusted_loudness(track):
        return track
    tid = str(track_id or track.id or "").strip()
    cleared = drop_untrusted_loudness(track)
    if not tid:
        return cleared
    row = db.get(StoredTrack, tid)
    if row is not None and row.loudness_gain_db is not None:
        return cleared.model_copy(update={key: getattr(row, key) for key in _LOUDNESS_FIELDS})
    return dc.enrich_track_from_cache(cleared, track_id=tid)
