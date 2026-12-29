"""Remaining wall time for a full karaoke job, independent of the audio path."""

from __future__ import annotations

from dataclasses import dataclass, field

# Approximate seconds of work per second of audio on the 8845HS. A supplied
# text needs alignment. Until the lookup returns, budget for that path.
_RECOGNIZE = 0.04
_RECOGNIZE_RADEON = 0.016  # Includes opening a new model for free recognition.
_ALIGN = 0.06
_PITCH = 0.003
_BOTH_AAC = 0.03


@dataclass(slots=True)
class KaraokeEta:
    duration_s: float | None
    reference_lookup: bool
    accelerated_asr: bool = False
    _first_at: float | None = field(default=None, init=False)

    def window(self, done: int, total: int, now: float, *, window_s: float, overlap: float) -> float | None:
        """Wait for a complete interval after the one-time load and decode."""
        if done == 1:
            self._first_at = now
        if done < 2 or done >= total or self._first_at is None:
            return None
        # The final window is end-aligned. When metadata is unavailable
        # the regular window schedule gives an upper bound on the duration.
        seconds = self.duration_s or window_s * (1 + (total - 1) / overlap)
        per_window = (now - self._first_at) / (done - 1)
        return per_window * (total - done) + seconds * (self._text_rate + _PITCH + _BOTH_AAC)

    @property
    def _text_rate(self) -> float:
        if self.reference_lookup:
            return _ALIGN
        return _RECOGNIZE_RADEON if self.accelerated_asr else _RECOGNIZE

    @property
    def _decoded_s(self) -> float:
        if self.duration_s is None:
            raise ValueError("Missing decoded song duration for Karaoke ETA")
        return self.duration_s

    def transcribing(self, elapsed_s: float, *, complete: bool = False) -> float | None:
        if complete:
            return self.pitch_s
        remaining = self._decoded_s * self._text_rate - elapsed_s
        # Lookup or recognition has outlasted the estimate. Wait for actual
        # progress instead of counting down to zero during transcription.
        return remaining + self.pitch_s if remaining > 0 else None

    @property
    def pitch_s(self) -> float:
        return self._decoded_s * (_PITCH + _BOTH_AAC)

    @property
    def encoding_s(self) -> float:
        return self._decoded_s * _BOTH_AAC
