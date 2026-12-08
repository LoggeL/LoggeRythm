"""Vocal-stem karaoke transcription and LRC-banded forced lyrics alignment.

Operates strictly on the isolated vocal stem (16 kHz mono float32) in memory:
1. Hardened energy/RMS VAD detects voiced intervals (filtering short bleed
   blips and low-energy noise windows before merging) and packs them into
   contiguous Whisper-friendly chunks with an exact timestamp remapping table.
2. Reference-first LRCLIB lookup supports BOTH ``syncedLyrics`` and
   ``plainLyrics`` (fixing the plain-lyrics dead-end). When ``plainLyrics``
   has no line timestamps and ``GROQ_API_KEY`` is configured, fast vocal-stem
   ASR anchors per-line bands before CTC alignment.
3. When a local CTC aligner is available (``turbo-lyrics`` wav2vec2 or
   ``torchaudio.pipelines.MMS_FA`` with 1.0 s chunk context overlap), runs
   **LRC-banded CTC Viterbi** (±2.75 s tight band, retrying ±5.0 s if needed)
   with voiced-frame ``STAR`` penalties and parenthetical ad-lib exclusion so
   chorus-jumping and 1-frame/char line collapses are prevented.
4. Strict global + per-line quality gate catches any collapsed lines, low-score
   sections, or LRC drift, falling back cleanly to VAD-packed vocal-stem ASR
   (Groq Whisper -> local ``faster-whisper`` -> local ``openai-whisper``) with
   non-monotonic timestamp sanitization and energy-boundary clamping.
5. Fails loudly with ``KaraokeTranscriptionError`` if no backend is available
   or transcription produces broken output (no silent fallbacks).
"""
from __future__ import annotations

import bisect
import logging
import math
import os
import re
import subprocess
import tempfile
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Any

import numpy as np
import requests
from scipy.signal import resample_poly

log = logging.getLogger(__name__)

ASR_SR = 16000
VAD_HOP = 320  # 20 ms frames at 16 kHz
VAD_FRAME_S = VAD_HOP / ASR_SR
VAD_THRESHOLD_DB = 25.0
VAD_FLOOR_DBFS = -52.0
VAD_MIN_ISLAND_S = 0.12  # minimum contiguous voiced run before bridging pauses (6 frames)
VAD_MIN_ISLAND_FRAMES = max(1, int(round(VAD_MIN_ISLAND_S / VAD_FRAME_S)))
VAD_MIN_SILENCE_S = 0.50
VAD_MIN_REGION_S = 0.16
VAD_REGION_PEAK_DB = 20.0  # post-merge window peak must sit within 20 dB of vocal p95
VAD_PAD_S = 0.15
VAD_MAX_CHUNK_S = 29.5
VAD_GAP_S = 0.40

MMS_CHUNK_S = 30.0
MMS_CONTEXT_S = 1.0
MMS_REGION_MARGIN_S = 0.25

STAR_SPEECH_PENALTY = 2.0
STAR_VOICED_PENALTY = 0.6
LRC_BAND_SLACK_S = 2.75
LRC_BAND_RETRY_SLACK_S = 5.0
WORD_MAX_INTERNAL_SILENCE_S = 0.50
WORD_MAX_INTERNAL_SILENCE_FRAMES = max(1, int(round(WORD_MAX_INTERNAL_SILENCE_S / VAD_FRAME_S)))
ASR_MAX_WORD_DUR_S = 2.5

_LRCLIB_UA = {"User-Agent": "LoggeRythm/1.0 (https://github.com/LoggeL/spotifrei)"}
_LRC_TS_RE = re.compile(r"\[(\d+):(\d{1,2}(?:[.:]\d+)?)\]")
_GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
_GROQ_MAX_BYTES = 24 * 1024 * 1024

_HALLUCINATION_SUBSTRINGS = (
    "thanks for watching",
    "thank you for watching",
    "subscribe to my channel",
    "untertitel der amara",
    "amara.org",
    "vielen dank fürs zuschauen",
    "mbc 뉴스",
    "ご視聴ありがとう",
)

_STRONG_END_RE = re.compile(r"[.!?…][\"'’”)]*$")
_SOFT_END_RE = re.compile(r"[,;:][\"'’”)]*$")
_NO_SPACE_BEFORE = (",", ".", ";", ":", "!", "?", "%", "…", ")", "]", "}", "”")
_NO_SPACE_AFTER = ("(", "[", "{", "“", "„", "‘", "‚", "-", "–")

STAR = -1


class KaraokeTranscriptionError(RuntimeError):
    """Raised when vocal transcription or alignment cannot produce valid lyrics."""


@dataclass(frozen=True)
class PackedPiece:
    orig_start: float
    orig_end: float
    packed_start: float

    @property
    def duration(self) -> float:
        return self.orig_end - self.orig_start

    @property
    def packed_end(self) -> float:
        return self.packed_start + self.duration


@dataclass(frozen=True)
class PackedAudio:
    """VAD-packed vocal audio with exact remapping back to original song time."""

    audio_16k: np.ndarray
    pieces: list[PackedPiece]
    regions: list[tuple[float, float]]
    duration_s: float

    @property
    def packed_duration_s(self) -> float:
        return len(self.audio_16k) / ASR_SR

    def to_original(self, packed_t: float) -> float:
        """Map a timestamp on the packed audio timeline back to original song time."""
        if not self.pieces:
            return max(0.0, min(self.duration_s, packed_t))
        best_dist = float("inf")
        best_t = 0.0
        for p in self.pieces:
            if p.packed_start <= packed_t <= p.packed_end:
                return p.orig_start + (packed_t - p.packed_start)
            if packed_t < p.packed_start:
                dist = p.packed_start - packed_t
                edge = p.orig_start
            else:
                dist = packed_t - p.packed_end
                edge = p.orig_end
            if dist < best_dist:
                best_dist = dist
                best_t = edge
        return max(0.0, min(self.duration_s, best_t))

    def map_word(self, packed_start: float, packed_end: float) -> tuple[float, float]:
        """Map a packed word span ``[packed_start, packed_end]`` back to song time.

        Prevents a word straddling an artificial packed gap from stretching
        across an entire instrumental break in the original song.
        """
        if not self.pieces:
            return 0.0, 0.05
        mid = 0.5 * (packed_start + packed_end)
        # Pick the piece with maximum overlap with the word (fallback: nearest piece to midpoint).
        best_piece = self.pieces[0]
        best_ov = -1.0
        for p in self.pieces:
            ov = min(packed_end, p.packed_end) - max(packed_start, p.packed_start)
            if ov > best_ov:
                best_ov = ov
                best_piece = p
        if best_ov <= 0.0:
            best_piece = min(
                self.pieces,
                key=lambda p: min(abs(mid - p.packed_start), abs(mid - p.packed_end)),
            )
        clamped_s = max(best_piece.packed_start, min(best_piece.packed_end, packed_start))
        clamped_e = max(clamped_s, min(best_piece.packed_end, packed_end))
        orig_s = best_piece.orig_start + (clamped_s - best_piece.packed_start)
        orig_e = best_piece.orig_start + (clamped_e - best_piece.packed_start)
        if orig_e <= orig_s + 0.04:
            orig_e = min(self.duration_s, orig_s + max(0.05, packed_end - packed_start))
        return round(max(0.0, orig_s), 3), round(min(self.duration_s, max(orig_s + 0.05, orig_e)), 3)


@dataclass(frozen=True)
class ReferenceLyrics:
    source: str  # "lrclib" | "lrclib-plain"
    lines: list[str]
    line_times: list[float] | None
    synced: bool


# ---------------------------------------------------------------------------
# Audio prep & Energy VAD packing
# ---------------------------------------------------------------------------

