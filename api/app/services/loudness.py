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
