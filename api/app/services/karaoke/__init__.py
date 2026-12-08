"""Karaoke ML/DSP pipeline and service package.

Heavy ML modules (``separation``, ``pitch``, ``transcription``, ``worker``) are
imported lazily so the API process never loads PyTorch or Whisper weights.
"""
from __future__ import annotations

KARAOKE_VERSION = 1