def to_mono_16k(vocals: np.ndarray, sr: int) -> np.ndarray:
    arr = np.asarray(vocals, dtype=np.float32)
    if arr.ndim == 2:
        mono = arr.mean(axis=0, dtype=np.float32) if arr.shape[0] <= 8 and arr.shape[1] > arr.shape[0] else arr.mean(axis=1, dtype=np.float32)
    elif arr.ndim == 1:
        mono = arr
    else:
        raise ValueError(f"Expected 1D or 2D vocal audio array, got shape {arr.shape}")
    if mono.size == 0:
        return np.zeros(0, dtype=np.float32)
    if not np.all(np.isfinite(mono)):
        raise ValueError("Vocal audio contains NaN or infinite samples.")
    sr = int(sr)
    if sr == ASR_SR:
        return np.ascontiguousarray(mono, dtype=np.float32)
    try:
        import soxr

        return np.ascontiguousarray(soxr.resample(mono, sr, ASR_SR, quality="HQ"), dtype=np.float32)
    except ImportError:
        g = math.gcd(ASR_SR, sr)
        return np.ascontiguousarray(resample_poly(mono, ASR_SR // g, sr // g), dtype=np.float32)


def _compute_frame_db(wav_16k: np.ndarray) -> np.ndarray:
    """Compute per-frame RMS dBFS at 20 ms hop (320 samples)."""
    n_frames = len(wav_16k) // VAD_HOP
    if n_frames == 0:
        return np.full(1, -120.0, dtype=np.float32)
    frames = wav_16k[: n_frames * VAD_HOP].reshape(n_frames, VAD_HOP)
    rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    return (20.0 * np.log10(rms + 1e-10)).astype(np.float32)


def _filter_short_runs(mask: np.ndarray, min_frames: int) -> np.ndarray:
    """Drop contiguous ``True`` runs shorter than ``min_frames``."""
    arr = np.asarray(mask, dtype=bool)
    if arr.size == 0 or min_frames <= 1:
        return arr.copy()
    edges = np.flatnonzero(np.diff(np.concatenate(([0], arr.astype(np.int8), [0]))))
    cleaned = np.zeros_like(arr, dtype=bool)
    for a, b in zip(edges[0::2], edges[1::2]):
        if b - a >= min_frames:
            cleaned[a:b] = True
    return cleaned


def compute_vad_mask(wav_16k: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return ``(frame_db, voiced_mask)`` at 20 ms hop (320 samples).

    Enforces a tight relative threshold (``VAD_THRESHOLD_DB`` below vocal p95)
    and drops brief bleed blips shorter than ``VAD_MIN_ISLAND_S`` before any
    pause bridging occurs.
    """
    db = _compute_frame_db(wav_16k)
    if len(wav_16k) // VAD_HOP == 0:
        return db, np.zeros(1, dtype=bool)
    loud = float(np.percentile(db, 95))
    if loud <= VAD_FLOOR_DBFS:
        return db, np.zeros(len(db), dtype=bool)
    thresh = max(loud - VAD_THRESHOLD_DB, VAD_FLOOR_DBFS)
    raw_mask = db > thresh
    return db, _filter_short_runs(raw_mask, VAD_MIN_ISLAND_FRAMES)


def find_voiced_regions(
    wav_16k: np.ndarray,
    mask: np.ndarray | None = None,
    frame_db: np.ndarray | None = None,
) -> list[tuple[float, float]]:
    """Detect voiced intervals ``[(start_s, end_s), ...]`` on a vocal stem.

    Requires each raw voiced island to span at least ``VAD_MIN_ISLAND_S``
    contiguously *before* bridging short pauses, and drops post-merge regions
    whose peak RMS sits far below the vocal p95 level (noise/bleed guard).
    """
    if len(wav_16k) == 0:
        return []
    if mask is None:
        frame_db, mask = compute_vad_mask(wav_16k)
    else:
        mask = _filter_short_runs(np.asarray(mask, dtype=bool), VAD_MIN_ISLAND_FRAMES)
        if frame_db is None:
            frame_db = _compute_frame_db(wav_16k)

    duration = len(wav_16k) / ASR_SR
    edges = np.flatnonzero(np.diff(np.concatenate(([0], mask.astype(np.int8), [0]))))
    raw: list[list[float]] = []
    for a, b in zip(edges[0::2], edges[1::2]):
        if b - a < VAD_MIN_ISLAND_FRAMES:
            continue
        s, e = float(a) * VAD_FRAME_S, float(b) * VAD_FRAME_S
        if raw and s - raw[-1][1] < VAD_MIN_SILENCE_S:
            raw[-1][1] = e
        else:
            raw.append([s, e])

    loud = float(np.percentile(frame_db, 95)) if frame_db.size > 0 else -120.0
    check_peak = loud > VAD_FLOOR_DBFS and frame_db.size > 0
    min_region_peak_db = max(loud - VAD_REGION_PEAK_DB, VAD_FLOOR_DBFS)

    out: list[tuple[float, float]] = []
    for s, e in raw:
        if e - s < VAD_MIN_REGION_S:
            continue
        if check_peak:
            fa = max(0, min(len(frame_db) - 1, int(math.floor(s / VAD_FRAME_S))))
            fb = max(fa + 1, min(len(frame_db), int(math.ceil(e / VAD_FRAME_S))))
            if float(np.max(frame_db[fa:fb])) < min_region_peak_db:
                continue
        ps, pe = max(0.0, s - VAD_PAD_S), min(duration, e + VAD_PAD_S)
        if out and ps <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], pe))
        else:
            out.append((ps, pe))
    return out


def pack_voiced_audio(
    wav_16k: np.ndarray,
    regions: list[tuple[float, float]] | None = None,
    *,
    gap_s: float = VAD_GAP_S,
) -> PackedAudio:
    """Concatenate voiced regions with short silence gaps and exact timestamp map."""
    duration = len(wav_16k) / ASR_SR
    if regions is None:
        regions = find_voiced_regions(wav_16k)
    if not regions:
        return PackedAudio(np.zeros(0, dtype=np.float32), [], [], duration)

    gap_samples = int(round(gap_s * ASR_SR))
    segments: list[np.ndarray] = []
    pieces: list[PackedPiece] = []
    cursor_samples = 0

    for idx, (s, e) in enumerate(regions):
        a = max(0, min(len(wav_16k), int(round(s * ASR_SR))))
        b = max(a, min(len(wav_16k), int(round(e * ASR_SR))))
        if b <= a:
            continue
        if idx > 0 and gap_samples > 0:
            segments.append(np.zeros(gap_samples, dtype=np.float32))
            cursor_samples += gap_samples
        seg = wav_16k[a:b]
        packed_start = cursor_samples / ASR_SR
        pieces.append(PackedPiece(a / ASR_SR, b / ASR_SR, packed_start))
        segments.append(seg)
        cursor_samples += len(seg)

    packed = np.concatenate(segments) if segments else np.zeros(0, dtype=np.float32)
    return PackedAudio(np.ascontiguousarray(packed, dtype=np.float32), pieces, regions, duration)


# ---------------------------------------------------------------------------
# Text normalization & LRCLIB reference lookup
# ---------------------------------------------------------------------------

_MMS_CHAR_FOLDS = str.maketrans(
    {
        "ß": "ss",
        "ẞ": "ss",
        "æ": "ae",
        "Æ": "ae",
        "œ": "oe",
        "Œ": "oe",
        "ø": "o",
        "Ø": "o",
        "ł": "l",
        "Ł": "l",
    }
)


def _cpu_has_bf16() -> bool:
    """True on Linux CPUs with native bf16 dot products (AVX512_BF16 / AMX)."""
    try:
        with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as handle:
            flags = next((line for line in handle if line.startswith("flags")), "")
    except OSError:
        return False
    return " avx512_bf16" in flags or " amx_bf16" in flags


def _normalize_text(text: str) -> str:
    folded = text.translate(_MMS_CHAR_FOLDS)
    decomposed = unicodedata.normalize("NFKD", folded.casefold())
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return " ".join(re.findall(r"[^\W_]+", stripped))


def _normalize_word(word: str) -> str:
    folded = word.translate(_MMS_CHAR_FOLDS)
    decomposed = unicodedata.normalize("NFKD", folded.casefold())
    return "".join(ch for ch in decomposed if ch.isalnum() and not unicodedata.combining(ch))


def _mark_parenthetical_words(words: list[str]) -> list[bool]:
    """Identify parenthetical ad-lib tokens inside ``(...)`` or ``[...]``.

    When a line mixes sung core words with parenthetical backing ad-libs such
    as ``"Wir sind 'ne Schande für die Menschheit (Oh, shit)"``, returns
    ``True`` for ``"(Oh,"`` and ``"shit)"`` so CTC aligns only the sung core
    and interpolates ad-lib timestamps smoothly. If an *entire* line consists
    of parenthetical text (e.g. a backing chorus line ``"(Ooh, yeah)"``), keeps
    all words active (returns all ``False``) so the line still aligns.
    """
    flags: list[bool] = []
    paren_depth = 0
    bracket_depth = 0
    has_core_alnum = False
    for w in words:
        word_core_alnum = False
        word_any_alnum = False
        for ch in w:
            if ch == "(":
                paren_depth += 1
            elif ch == ")":
                paren_depth = max(0, paren_depth - 1)
            elif ch == "[":
                bracket_depth += 1
            elif ch == "]":
                bracket_depth = max(0, bracket_depth - 1)
            elif ch.isalnum():
                word_any_alnum = True
                if paren_depth == 0 and bracket_depth == 0:
                    word_core_alnum = True
        if word_core_alnum:
            has_core_alnum = True
            flags.append(False)
        elif word_any_alnum:
            flags.append(True)
        else:
            # Pure punctuation token outside or inside parens
            flags.append(paren_depth > 0 or bracket_depth > 0)
    if not has_core_alnum:
        return [False] * len(words)
    return flags


def _mms_tokens(
    words: list[str],
    labels: dict[str, int],
) -> tuple[list[int], list[tuple[int, int] | None]]:
    """Map lyric words to MMS_FA ASCII token IDs with explicit German ``ß -> ss`` folding."""
    toks: list[int] = []
    rngs: list[tuple[int, int] | None] = []
    for w in words:
        folded = w.translate(_MMS_CHAR_FOLDS)
        norm = _normalize_word(folded)
        ids = [labels[ch] for ch in norm if ch in labels]
        if not ids:
            rngs.append(None)
            continue
        rngs.append((len(toks), len(toks) + len(ids)))
        toks.extend(ids)
    return toks, rngs


def _clean_title(title: str) -> str:
    t = re.sub(r"\s*[\(\[].*?[\)\]]", "", title)
    t = re.split(r"\s+-\s+", t)[0]
    return t.strip() or title


def _parse_synced_lrc(lrc: str) -> tuple[list[str], list[float]]:
    entries: list[tuple[float, str]] = []
    for raw in lrc.splitlines():
        stamps = _LRC_TS_RE.findall(raw)
        if not stamps:
            continue
        text = _LRC_TS_RE.sub("", raw).strip()
        if not text or re.fullmatch(r"\[.*\]", text):
            continue
        for mm, ss in stamps:
            ts = int(mm) * 60 + float(ss.replace(":", "."))
            entries.append((round(ts, 3), text))
    entries.sort(key=lambda item: item[0])
    return [t for _, t in entries], [ts for ts, _ in entries]


def _parse_plain_lyrics(plain: str) -> list[str]:
    lines: list[str] = []
    for raw in plain.splitlines():
        line = _LRC_TS_RE.sub("", raw).strip()
        if not line or re.fullmatch(r"\[.*\]", line):
            continue
        lines.append(line)
    return lines


def _identity_matches(
    item: dict[str, Any],
    *,
    artist: str,
    title: str,
    duration_sec: float | None,
) -> bool:
    actual_title = item.get("trackName")
    actual_artist = item.get("artistName")
    if not isinstance(actual_title, str) or not isinstance(actual_artist, str):
        return False

    norm_actual_t = _normalize_text(actual_title)
    norm_wanted_ts = {_normalize_text(title), _normalize_text(_clean_title(title))}
    title_ok = any(
        SequenceMatcher(None, norm_actual_t, wt).ratio() >= 0.85
        for wt in norm_wanted_ts
        if wt
    )
    if not title_ok:
        return False

    norm_actual_a = _normalize_text(actual_artist)
    primary_artist = re.split(r",|&|\bfeat\.?\b|\bft\.?\b", artist, flags=re.I)[0].strip()
    wanted_artists = {_normalize_text(artist), _normalize_text(primary_artist)}
    artist_ok = any(
        SequenceMatcher(None, norm_actual_a, wa).ratio() >= 0.80
        or (len(wa) >= 3 and (wa in norm_actual_a or norm_actual_a in wa))
        for wa in wanted_artists
        if wa
    )
    if not artist_ok:
        return False

    actual_dur = item.get("duration")
    if duration_sec and duration_sec > 0 and isinstance(actual_dur, (int, float)) and actual_dur > 0:
        tol = max(8.0, float(duration_sec) * 0.06)
        if abs(float(actual_dur) - float(duration_sec)) > tol:
            return False
    return True


def fetch_lrclib_reference(
    artist: str | None,
    title: str | None,
    *,
    album: str | None = None,
    duration_sec: float | None = None,
) -> ReferenceLyrics | None:
    """Fetch identity-verified reference lyrics (synced OR plain) from LRCLIB."""
    if not artist or not title or not artist.strip() or not title.strip():
        return None
    artist_clean = artist.strip()
    title_clean = title.strip()
    primary = re.split(r",|\bfeat\.?\b|\bft\.?\b", artist_clean, flags=re.I)[0].strip() or artist_clean
    titles = [title_clean]
    stripped = _clean_title(title_clean)
    if stripped != title_clean:
        titles.append(stripped)

    candidates: list[dict[str, Any]] = []
    for t_query in titles:
        params: dict[str, Any] = {"artist_name": primary, "track_name": t_query}
        if album and album.strip():
            params["album_name"] = album.strip()
        if duration_sec and duration_sec > 0:
            params["duration"] = int(round(duration_sec))
        try:
            resp = requests.get("https://lrclib.net/api/get", params=params, headers=_LRCLIB_UA, timeout=(3, 8))
            if resp.status_code == 200:
                payload = resp.json()
                if isinstance(payload, dict) and _identity_matches(
                    payload, artist=artist_clean, title=title_clean, duration_sec=duration_sec
                ):
                    candidates.append(payload)
        except (requests.RequestException, ValueError) as exc:
            log.warning("LRCLIB /api/get failed: %s", exc)

        if not candidates:
            try:
                resp = requests.get(
                    "https://lrclib.net/api/search",
                    params={"artist_name": primary, "track_name": t_query},
                    headers=_LRCLIB_UA,
                    timeout=(3, 8),
                )
                if resp.status_code == 200:
                    rows = resp.json()
                    if isinstance(rows, list):
                        for row in rows:
                            if isinstance(row, dict) and _identity_matches(
                                row, artist=artist_clean, title=title_clean, duration_sec=duration_sec
                            ):
                                candidates.append(row)
            except (requests.RequestException, ValueError) as exc:
                log.warning("LRCLIB /api/search failed: %s", exc)
        if candidates:
            break

    if not candidates:
        return None

    # Prefer synced candidates closest to song duration, then plain lyrics.
    def _rank(item: dict[str, Any]) -> tuple[int, float]:
        has_synced = 0 if (isinstance(item.get("syncedLyrics"), str) and item["syncedLyrics"].strip()) else 1
        dur_diff = abs(float(item.get("duration") or 0) - float(duration_sec or 0)) if duration_sec else 0.0
        return (has_synced, dur_diff)

    candidates.sort(key=_rank)
    for item in candidates:
        synced_raw = item.get("syncedLyrics")
        if isinstance(synced_raw, str) and synced_raw.strip():
            lines, times = _parse_synced_lrc(synced_raw)
            if lines:
                return ReferenceLyrics(source="lrclib", lines=lines, line_times=times, synced=True)
        plain_raw = item.get("plainLyrics")
        if isinstance(plain_raw, str) and plain_raw.strip():
            lines = _parse_plain_lyrics(plain_raw)
            if lines:
                return ReferenceLyrics(source="lrclib-plain", lines=lines, line_times=None, synced=False)
    return None


# ---------------------------------------------------------------------------
# LRC-Banded CTC Forced Alignment (prevents chorus-jumping!)
# ---------------------------------------------------------------------------

def _estimate_lrc_offset(line_times: list[float], regions: list[tuple[float, float]]) -> float:
    """Estimate global offset ``audio_time - lrc_time`` using voiced regions."""
    if not line_times or not regions:
        return 0.0
    # Match first line time against earliest substantial voiced onset, and check median proximity.
    first_lrc = line_times[0]
    first_voice = regions[0][0]
    raw_offset = first_voice - first_lrc
    # Only apply small/moderate offsets (e.g. intro difference between releases); clamp to ±8 s.
    if abs(raw_offset) <= 8.0:
        # Cross-check: how many LRC lines fall inside/near a voiced region with 0 vs raw_offset?
        def _hits(off: float) -> int:
            h = 0
            for lt in line_times:
                t = lt + off
                if any(s - 0.8 <= t <= e + 0.8 for s, e in regions):
                    h += 1
            return h

        return raw_offset if _hits(raw_offset) > _hits(0.0) + 1 else 0.0
    return 0.0


def banded_ctc_align(
    logp: np.ndarray,
    tokens: list[int],
    blank: int,
    token_bands: list[tuple[int, int]] | None = None,
    *,
    voiced_frames: np.ndarray | None = None,
    star_speech_penalty: float = STAR_SPEECH_PENALTY,
    star_voiced_penalty: float = STAR_VOICED_PENALTY,
) -> list[tuple[int, int, float]] | None:
    """Viterbi CTC alignment with optional per-token frame bands ``[(lo, hi), ...]``.

    When ``token_bands`` is provided (derived from synced LRC or ASR-anchored
    line timestamps), each character token can ONLY be entered or held inside
    its band, mathematically eliminating chorus-jumping on repetitive songs.

    ``STAR`` wildcard transitions are penalized on active speech / voiced frames
    so Viterbi cannot skip entire sung lines for free and cram characters at
    1 frame/char into a noise gap.

    Returns ``[(start_frame, end_frame_excl, mean_prob), ...]`` per token, or
    ``None`` when no valid path exists.
    """
    logp = np.asarray(logp, dtype=np.float32)
    toks = np.asarray(tokens, dtype=np.int64)
    T, _C = logp.shape
    N = len(toks)
    if N == 0 or N > T:
        return None

    NEG = np.float32(-1e30)
    is_star = toks == STAR
    safe = np.where(is_star, 0, toks)
    blank_lp = logp[:, blank]

    p_blank = np.exp(np.clip(blank_lp, -20.0, 0.0))
    p_speech = np.clip(1.0 - p_blank, 0.0, 1.0)
    star_row = (logp.max(axis=1) - np.float32(star_speech_penalty) * p_speech).astype(np.float32)
    if voiced_frames is not None and star_voiced_penalty > 0.0:
        vf = np.asarray(voiced_frames, dtype=np.float32)
        if vf.shape == (T,):
            star_row = star_row - np.float32(star_voiced_penalty) * vf

    if token_bands is not None:
        band_lo = np.array([max(0, lo) for lo, _ in token_bands], dtype=np.int32)
        band_hi = np.array([min(T, hi) for _, hi in token_bands], dtype=np.int32)
        # Ensure monotonicity of bands so a valid path is always feasible.
        for j in range(1, N):
            if band_lo[j] < band_lo[j - 1]:
                band_lo[j] = band_lo[j - 1]
        for j in range(N - 2, -1, -1):
            if band_hi[j] > band_hi[j + 1]:
                band_hi[j] = band_hi[j + 1]
    else:
        band_lo = None
        band_hi = None

    dp = np.full(N, NEG, dtype=np.float32)
    advanced = np.zeros((T, N), dtype=bool)
    pre = np.float32(blank_lp[0])
    emit0 = star_row[0] if is_star[0] else logp[0, safe[0]]
    if band_lo is None or (band_lo[0] <= 0 < band_hi[0]):
        dp[0] = emit0
        advanced[0, 0] = True

    for t in range(1, T):
        row = logp[t]
        emit = np.where(is_star, star_row[t], row[safe])
        hold_emit = np.where(is_star, star_row[t], np.maximum(emit, blank_lp[t]))
        hold = dp + hold_emit
        prev = np.empty_like(dp)
        prev[0] = pre
        prev[1:] = dp[:-1]
        enter = prev + emit
        take = enter > hold
        new_dp = np.where(take, enter, hold)
        if band_lo is not None:
            allowed = (t >= band_lo) & (t < band_hi)
            new_dp = np.where(allowed, new_dp, NEG)
            take = take & allowed
        dp = new_dp
        advanced[t] = take
        pre = pre + blank_lp[t]

    if dp[-1] <= NEG / 2:
        return None

    starts = np.empty(N, dtype=np.int64)
    ends = np.empty(N, dtype=np.int64)
    j = N - 1
    ends[j] = T
    t = T - 1
    while j >= 0:
        while t > 0 and not advanced[t, j]:
            t -= 1
        starts[j] = t
        if j > 0:
            ends[j - 1] = t
        j -= 1
        t -= 1
        if t < 0 and j >= 0:
            return None

    spans: list[tuple[int, int, float]] = []
    for j in range(N):
        s, e = int(starts[j]), int(ends[j])
        seg = logp[s:e]
        if seg.shape[0] == 0:
            spans.append((s, e, 0.0))
            continue
        if is_star[j]:
            path = seg.max(axis=1)
        else:
            path = np.maximum(seg[:, safe[j]], seg[:, blank])
            path[0] = seg[0, safe[j]]
        spans.append((s, e, float(np.exp(path).mean())))
    return spans


def _compute_mms_fa_emissions(
    wav_16k: np.ndarray,
    regions: list[tuple[float, float]],
    *,
    threads: int = 8,
    chunk_s: float = MMS_CHUNK_S,
    context_s: float = MMS_CONTEXT_S,
) -> tuple[np.ndarray, float, int, dict[str, int]] | None:
    """Compute song-level ``MMS_FA`` log-probabilities over voiced regions.

    Processes long voiced regions in ``chunk_s`` (30 s) core windows padded with
    ``context_s`` (1.0 s) on both sides before invoking ``fa_model``, then drops
    context frames before writing into the output matrix so words straddling
    30 s / 60 s / 90 s chunk boundaries are never severed.
    """
    import torch
    import torchaudio

    if not hasattr(torchaudio.pipelines, "MMS_FA"):
        return None

    duration = len(wav_16k) / ASR_SR
    bundle = torchaudio.pipelines.MMS_FA
    torch.set_num_threads(int(threads))
    # with_star=False returns 28-class log-probs matching get_dict(star=None);
    # the default with_star=True appends a 29th 0.0 column that halves every
    # probability after log_softmax!
    fa_model = bundle.get_model(with_star=False)
    fa_model.eval()
    labels = bundle.get_dict(star=None)
    blank_id = int(labels.get("-", 0))

    total_frames = int(math.ceil(duration / 0.02)) + 1
    merged: list[list[float]] = []
    for s, e in regions:
        ps = max(0.0, s - MMS_REGION_MARGIN_S)
        pe = min(duration, e + MMS_REGION_MARGIN_S)
        if merged and ps - merged[-1][1] < 2.0:
            merged[-1][1] = max(merged[-1][1], pe)
        else:
            merged.append([ps, pe])

    out_logp: np.ndarray | None = None
    use_bf16 = _cpu_has_bf16()
    core_win = max(1600, int(round(chunk_s * ASR_SR)))
    ctx_samples = max(0, int(round(context_s * ASR_SR)))
    min_tail = int(round(2.0 * ASR_SR))

    with torch.inference_mode():
        for s, e in merged:
            a = max(0, min(len(wav_16k), int(round(s * ASR_SR))))
            b = max(a, min(len(wav_16k), int(round(e * ASR_SR))))
            if b - a < 400:
                continue
            core_start = a
            while core_start < b:
                core_end = min(b, core_start + core_win)
                if 0 < b - core_end < min_tail:
                    core_end = b
                if core_end - core_start < 400:
                    break
                in_start = max(0, core_start - ctx_samples)
                in_end = min(len(wav_16k), core_end + ctx_samples)
                sub = wav_16k[in_start:in_end]
                if len(sub) < 400:
                    break
                t_sub = torch.from_numpy(sub).unsqueeze(0)
                if use_bf16:
                    with torch.autocast("cpu", dtype=torch.bfloat16):
                        em_t, _ = fa_model(t_sub)
                else:
                    em_t, _ = fa_model(t_sub)
                if em_t.shape[-1] != len(labels):
                    raise RuntimeError(
                        f"MMS_FA emission class count {em_t.shape[-1]} != vocab size {len(labels)}"
                    )
                lp = torch.log_softmax(em_t.float(), dim=-1)[0].numpy()
                if out_logp is None:
                    out_logp = np.full((total_frames, lp.shape[1]), -1e4, dtype=np.float32)
                    out_logp[:, blank_id] = 0.0

                in_start_s = in_start / ASR_SR
                in_dur_s = len(sub) / ASR_SR
                sub_fs = in_dur_s / max(1, len(lp))
                core_start_s = core_start / ASR_SR
                core_end_s = core_end / ASR_SR
                f0 = max(0, int(round(core_start_s / 0.02)))
                f1 = min(total_frames, int(round(core_end_s / 0.02)))
                if f1 > f0:
                    idx = np.clip(
                        np.round((np.arange(f0, f1) * 0.02 - in_start_s) / sub_fs).astype(int),
                        0,
                        len(lp) - 1,
                    )
                    out_logp[f0:f1] = lp[idx]
                core_start = core_end

    if out_logp is None:
        return None
    return out_logp, 0.02, blank_id, labels


def _evaluate_ctc_gate(
    lines_words: list[list[dict[str, Any]]],
    mask: np.ndarray,
    *,
    ref_line_times: list[float | None] | None = None,
) -> tuple[bool, dict[str, Any]]:
    """Strict global + per-line sanity gate for CTC forced alignment.

    Catches both song-level failures and localized catastrophes (1-frame/char
    collapsed lines, runs of low-confidence lines, or synced LRC/anchor drift).
    """
    flat = [w for ws in lines_words for w in ws]
    scores = [float(w["score"]) for w in flat if w.get("score") is not None]
    if not flat or not scores:
        return False, {"reason": "empty"}

    arr_scores = np.asarray(scores, dtype=np.float64)
    mean_score = float(arr_scores.mean())
    low_frac = float((arr_scores < 0.25).mean())

    voiced_time = word_time = 0.0
    covered = np.zeros(len(mask), dtype=bool)
    for w in flat:
        if w.get("parenthetical"):
            continue
        a = max(0, int(w["t"] / VAD_FRAME_S))
        b = min(len(mask), max(a + 1, int(math.ceil(w["end"] / VAD_FRAME_S))))
        seg = mask[a:b]
        voiced_time += float(seg.sum())
        word_time += float(seg.size)
    for ws in lines_words:
        if ws:
            a = max(0, int(ws[0]["t"] / VAD_FRAME_S))
            b = min(len(mask), int(math.ceil(ws[-1]["end"] / VAD_FRAME_S)))
            covered[a:b] = True

    voiced_frac = voiced_time / word_time if word_time > 0 else 0.0
    total_voiced = float(mask.sum()) or 1.0
    unaligned_voiced = float((mask & ~covered).sum()) / total_voiced

    # Per-line collapse & local confidence inspection.
    multi_word_lines = 0
    collapsed_lines = 0
    severe_collapsed_lines = 0
    line_scores: list[float] = []
    consec_low = 0
    max_consec_low = 0

    for ws in lines_words:
        core_ws = [w for w in ws if w.get("score") is not None]
        if not core_ws:
            continue
        l_score = float(np.mean([float(w["score"]) for w in core_ws]))
        line_scores.append(l_score)
        if l_score < 0.35:
            consec_low += 1
            if consec_low > max_consec_low:
                max_consec_low = consec_low
        else:
            consec_low = 0

        if len(core_ws) >= 4:
            multi_word_lines += 1
            line_dur = max(0.0, float(core_ws[-1]["end"]) - float(core_ws[0]["t"]))
            sec_per_word = line_dur / len(core_ws)
            total_chars = sum(len(_normalize_word(str(w["text"]))) for w in core_ws)
            sec_per_char = line_dur / max(1, total_chars)
            is_collapsed = sec_per_word < 0.14 or (
                total_chars >= 12
                and sec_per_char < 0.045
                and (sec_per_char < 0.038 or sec_per_word < 0.18 or l_score < 0.60)
            )
            is_severe = (total_chars >= 12 and sec_per_char < 0.032) or (
                sec_per_word < 0.12 and l_score < 0.50
            )
            if is_collapsed:
                collapsed_lines += 1
            if is_severe:
                severe_collapsed_lines += 1

    bad_score_lines = sum(1 for sc in line_scores if sc < 0.30)
    bad_score_frac = bad_score_lines / max(1, len(line_scores))
    collapse_frac = collapsed_lines / max(1, multi_word_lines)

    collapse_failed = (
        severe_collapsed_lines >= 1
        or collapsed_lines >= 2
        or (0 < multi_word_lines <= 10 and collapsed_lines >= 1)
        or (multi_word_lines > 0 and collapse_frac > 0.06)
    )
    local_score_failed = (
        bad_score_frac > 0.08
        or (len(line_scores) >= 10 and bad_score_lines >= 4)
        or (len(line_scores) >= 4 and max_consec_low >= 3)
    )

    lrc_med_dev = 0.0
    lrc_p90_dev = 0.0
    lrc_within_2s = 1.0
    lrc_wild_frac = 0.0
    lrc_failed = False
    if ref_line_times:
        pairs = [
            (ws[0]["t"], lt)
            for ws, lt in zip(lines_words, ref_line_times)
            if ws and lt is not None
        ]
        if len(pairs) >= 3:
            diffs = np.array([a - b for a, b in pairs], dtype=np.float64)
            med_off = float(np.median(diffs))
            dev = np.abs(diffs - med_off)
            lrc_med_dev = float(np.median(dev))
            lrc_p90_dev = float(np.percentile(dev, 90))
            lrc_within_2s = float((dev <= 2.0).mean())
            lrc_wild_frac = float((dev > 3.0).mean())
            if (
                lrc_med_dev > 1.2
                or lrc_within_2s < 0.80
                or lrc_p90_dev > 3.0
                or lrc_wild_frac > 0.10
            ):
                lrc_failed = True

    passed = (
        mean_score >= 0.55
        and low_frac <= 0.18
        and voiced_frac >= 0.70
        and unaligned_voiced <= 0.42
        and not collapse_failed
        and not local_score_failed
        and not lrc_failed
    )
    metrics = {
        "mean_score": mean_score,
        "low_frac": low_frac,
        "voiced_frac": voiced_frac,
        "unaligned_voiced": unaligned_voiced,
        "collapsed_lines": collapsed_lines,
        "severe_collapsed_lines": severe_collapsed_lines,
        "bad_score_lines": bad_score_lines,
        "max_consec_low": max_consec_low,
        "lrc_med_dev": lrc_med_dev,
        "lrc_p90_dev": lrc_p90_dev,
        "lrc_wild_frac": lrc_wild_frac,
    }
    return passed, metrics


def _build_line_bands(
    line_words: list[list[str]],
    line_tok_counts: list[int],
    line_times: list[float | None],
    *,
    line_ends: list[float | None] | None,
    lrc_offset: float,
    frame_s: float,
    total_frames: int,
    duration: float,
    band_slack_s: float,
) -> list[tuple[int, int]]:
    """Construct per-token frame bands ``[(lo, hi), ...]`` including ``STAR`` separators.

    Entries in ``line_times`` may be ``None`` for lines that had no direct ASR
    match (e.g. a skipped repeated chorus); those lines inherit the full gap
    between their nearest surrounding matched anchors so CTC can align them
    freely without bogus interpolated constraints.
    """
    bands: list[tuple[int, int]] = [(0, total_frames)]
    n_lines = len(line_words)

    def _prev_anchor_time(idx: int) -> float:
        for k in range(idx - 1, -1, -1):
            lt = line_times[k]
            if lt is not None:
                return lt + lrc_offset
        return 0.0

    def _next_anchor_time(idx: int) -> float:
        for k in range(idx + 1, n_lines):
            lt = line_times[k]
            if lt is not None:
                return lt + lrc_offset
        return duration

    for idx, (words, n_toks) in enumerate(zip(line_words, line_tok_counts)):
        raw_lt = line_times[idx]
        next_start = _next_anchor_time(idx)
        if raw_lt is None:
            lt_start = _prev_anchor_time(idx)
            lt_end = max(next_start, lt_start + 1.5)
        else:
            lt_start = raw_lt + lrc_offset
            raw_end = line_ends[idx] if (line_ends is not None and idx < len(line_ends)) else None
            if raw_end is not None:
                lt_end = max(raw_end + lrc_offset, lt_start + 1.5)
            else:
                # Cap a single line's token band so a 25 s instrumental break after a short line
                # stays inside the trailing STAR token instead of bloating the line band.
                max_line_span = max(10.0, 1.0 * max(1, len(words)))
                lt_end = max(min(next_start, lt_start + max_line_span), lt_start + 1.8)
        lo_f = max(0, int(math.floor((lt_start - band_slack_s) / frame_s)))
        hi_f = min(total_frames, int(math.ceil((lt_end + band_slack_s) / frame_s)))
        bands.extend([(lo_f, max(lo_f + 1, hi_f))] * n_toks)
        # STAR between line idx and line idx+1 spans from this line's start to next matched line + slack.
        next_hi = (
            min(total_frames, int(math.ceil((next_start + band_slack_s) / frame_s)))
            if idx + 1 < n_lines
            else total_frames
        )
        bands.append((lo_f, max(lo_f + 1, next_hi)))
    bands[-1] = (bands[-1][0], total_frames)
    return bands


def _try_ctc_reference_alignment(
    wav_16k: np.ndarray,
    mask: np.ndarray,
    regions: list[tuple[float, float]],
    ref: ReferenceLyrics,
    *,
    threads: int = 8,
    band_slack_s: float = LRC_BAND_SLACK_S,
    anchor_times: list[float | None] | None = None,
    anchor_ends: list[float | None] | None = None,
) -> dict[str, Any] | None:
    """Attempt LRC-banded CTC forced alignment using ``turbo_lyrics`` or ``torchaudio.pipelines.MMS_FA``.

    Supports synced LRCLIB timestamps (``ref.line_times``) AND ASR-derived
    pseudo-LRC anchors (``anchor_times`` / ``anchor_ends`` for ``lrclib-plain``).
    Returns a finalized ``lyrics.json`` dict if a CTC aligner is installed AND
    the aligned output passes the strict global + per-line quality gate; returns
    ``None`` otherwise so the caller proceeds to vocal-stem ASR.
    """
    duration = len(wav_16k) / ASR_SR
    emissions_logp: np.ndarray | None = None
    frame_s: float = 0.02
    blank_id: int = 0
    tokens_for_words: Callable[[list[str]], tuple[list[int], list[tuple[int, int] | None]]] | None = None

    # Option A: turbo_lyrics (HomeBox MelodAI-tested wav2vec2 aligners)
    try:
        from turbo_lyrics import Aligner, detect_text_language

        lang = detect_text_language(ref.lines)
        aligner = Aligner(threads=threads, precision="auto")
        if aligner.supports(lang):
            model = aligner.model(lang)
            em = model.song_emissions(wav_16k, regions)
            emissions_logp = em.logp
            frame_s = em.frame_s
            blank_id = model.blank
            tokens_for_words = model.tokens_for
    except ImportError:
        pass
    except Exception as exc:
        log.warning("turbo_lyrics CTC aligner unavailable (%s); trying torchaudio MMS_FA", exc)

    # Option B: torchaudio.pipelines.MMS_FA (already ships inside LoggeRythm Docker!)
    if emissions_logp is None:
        try:
            mms_res = _compute_mms_fa_emissions(wav_16k, regions, threads=threads)
            if mms_res is not None:
                emissions_logp, frame_s, blank_id, labels = mms_res
                tokens_for_words = lambda ws, _lbl=labels: _mms_tokens(ws, _lbl)  # noqa: E731
        except ImportError:
            pass
        except Exception as exc:
            log.warning("torchaudio MMS_FA aligner failed (%s); falling back to vocal ASR", exc)

    if emissions_logp is None or tokens_for_words is None:
        return None

    T = emissions_logp.shape[0]
    if len(mask) > 0:
        v_idx = np.clip(np.floor(np.arange(T) * frame_s / VAD_FRAME_S).astype(int), 0, len(mask) - 1)
        voiced_frames = mask[v_idx]
    else:
        voiced_frames = np.zeros(T, dtype=bool)

    line_words = [[w for w in line.split() if w.strip()] for line in ref.lines]
    line_paren_flags = [_mark_parenthetical_words(ws) for ws in line_words]
    tokens: list[int] = [STAR]
    ranges: list[list[tuple[int, int] | None]] = []
    line_tok_counts: list[int] = []

    for words, pflags in zip(line_words, line_paren_flags):
        core_indices = [i for i, is_p in enumerate(pflags) if not is_p]
        core_words = [words[i] for i in core_indices]
        toks, core_rng = tokens_for_words(core_words) if core_words else ([], [])
        base = len(tokens)
        full_rng: list[tuple[int, int] | None] = [None] * len(words)
        for orig_i, r in zip(core_indices, core_rng):
            if r is not None:
                full_rng[orig_i] = (r[0] + base, r[1] + base)
        ranges.append(full_rng)
        tokens.extend(toks)
        line_tok_counts.append(len(toks))
        tokens.append(STAR)

    # Determine banding reference: synced LRCLIB times or ASR pseudo-LRC anchors.
    active_line_times: list[float | None] | None = None
    active_line_ends: list[float | None] | None = None
    lrc_offset = 0.0
    if ref.line_times and len(ref.line_times) == len(line_words):
        active_line_times = list(ref.line_times)
        lrc_offset = _estimate_lrc_offset(ref.line_times, regions)
    elif anchor_times and len(anchor_times) == len(line_words) and any(t is not None for t in anchor_times):
        active_line_times = list(anchor_times)
        active_line_ends = list(anchor_ends) if (anchor_ends and len(anchor_ends) == len(line_words)) else None
        lrc_offset = 0.0

    spans: list[tuple[int, int, float]] | None = None
    if active_line_times is not None:
        slacks = [band_slack_s]
        if band_slack_s < LRC_BAND_RETRY_SLACK_S:
            slacks.append(LRC_BAND_RETRY_SLACK_S)
        for slack in slacks:
            bands = _build_line_bands(
                line_words,
                line_tok_counts,
                active_line_times,
                line_ends=active_line_ends,
                lrc_offset=lrc_offset,
                frame_s=frame_s,
                total_frames=T,
                duration=duration,
                band_slack_s=slack,
            )
            spans = banded_ctc_align(
                emissions_logp,
                tokens,
                blank_id,
                token_bands=bands,
                voiced_frames=voiced_frames,
            )
            if spans is not None:
                break
        if spans is None:
            # Final unconstrained attempt (still gated by strict per-line LRC deviation checks).
            spans = banded_ctc_align(
                emissions_logp,
                tokens,
                blank_id,
                token_bands=None,
                voiced_frames=voiced_frames,
            )
    else:
        spans = banded_ctc_align(
            emissions_logp,
            tokens,
            blank_id,
            token_bands=None,
            voiced_frames=voiced_frames,
        )

    if spans is None:
        return None

    # Build aligned word structures + quality gate metrics.
    lines_words: list[list[dict[str, Any]]] = []
    for li, (words, rng, pflags) in enumerate(zip(line_words, ranges, line_paren_flags)):
        ws: list[dict[str, Any]] = []
        for w, r, is_p in zip(words, rng, pflags):
            if r is None:
                ws.append({"text": w, "t": None, "end": None, "score": None, "parenthetical": is_p, "_line": li})
            else:
                sp = spans[r[0] : r[1]]
                s_t = sp[0][0] * frame_s
                e_t = sp[-1][1] * frame_s
                sc = float(np.mean([x[2] for x in sp]))
                ws.append({"text": w, "t": s_t, "end": e_t, "score": sc, "parenthetical": False, "_line": li})
        lines_words.append(ws)

    flat = [w for ws in lines_words for w in ws]
    if not flat or not any(w.get("score") is not None for w in flat):
        return None

    # First trim/clamp aligned core words so interpolated parentheticals sit cleanly
    # against real vocal boundaries (not trailing blank tails).
    aligned_only = [w for w in flat if w["t"] is not None]
    _trim_and_clamp_words(aligned_only, mask, duration)
    _fill_missing_words_structured(lines_words, 0.0, duration)
    _trim_and_clamp_words(flat, mask, duration)

    passed, metrics = _evaluate_ctc_gate(lines_words, mask, ref_line_times=active_line_times)
    if not passed:
        log.info(
            "CTC reference gate rejected (mean=%.3f low=%.3f voiced=%.3f unaligned=%.3f "
            "collapsed=%d/%d bad_lines=%d consec_low=%d lrc_p90=%.2fs lrc_wild=%.2f)",
            metrics.get("mean_score", 0.0),
            metrics.get("low_frac", 1.0),
            metrics.get("voiced_frac", 0.0),
            metrics.get("unaligned_voiced", 1.0),
            metrics.get("collapsed_lines", 0),
            metrics.get("severe_collapsed_lines", 0),
            metrics.get("bad_score_lines", 0),
            metrics.get("max_consec_low", 0),
            metrics.get("lrc_p90_dev", 0.0),
            metrics.get("lrc_wild_frac", 0.0),
        )
        return None

    out_lines: list[dict[str, Any]] = []
    for raw_line, ws in zip(ref.lines, lines_words):
        if not ws:
            continue
        clean_words = [
            {"t": round(w["t"], 3), "end": round(w["end"], 3), "text": w["text"]}
            for w in ws
        ]
        out_lines.append({"t": clean_words[0]["t"], "text": raw_line, "words": clean_words})

    return {
        "lines": out_lines,
        "synced": True,
        "source": "karaoke-ref-aligned",
        "ai_generated": False,
        "word_alignment": {"aligned_lines": len(out_lines), "text_lines": len(out_lines)},
    }


# ---------------------------------------------------------------------------
# Vocal-stem ASR backends (Groq -> faster-whisper -> openai-whisper)
# ---------------------------------------------------------------------------

def _encode_packed_mp3_bytes(audio_16k: np.ndarray, bitrate: str = "64k") -> bytes:
    """Encode 16 kHz mono float32 packed vocals to compact MP3 in memory via ffmpeg."""
    pcm = np.ascontiguousarray(audio_16k, dtype=np.float32).tobytes()
    proc = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-f",
            "f32le",
            "-ar",
            str(ASR_SR),
            "-ac",
            "1",
            "-i",
            "pipe:0",
            "-vn",
            "-b:a",
            bitrate,
            "-f",
            "mp3",
            "pipe:1",
        ],
        input=pcm,
        capture_output=True,
        timeout=120,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        err = proc.stderr.decode(errors="replace").strip()[-300:]
        raise KaraokeTranscriptionError(f"ffmpeg failed to encode packed vocals for ASR: {err}")
    return proc.stdout


def _sanitize_asr_words(
    raw_words: list[dict[str, Any]],
    *,
    max_dur: float | None = None,
) -> list[dict[str, Any]]:
    """Sanitize non-monotonic chunk-boundary ASR timestamps without scrambling word order.

    Groq/Whisper server-side chunking occasionally emits either:
    - an isolated forward/backward timestamp spike (e.g. ``83.94 -> 76.84 -> 84.30``), or
    - a multi-word backward chunk-overlap rewind repeating already-emitted words.

    Uses O(N log N) Longest Non-Decreasing Subsequence (LNDS) to keep the monotonic
    core intact, drops verified backward duplicate rewinds, and smoothly interpolates
    glitched timestamps between their surrounding anchor words in spoken order.
    """
    words: list[dict[str, Any]] = []
    for rw in raw_words:
        text = str(rw.get("text") or rw.get("word") or "").strip()
        if not text:
            continue
        t = float(rw.get("t", rw.get("start", 0.0)))
        e = float(rw.get("end", t + 0.05))
        if not math.isfinite(t):
            t = 0.0
        if not math.isfinite(e):
            e = t + 0.05
        t = max(0.0, t)
        if max_dur is not None:
            t = min(max_dur, t)
        e = max(t + 0.02, e)
        if e - t > ASR_MAX_WORD_DUR_S:
            # Cap abnormally stretched single ASR words (e.g. Whisper swallowing a skipped
            # repeated chorus into the previous word's tail).
            cap = min(1.5, max(0.40, 0.14 * len(text)))
            e = min(e, t + cap)
        if max_dur is not None:
            e = min(max_dur, e)
        words.append({"text": text, "t": t, "end": max(t + 0.02, e) if max_dur is None else e})

    n = len(words)
    if n <= 1:
        return words

    # Smooth tiny <= 0.25 s micro-jitter between immediate neighbors.
    for i in range(1, n):
        diff = words[i - 1]["t"] - words[i]["t"]
        if 0.0 < diff <= 0.25:
            words[i]["t"] = words[i - 1]["t"]
            if words[i]["end"] < words[i]["t"] + 0.02:
                words[i]["end"] = words[i]["t"] + 0.02

    # Fast path: already monotonically non-decreasing.
    if all(words[i]["t"] >= words[i - 1]["t"] for i in range(1, n)):
        return words

    # Longest Non-Decreasing Subsequence (LNDS) in O(N log N).
    tails_val: list[float] = []
    tails_idx: list[int] = []
    parent = [-1] * n
    for i, w in enumerate(words):
        tv = w["t"]
        pos = bisect.bisect_right(tails_val, tv)
        if pos > 0:
            parent[i] = tails_idx[pos - 1]
        if pos == len(tails_val):
            tails_val.append(tv)
            tails_idx.append(i)
        else:
            tails_val[pos] = tv
            tails_idx[pos] = i

    keep = [False] * n
    cur = tails_idx[-1]
    while cur != -1:
        keep[cur] = True
        cur = parent[cur]

    drop = [False] * n
    i = 0
    while i < n:
        if keep[i]:
            i += 1
            continue
        j = i
        while j < n and not keep[j]:
            j += 1
        prev_lis = i - 1 if i > 0 and keep[i - 1] else None
        is_dup_rewind = False
        if prev_lis is not None:
            run_ts = [words[k]["t"] for k in range(i, j)]
            mean_t = sum(run_ts) / len(run_ts)
            if mean_t < words[prev_lis]["t"] - 1.5:
                run_norms = [_normalize_word(words[k]["text"]) for k in range(i, j)]
                run_norms = [rn for rn in run_norms if rn]
                if len(run_norms) >= 2 or (len(run_norms) == 1 and len(run_norms[0]) >= 6):
                    lo_t = min(run_ts) - 2.0
                    hi_t = max(run_ts) + 2.0
                    prior_norms = {
                        _normalize_word(words[m]["text"])
                        for m in range(i)
                        if keep[m] and lo_t <= words[m]["t"] <= hi_t
                    }
                    hits = sum(1 for rn in run_norms if rn in prior_norms)
                    if hits / len(run_norms) >= 0.50:
                        is_dup_rewind = True
        if is_dup_rewind:
            for k in range(i, j):
                drop[k] = True
        else:
            for k in range(i, j):
                words[k]["t"] = None
                words[k]["end"] = None
        i = j

    cleaned = [w for k, w in enumerate(words) if not drop[k]]
    if not cleaned:
        return []

    end_bound = max_dur if max_dur is not None else max(
        (w["end"] for w in cleaned if w["end"] is not None), default=1.0
    )
    _fill_missing_words(cleaned, 0.0, end_bound)

    prev_t = 0.0
    for w in cleaned:
        t = max(prev_t, float(w["t"]))
        e = max(t + 0.02, float(w["end"]))
        if e - t > ASR_MAX_WORD_DUR_S:
            cap = min(1.5, max(0.40, 0.14 * len(w["text"])))
            e = min(e, t + cap)
        if max_dur is not None:
            t = min(max_dur, t)
            e = min(max_dur, max(t + 0.02, e) if max_dur >= t + 0.02 else max_dur)
        w["t"] = t
        w["end"] = e
        prev_t = t
    return cleaned


def _transcribe_groq_packed(packed: PackedAudio) -> list[dict[str, Any]]:
    """Transcribe VAD-packed isolated vocals via Groq Whisper API."""
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    model = os.getenv("GROQ_TRANSCRIPTION_MODEL", "whisper-large-v3").strip() or "whisper-large-v3"
    if not api_key:
        raise KaraokeTranscriptionError("GROQ_API_KEY is not configured.")

    mp3_bytes = _encode_packed_mp3_bytes(packed.audio_16k, bitrate="64k")
    if len(mp3_bytes) > _GROQ_MAX_BYTES:
        mp3_bytes = _encode_packed_mp3_bytes(packed.audio_16k, bitrate="32k")
    if len(mp3_bytes) > _GROQ_MAX_BYTES:
        raise KaraokeTranscriptionError(
            f"Packed vocal audio ({len(mp3_bytes)} bytes) exceeds Groq 24 MB upload limit."
        )

    try:
        resp = requests.post(
            _GROQ_URL,
            headers={"Authorization": f"Bearer {api_key}"},
            data={
                "model": model,
                "response_format": "verbose_json",
                "timestamp_granularities[]": "word",
                "temperature": "0",
            },
            files={"file": ("vocals_packed.mp3", mp3_bytes, "audio/mpeg")},
            timeout=90,
        )
        resp.raise_for_status()
        payload = resp.json()
    except (requests.RequestException, ValueError) as exc:
        raise KaraokeTranscriptionError(f"Groq vocal-stem transcription failed: {exc}") from exc

    raw_words = payload.get("words") if isinstance(payload, dict) else None
    if not isinstance(raw_words, list):
        raise KaraokeTranscriptionError("Groq verbose_json response missing 'words' list.")

    packed_words = _sanitize_asr_words(
        [rw for rw in raw_words if isinstance(rw, dict)],
        max_dur=packed.packed_duration_s,
    )
    words: list[dict[str, Any]] = []
    for pw in packed_words:
        orig_s, orig_e = packed.map_word(pw["t"], pw["end"])
        words.append({"text": pw["text"], "t": orig_s, "end": orig_e})
    return _sanitize_asr_words(words, max_dur=packed.duration_s)


def _transcribe_faster_whisper_packed(packed: PackedAudio, *, threads: int = 8) -> list[dict[str, Any]]:
    """Transcribe VAD-packed isolated vocals locally via faster-whisper."""
    from faster_whisper import WhisperModel

    model_name = os.getenv("KARAOKE_WHISPER_MODEL", "large-v3-turbo").strip() or "large-v3-turbo"
    compute_type = os.getenv("KARAOKE_WHISPER_COMPUTE_TYPE", "int8").strip() or "int8"
    model = WhisperModel(model_name, device="cpu", compute_type=compute_type, cpu_threads=int(threads))
    segments, _info = model.transcribe(
        packed.audio_16k,
        beam_size=1,
        temperature=0.0,
        word_timestamps=True,
        vad_filter=False,
        condition_on_previous_text=False,
    )
    raw_packed: list[dict[str, Any]] = []
    for seg in segments:
        seg_text = (seg.text or "").strip().lower()
        if any(h in seg_text for h in _HALLUCINATION_SUBSTRINGS):
            continue
        for w in seg.words or []:
            text = (w.word or "").strip()
            if not text:
                continue
            raw_packed.append({"text": text, "t": float(w.start), "end": float(w.end)})
    packed_words = _sanitize_asr_words(raw_packed, max_dur=packed.packed_duration_s)
    words: list[dict[str, Any]] = []
    for pw in packed_words:
        orig_s, orig_e = packed.map_word(pw["t"], pw["end"])
        words.append({"text": pw["text"], "t": orig_s, "end": orig_e})
    return _sanitize_asr_words(words, max_dur=packed.duration_s)


def _transcribe_openai_whisper_packed(packed: PackedAudio) -> list[dict[str, Any]]:
    """Transcribe VAD-packed isolated vocals locally via openai-whisper."""
    import whisper

    # Prefer cached local model or configurable KARAOKE_WHISPER_MODEL (default "base" or "tiny" if already cached).
    env_model = os.getenv("KARAOKE_WHISPER_MODEL", "").strip()
    if env_model:
        model_name = env_model
    else:
        cache_dir = os.path.expanduser("~/.cache/whisper")
        if os.path.isfile(os.path.join(cache_dir, "small.pt")):
            model_name = "small"
        elif os.path.isfile(os.path.join(cache_dir, "base.pt")):
            model_name = "base"
        else:
            # base (~140 MB) offers dramatically better sung-lyric accuracy than tiny while staying fast on CPU.
            model_name = "base"

    model = whisper.load_model(model_name, device="cpu")
    result = model.transcribe(
        packed.audio_16k,
        word_timestamps=True,
        condition_on_previous_text=False,
        temperature=0.0,
        fp16=False,
        verbose=False,
    )
    raw_packed: list[dict[str, Any]] = []
    for seg in result.get("segments") or []:
        seg_text = str(seg.get("text") or "").strip().lower()
        if any(h in seg_text for h in _HALLUCINATION_SUBSTRINGS):
            continue
        if float(seg.get("no_speech_prob", 0.0)) > 0.7 and float(seg.get("avg_logprob", 0.0)) < -1.0:
            continue
        for w in seg.get("words") or []:
            text = str(w.get("word") or "").strip()
            if not text:
                continue
            raw_packed.append(
                {
                    "text": text,
                    "t": float(w.get("start", 0.0)),
                    "end": float(w.get("end", float(w.get("start", 0.0)) + 0.05)),
                }
            )
    packed_words = _sanitize_asr_words(raw_packed, max_dur=packed.packed_duration_s)
    words: list[dict[str, Any]] = []
    for pw in packed_words:
        orig_s, orig_e = packed.map_word(pw["t"], pw["end"])
        words.append({"text": pw["text"], "t": orig_s, "end": orig_e})
    return _sanitize_asr_words(words, max_dur=packed.duration_s)


def _run_vocal_asr(
    packed: PackedAudio,
    *,
    threads: int = 8,
) -> tuple[list[dict[str, Any]], str]:
    """Run fastest available vocal-stem ASR backend. Fails loudly if none exists."""
    if os.getenv("GROQ_API_KEY", "").strip():
        return _transcribe_groq_packed(packed), "groq"

    try:
        import faster_whisper  # noqa: F401

        return _transcribe_faster_whisper_packed(packed, threads=threads), "local"
    except ImportError:
        pass

    try:
        import whisper  # noqa: F401

        return _transcribe_openai_whisper_packed(packed), "local"
    except ImportError:
        pass

    raise KaraokeTranscriptionError(
        "No transcription backend available: configure GROQ_API_KEY or install "
        "faster-whisper / openai-whisper (see api/requirements-karaoke.txt)."
    )


# ---------------------------------------------------------------------------
# Post-processing, energy-onset snapping, and reference alignment
# ---------------------------------------------------------------------------

def _fill_missing_words(
    words: list[dict[str, Any]],
    start_bound: float,
    end_bound: float,
    *,
    max_edge_per_word_s: float = 0.45,
) -> None:
    """Linearly interpolate missing word timestamps from surrounding timed words.

    Leading unmatched words before the first timed anchor and trailing unmatched
    words after the last timed anchor are clamped to at most
    ``max(max_edge_per_word_s * count, 0.25)`` seconds from the adjacent anchor
    so intro/outro ASR noise cannot stretch an edge word across seconds of silence.
    """
    n = len(words)
    i = 0
    while i < n:
        if words[i]["t"] is not None:
            i += 1
            continue
        j = i
        while j < n and words[j]["t"] is None:
            j += 1
        count = j - i
        max_edge_span = max(max_edge_per_word_s * count, 0.25)
        has_left = i > 0 and words[i - 1]["end"] is not None
        has_right = j < n and words[j]["t"] is not None
        if has_left and has_right:
            left = words[i - 1]["end"]
            right = words[j]["t"]
        elif not has_left and has_right:
            right = words[j]["t"]
            clamped_start = min(start_bound, max(0.0, right - 0.05 * count))
            left = max(0.0, max(clamped_start, right - max_edge_span))
        elif has_left and not has_right:
            left = words[i - 1]["end"]
            right = min(end_bound, left + max_edge_span)
        else:
            left = start_bound
            right = end_bound
        if right < left:
            right = left + 0.1 * count
        step = (right - left) / max(1, count)
        for k in range(i, j):
            words[k]["t"] = left + (k - i) * step
            words[k]["end"] = left + (k - i + 1) * step
        i = j


def _fill_missing_words_structured(
    lines_words: list[list[dict[str, Any]]],
    start_bound: float,
    end_bound: float,
    *,
    max_paren_per_word_s: float = 0.35,
) -> None:
    """Interpolate missing/parenthetical words while keeping ad-libs tight to their line.

    Prevents trailing parenthetical ad-libs like ``(Oh, shit)`` from stretching
    across an instrumental break to the start of the next line, and avoids
    pushing the next line's start time later when adjacent lines abut tightly.
    """
    flat = [w for ws in lines_words for w in ws]
    n = len(flat)
    i = 0
    while i < n:
        if flat[i]["t"] is not None:
            i += 1
            continue
        j = i
        while j < n and flat[j]["t"] is None:
            j += 1
        count = j - i
        is_paren_run = all(flat[k].get("parenthetical") for k in range(i, j))
        run_lines = {flat[k].get("_line") for k in range(i, j)}
        has_left = i > 0 and flat[i - 1]["end"] is not None
        has_right = j < n and flat[j]["t"] is not None

        if is_paren_run and len(run_lines) == 1:
            line_id = next(iter(run_lines))
            left_same_line = has_left and flat[i - 1].get("_line") == line_id
            right_same_line = has_right and flat[j].get("_line") == line_id
            max_span = max(max_paren_per_word_s * count, 0.25)

            if left_same_line and not right_same_line:
                # Trailing ad-lib at the end of a line, e.g. "... Menschheit (Oh, shit)"
                left = float(flat[i - 1]["end"])
                right_limit = float(flat[j]["t"]) if has_right else end_bound
                right = min(right_limit, left + max_span)
                min_needed = 0.05 * count
                if right - left < min_needed:
                    # Steal a small slice from the previous word tail instead of shifting next line!
                    prev_t = float(flat[i - 1]["t"])
                    steal = min(min_needed - max(0.0, right - left), max(0.0, (left - prev_t) * 0.35))
                    if steal > 0.0:
                        left -= steal
                        flat[i - 1]["end"] = left
                    right = max(right, min(end_bound, left + min_needed))
                step = max(0.05, (right - left) / max(1, count))
                for k in range(i, j):
                    flat[k]["t"] = left + (k - i) * step
                    flat[k]["end"] = left + (k - i + 1) * step
                i = j
                continue

            if right_same_line and not left_same_line:
                # Leading ad-lib at the start of a line, e.g. "(Yeah) Wir sind..."
                right = float(flat[j]["t"])
                left_limit = float(flat[i - 1]["end"]) if has_left else start_bound
                left = max(left_limit, right - max_span)
                if right - left < 0.05 * count:
                    left = max(left_limit, right - 0.05 * count)
                step = max(0.05, (right - left) / max(1, count))
                for k in range(i, j):
                    flat[k]["t"] = left + (k - i) * step
                    flat[k]["end"] = left + (k - i + 1) * step
                i = j
                continue

            if left_same_line and right_same_line:
                # Mid-line ad-lib between two aligned core words of the same line.
                left = float(flat[i - 1]["end"])
                right = min(float(flat[j]["t"]), left + max(0.60 * count, 0.25))
                if right < left + 0.05 * count:
                    right = left + 0.05 * count
                step = (right - left) / max(1, count)
                for k in range(i, j):
                    flat[k]["t"] = left + (k - i) * step
                    flat[k]["end"] = left + (k - i + 1) * step
                i = j
                continue

        i = j

    # Fill any remaining non-parenthetical missing spans via standard bounded interpolation.
    _fill_missing_words(flat, start_bound, end_bound)


def _trim_and_clamp_words(
    words: list[dict[str, Any]],
    mask: np.ndarray,
    duration: float,
) -> None:
    """Snap word ends/starts to vocal RMS energy and enforce strict lyric-order monotonicity.

    Stops any word stretched across an internal unvoiced silence gap
    (``>= WORD_MAX_INTERNAL_SILENCE_S``) at the end of its first voiced run so
    bridge/outro pauses (e.g. a 20 s silent outro with one stray bleed frame)
    never leave a word frozen on screen.
    """
    n_mask = len(mask)
    for w in words:
        t0 = max(0.0, min(duration, float(w["t"])))
        t1 = max(t0 + 0.05, min(duration, float(w["end"])))
        if n_mask > 0:
            fa = max(0, min(n_mask - 1, int(t0 / VAD_FRAME_S)))
            fb = max(fa + 1, min(n_mask, int(math.ceil(t1 / VAD_FRAME_S))))
            seg_mask = mask[fa:fb]
            voiced_idx = np.flatnonzero(seg_mask)
            if voiced_idx.size > 0:
                first_rel = int(voiced_idx[0])
                first_v = (fa + first_rel) * VAD_FRAME_S
                # Scan forward from first voiced frame; stop before any unvoiced gap >= 0.50 s.
                tail_mask = seg_mask[first_rel:]
                last_rel = first_rel + int(voiced_idx[-1] - first_rel)
                if len(tail_mask) > WORD_MAX_INTERNAL_SILENCE_FRAMES:
                    # Find first contiguous run of False with length >= WORD_MAX_INTERNAL_SILENCE_FRAMES.
                    inv = (~tail_mask).astype(np.int8)
                    gap_edges = np.flatnonzero(np.diff(np.concatenate(([0], inv, [0]))))
                    for ga, gb in zip(gap_edges[0::2], gap_edges[1::2]):
                        if gb - ga >= WORD_MAX_INTERNAL_SILENCE_FRAMES:
                            # Last voiced frame strictly before this silence gap.
                            last_rel = first_rel + max(0, int(ga) - 1)
                            break
                last_v = (fa + last_rel + 1) * VAD_FRAME_S + 0.08
                # Only pull start forward if leading silence is substantial (> 120 ms).
                if first_v - t0 > 0.12 and first_v < t1 - 0.05:
                    t0 = first_v
                if last_v < t1:
                    t1 = max(t0 + 0.05, last_v)
            else:
                # Word sits completely outside VAD activity; cap duration so it cannot span silence.
                max_unvoiced = max(0.35, min(1.5, 0.08 * max(1, len(str(w.get("text") or "")))))
                if t1 - t0 > max_unvoiced:
                    t1 = min(duration, t0 + max_unvoiced)
        w["t"] = t0
        w["end"] = t1

    # Enforce strict monotonic non-overlapping order while preserving word sequence order.
    prev_end = 0.0
    for w in words:
        t0 = max(prev_end, w["t"])
        t1 = max(t0 + 0.05, w["end"])
        if t1 > duration:
            t1 = duration
            t0 = max(0.0, min(t0, max(0.0, duration - 0.05)))
        w["t"] = round(t0, 3)
        w["end"] = round(max(t0 + 0.05, t1) if duration >= 0.05 else t1, 3)
        prev_end = w["end"]


def _align_reference_to_asr_detailed(
    ref: ReferenceLyrics,
    asr_words: list[dict[str, Any]],
    mask: np.ndarray,
    duration: float,
) -> tuple[list[dict[str, Any]], dict[str, int], list[bool]] | None:
    """Align LRCLIB reference lines (synced OR plain) onto vocal-stem ASR words.

    Uses Needleman-Wunsch (with soft LRC window bonus when synced times exist)
    so reference text and line breaks win over ASR typos while keeping accurate
    vocal-stem word timestamps. Also returns per-line ``matched_line_flags`` so
    callers building CTC anchor bands can leave unmatched lines (e.g. skipped
    repeated choruses) unconstrained across their enclosing gap.
    """
    if not ref.lines or not asr_words:
        return None

    ref_tokens: list[tuple[str, str, int, int]] = []  # (norm, raw, line_idx, word_idx)
    line_word_lists: list[list[str]] = []
    for li, line in enumerate(ref.lines):
        ws = [w for w in line.split() if w.strip()]
        line_word_lists.append(ws)
        for wi, w in enumerate(ws):
            ref_tokens.append((_normalize_word(w), w, li, wi))

    asr_norm = [_normalize_word(w["text"]) for w in asr_words]
    n_ref = len(ref_tokens)
    n_asr = len(asr_words)
    if n_ref == 0 or n_asr == 0 or n_ref * n_asr > 4_000_000:
        return None

    # Compute LRC line windows when available.
    line_windows: list[tuple[float, float]] | None = None
    if ref.line_times:
        line_windows = []
        for idx, lt in enumerate(ref.line_times):
            nxt = ref.line_times[idx + 1] if idx + 1 < len(ref.line_times) else duration
            line_windows.append((lt, max(lt + 1.0, nxt)))

    # Vectorized-ish DP (standard NW with fuzzy word similarity + LRC window bonus).
    GAP = -0.55
    MISMATCH = -1.1
    dp = np.zeros((n_ref + 1, n_asr + 1), dtype=np.float32)
    dp[:, 0] = np.arange(n_ref + 1, dtype=np.float32) * GAP
    dp[0, :] = np.arange(n_asr + 1, dtype=np.float32) * GAP
    move = np.zeros((n_ref + 1, n_asr + 1), dtype=np.int8)  # 1=diag, 2=up(ref gap), 3=left(asr gap)
    move[1:, 0] = 2
    move[0, 1:] = 3

    sim_cache: dict[tuple[str, str], float] = {}

    def _wsim(a: str, b: str) -> float:
        if a == b:
            return 1.0 if a else 0.0
        if not a or not b or min(len(a), len(b)) < 3:
            return 0.0
        key = (a, b) if a <= b else (b, a)
        v = sim_cache.get(key)
        if v is None:
            r = SequenceMatcher(None, a, b, autojunk=False).ratio()
            v = r if r >= 0.65 else 0.0
            sim_cache[key] = v
        return v

    asr_starts = [w["t"] for w in asr_words]
    for i in range(1, n_ref + 1):
        rn, _, li, _ = ref_tokens[i - 1]
        win = line_windows[li] if line_windows is not None else None
        prev_row = dp[i - 1]
        cur_row = dp[i]
        cur_move = move[i]
        for j in range(1, n_asr + 1):
            sim = _wsim(rn, asr_norm[j - 1])
            if sim > 0.0:
                score = 2.0 * sim
                if win is not None:
                    t_a = asr_starts[j - 1]
                    if win[0] - 5.0 <= t_a <= win[1] + 5.0:
                        score += 0.25
                    elif abs(t_a - win[0]) > 20.0:
                        score -= 0.8
            else:
                score = MISMATCH
            d_val = prev_row[j - 1] + score
            u_val = prev_row[j] + GAP
            l_val = cur_row[j - 1] + GAP
            if d_val >= u_val and d_val >= l_val:
                cur_row[j] = d_val
                cur_move[j] = 1
            elif u_val >= l_val:
                cur_row[j] = u_val
                cur_move[j] = 2
            else:
                cur_row[j] = l_val
                cur_move[j] = 3

    # Backtrack
    matched: dict[int, tuple[int, float]] = {}  # ref_idx -> (asr_idx, sim)
    i, j = n_ref, n_asr
    while i > 0 or j > 0:
        mv = int(move[i, j])
        if mv == 1 and i > 0 and j > 0:
            sim = _wsim(ref_tokens[i - 1][0], asr_norm[j - 1])
            if sim >= 0.65:
                matched[i - 1] = (j - 1, sim)
            i -= 1
            j -= 1
        elif mv == 2 and i > 0:
            i -= 1
        else:
            j -= 1

    quality = len(matched) / max(1, min(n_ref, n_asr))
    if quality < 0.45:
        return None

    # Map matched timestamps onto reference lines and interpolate unmatched words.
    per_line_words: list[list[dict[str, Any]]] = []
    for li, ws in enumerate(line_word_lists):
        pflags = _mark_parenthetical_words(ws)
        per_line_words.append(
            [
                {"text": w, "t": None, "end": None, "parenthetical": is_p, "_line": li}
                for w, is_p in zip(ws, pflags)
            ]
        )
    for ref_idx, (asr_idx, _sim) in matched.items():
        _, _, li, wi = ref_tokens[ref_idx]
        per_line_words[li][wi]["t"] = asr_words[asr_idx]["t"]
        per_line_words[li][wi]["end"] = asr_words[asr_idx]["end"]

    flat = [w for ws in per_line_words for w in ws]
    start_bound = ref.line_times[0] if ref.line_times else asr_words[0]["t"]
    _fill_missing_words_structured(per_line_words, start_bound, min(duration, asr_words[-1]["end"]))
    _trim_and_clamp_words(flat, mask, duration)

    out_lines: list[dict[str, Any]] = []
    matched_line_flags: list[bool] = []
    aligned_lines = 0
    matched_line_ids = {ref_tokens[k][2] for k in matched}
    for li, (raw_line, ws) in enumerate(zip(ref.lines, per_line_words)):
        if not ws:
            continue
        clean_words = [{"t": w["t"], "end": w["end"], "text": w["text"]} for w in ws]
        out_lines.append({"t": clean_words[0]["t"], "text": raw_line, "words": clean_words})
        line_matched = li in matched_line_ids
        matched_line_flags.append(line_matched)
        if line_matched:
            aligned_lines += 1

    return out_lines, {"aligned_lines": aligned_lines, "text_lines": len(out_lines)}, matched_line_flags


def _align_reference_to_asr(
    ref: ReferenceLyrics,
    asr_words: list[dict[str, Any]],
    mask: np.ndarray,
    duration: float,
) -> tuple[list[dict[str, Any]], dict[str, int]] | None:
    """Align LRCLIB reference lines (synced OR plain) onto vocal-stem ASR words."""
    res = _align_reference_to_asr_detailed(ref, asr_words, mask, duration)
    if res is None:
        return None
    out_lines, meta, _matched_flags = res
    return out_lines, meta


def _join_tokens(words: list[dict[str, Any]]) -> str:
    text = ""
    for w in words:
        tok = w["text"]
        if not text:
            text = tok
        elif tok.startswith(_NO_SPACE_BEFORE) or text.endswith(_NO_SPACE_AFTER):
            text += tok
        else:
            text += f" {tok}"
    return text


def _group_asr_words_into_lines(words: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Group vocal-stem ASR words into singable karaoke lines."""
    lines: list[dict[str, Any]] = []
    current: list[dict[str, Any]] = []

    def flush() -> None:
        if not current:
            return
        lines.append(
            {
                "t": current[0]["t"],
                "text": _join_tokens(current),
                "words": [{"t": w["t"], "end": w["end"], "text": w["text"]} for w in current],
            }
        )
        current.clear()

    for w in words:
        pause = (w["t"] - current[-1]["end"]) if current else 0.0
        cap_break = (
            bool(current)
            and len(current) >= 3
            and pause >= 0.02
            and w["text"][:1].isupper()
        )
        if current and (pause >= 0.70 or cap_break):
            flush()
        cand = [*current, w]
        cand_text = _join_tokens(cand)
        cand_dur = w["end"] - cand[0]["t"]
        if current and (len(cand_text) > 52 or len(cand) > 9 or cand_dur > 5.5):
            flush()
        current.append(w)
        cur_text = _join_tokens(current)
        if _STRONG_END_RE.search(cur_text) or (len(current) >= 5 and _SOFT_END_RE.search(cur_text)):
            flush()
    flush()

    # Merge tiny 1-word orphan lines when separated by a small gap (< 0.45 s).
    merged: list[dict[str, Any]] = []
    for line in lines:
        if (
            merged
            and len(line["words"]) == 1
            and len(merged[-1]["words"]) < 10
            and (line["words"][0]["t"] - merged[-1]["words"][-1]["end"]) < 0.45
        ):
            combined = [*merged[-1]["words"], *line["words"]]
            merged[-1] = {"t": combined[0]["t"], "text": _join_tokens(combined), "words": combined}
        else:
            merged.append(line)
    return merged


# ---------------------------------------------------------------------------
# Public entrypoint
# ---------------------------------------------------------------------------

def transcribe_vocals(
    vocals: np.ndarray,
    sr: int,
    *,
    artist: str | None = None,
    title: str | None = None,
    album: str | None = None,
    duration_sec: float | None = None,
    threads: int = 8,
    progress_cb: Callable[[float, str], None] | None = None,
) -> dict[str, Any]:
    """Produce word-timed karaoke lyrics from an isolated vocal stem in memory.

    Returns a dict matching ``lyrics.json``:
    ``{lines, synced, source, ai_generated, word_alignment}``.
    """
    def _report(frac: float, detail: str) -> None:
        if progress_cb is not None:
            progress_cb(max(0.0, min(1.0, frac)), detail)

    _report(0.05, "Gesangsaktivität wird analysiert...")
    wav_16k = to_mono_16k(vocals, sr)
    duration = len(wav_16k) / ASR_SR
    if duration <= 0.0:
        raise KaraokeTranscriptionError("Isolated vocal stem is empty.")

    frame_db, mask = compute_vad_mask(wav_16k)
    regions = find_voiced_regions(wav_16k, mask, frame_db)
    voiced_total_s = sum(e - s for s, e in regions)
    if voiced_total_s < 0.4:
        _report(1.0, "Instrumental-Track (kein Gesang erkannt)")
        return {
            "lines": [],
            "synced": True,
            "source": "karaoke-instrumental",
            "ai_generated": False,
            "word_alignment": {"aligned_lines": 0, "text_lines": 0},
        }

    _report(0.15, "LRCLIB-Referenztext wird geprüft...")
    ref = fetch_lrclib_reference(
        artist,
        title,
        album=album,
        duration_sec=duration_sec if duration_sec else duration,
    )

    # Pre-computed vocal-stem ASR state (used when anchoring plain LRCLIB lyrics so we never
    # call Groq twice on the same song).
    pre_asr_words: list[dict[str, Any]] | None = None
    pre_asr_backend: str | None = None
    pre_aligned: tuple[list[dict[str, Any]], dict[str, int]] | None = None
    pre_asr_error: KaraokeTranscriptionError | None = None

    # Path 1: Reference-first LRC-banded CTC forced alignment.
    # For plain (unsynced) LRCLIB lyrics when GROQ_API_KEY is configured, anchor per-line
    # bands using fast VAD-packed vocal-stem ASR (~2-3 s) before running tightly-banded CTC.
    if ref is not None:
        anchor_times: list[float | None] | None = None
        anchor_ends: list[float | None] | None = None
        if not ref.synced and os.getenv("GROQ_API_KEY", "").strip():
            _report(0.22, "Gesangsspur wird als Zeitanker analysiert...")
            packed = pack_voiced_audio(wav_16k, regions)
            try:
                pre_asr_words = _transcribe_groq_packed(packed)
                pre_asr_backend = "groq"
            except KaraokeTranscriptionError as exc:
                log.warning("Groq plain-LRC anchoring failed (%s); trying hardened CTC", exc)
                pre_asr_error = exc
            if pre_asr_words:
                _trim_and_clamp_words(pre_asr_words, mask, duration)
                detailed = _align_reference_to_asr_detailed(ref, pre_asr_words, mask, duration)
                if detailed is not None:
                    det_lines, det_meta, matched_flags = detailed
                    pre_aligned = (det_lines, det_meta)
                    if len(det_lines) == len(ref.lines) and sum(matched_flags) >= min(3, len(ref.lines)):
                        anchor_times = [
                            float(ln["t"]) if matched else None
                            for ln, matched in zip(det_lines, matched_flags)
                        ]
                        anchor_ends = [
                            float(ln["words"][-1]["end"]) if matched else None
                            for ln, matched in zip(det_lines, matched_flags)
                        ]

        _report(0.35, "Referenztext wird wortgenau ausgerichtet...")
        ctc_result = _try_ctc_reference_alignment(
            wav_16k,
            mask,
            regions,
            ref,
            threads=threads,
            anchor_times=anchor_times,
            anchor_ends=anchor_ends,
        )
        if ctc_result is not None:
            _report(1.0, "Referenztext ausgerichtet")
            return ctc_result

        # If Groq already produced a valid reference alignment during plain-LRC anchoring,
        # return it directly without calling Groq a second time.
        if pre_aligned is not None and pre_asr_backend is not None:
            out_lines, alignment_meta = pre_aligned
            _report(1.0, "Songtext ausgerichtet")
            return {
                "lines": out_lines,
                "synced": True,
                "source": f"karaoke-ref-{pre_asr_backend}",
                "ai_generated": False,
                "word_alignment": alignment_meta,
            }

    # Path 2: VAD-packed vocal-stem ASR (+ reference alignment if LRCLIB matched).
    if pre_asr_words is not None and pre_asr_backend is not None:
        asr_words, backend_kind = pre_asr_words, pre_asr_backend
    elif pre_asr_error is not None:
        raise pre_asr_error
    else:
        _report(0.45, "Gesangsabschnitte werden gepackt...")
        packed = pack_voiced_audio(wav_16k, regions)
        _report(0.55, "Gesangsspur wird transkribiert...")
        asr_words, backend_kind = _run_vocal_asr(packed, threads=threads)
        if asr_words:
            _trim_and_clamp_words(asr_words, mask, duration)

    if not asr_words:
        raise KaraokeTranscriptionError(
            f"Vocal-stem ASR ({backend_kind}) returned zero words for a track with "
            f"{voiced_total_s:.1f}s of voiced vocals."
        )

    if ref is not None and pre_aligned is None:
        _report(0.85, "Referenztext wird mit Gesangsspur abgeglichen...")
        aligned = _align_reference_to_asr(ref, asr_words, mask, duration)
        if aligned is not None:
            out_lines, alignment_meta = aligned
            _report(1.0, "Songtext ausgerichtet")
            return {
                "lines": out_lines,
                "synced": True,
                "source": f"karaoke-ref-{backend_kind}",
                "ai_generated": False,
                "word_alignment": alignment_meta,
            }

    _report(0.90, "Karaoke-Zeilen werden formatiert...")
    lines = _group_asr_words_into_lines(asr_words)
    if not lines:
        raise KaraokeTranscriptionError("Failed to group vocal ASR words into karaoke lines.")
    _report(1.0, "Gesangstranskription abgeschlossen")
    return {
        "lines": lines,
        "synced": True,
        "source": f"karaoke-{backend_kind}-vocal",
        "ai_generated": True,
        "word_alignment": {"aligned_lines": len(lines), "text_lines": len(lines)},
    }
