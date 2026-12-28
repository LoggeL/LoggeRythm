"""Karaoke pipelines and shared speech recognition settings.

Keep the API process free of ML libraries. Workers import ASR and separation.
"""
from __future__ import annotations

import os
from typing import Literal

KARAOKE_VERSION = 2
ASR_SR = 16000
ASR_ENGINE = "cohere2-q8-v1"
ASR_SOURCE = f"karaoke-{ASR_ENGINE}-vocal"


class KaraokeTranscriptionError(RuntimeError):
    """Vocal transcription or alignment could not produce valid lyrics."""


class NoRecognizedWords(KaraokeTranscriptionError):
    """The decoder ran successfully but could not identify any words."""


# Reserved for lyrics-only workers. A full karaoke job still requires lyrics
# or a verified instrumental result, and must fail if neither is available.
NO_WORDS_EXIT_CODE = 3


def model_path() -> str:
    return os.environ.get("KARAOKE_ASR_MODEL", "").strip()


def recognition_backend() -> Literal["cpu", "vulkan"]:
    backend = os.environ.get("KARAOKE_ASR_BACKEND", "cpu").strip().lower()
    if backend == "cpu" or backend == "vulkan":
        return backend
    raise KaraokeTranscriptionError("KARAOKE_ASR_BACKEND must be cpu or vulkan")
