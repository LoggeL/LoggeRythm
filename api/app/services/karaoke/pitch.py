"""SingStar-style vocal pitch extraction and note-bar segmentation.

Pure NumPy + SciPy implementation (optional ``soxr`` for resampling, zero
``librosa`` dependency) designed to run in-memory on the isolated vocal stem
immediately after separation.

Pipeline:
1. Downmix vocals to mono and resample to 16 kHz.
2. Vectorized FFT-YIN (de Cheveigné & Kawahara 2002) CMNDF over 65 Hz (C2) ..
   1047 Hz (C6) at 1024-sample frame / 320-sample (20 ms) hop with parabolic
   sub-sample lag refinement.
3. Energy gating relative to the track's 95th-percentile vocal level.
4. Multi-candidate Viterbi harmonic-continuity tracking to eliminate octave
   flips and single-frame voicing glitches.
5. Median pitch smoothing, semitone quantization, SingStar note-bar
   segmentation (respecting aligned word boundaries), Golden Note selection,
   and 40 ms contour downsampling.
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy.signal import medfilt, resample_poly

PITCH_VERSION = 1
PITCH_SR = 16000
FRAME_LEN = 1024
WINDOW_LEN = 512
HOP_LEN = 320  # 20 ms at 16 kHz
HOP_MS = 20
CONTOUR_HOP_MS = 40  # 2x decimation for compact JSON payload
N_FFT = 2048  # >= WINDOW_LEN + FRAME_LEN

FMIN_HZ = 65.0  # ~C2 (65.41 Hz)
FMAX_HZ = 1047.0  # ~C6 (1046.50 Hz)
MIN_LAG = max(2, int(PITCH_SR // FMAX_HZ))  # 15
MAX_LAG = min(WINDOW_LEN - 2, int(math.ceil(PITCH_SR / FMIN_HZ)))  # 247

_CMNDF_THRESHOLD = 0.30
_MAX_CANDIDATES = 6
_ENERGY_FLOOR_DBFS = -52.0
_ENERGY_REL_DB = 30.0

_MIN_NOTE_DURATION_S = 0.09
_MERGE_GAP_S = 0.05  # < 50 ms micro-gap on same semitone merges
_SPLIT_GAP_S = 0.06  # >= 60 ms unvoiced gap splits notes
_HYSTERESIS_SEMITONES = 0.62  # stick to active semitone across vibrato boundary
_GOLDEN_MIN_DURATION_S = 0.75
_GOLDEN_FALLBACK_DURATION_S = 0.50
_GOLDEN_MIN_CONFIDENCE = 0.70
_GOLDEN_MAX_FRACTION = 0.14

# SingStar / UltraStar-style percussive rap-note phrase classifier constants
# (mirrored 1:1 in web/src/lib/karaoke/scoring.ts for cached v2 pitch.json fallback).
RAP_WINDOW_S = 3.5
RAP_MIN_NEIGHBORS = 4
RAP_MAX_NOTE_DUR_S = 0.36
RAP_MEDIAN_DUR_S = 0.20
RAP_MAX_NEIGHBOR_DUR_S = 0.48
RAP_SHORT_DUR_S = 0.22
RAP_MIN_SHORT_FRAC = 0.60
RAP_BRIDGE_GAP_S = 1.5
RAP_MIN_RUN = 4


def hz_to_midi(hz: np.ndarray | float) -> np.ndarray | float:
    return 69.0 + 12.0 * np.log2(np.asarray(hz, dtype=np.float64) / 440.0)


def _to_mono_16k(vocals: np.ndarray, sr: int) -> np.ndarray:
    arr = np.asarray(vocals, dtype=np.float32)
    if arr.ndim == 2:
        if arr.shape[0] <= 8 and arr.shape[1] > arr.shape[0]:
            mono = arr.mean(axis=0, dtype=np.float32)
        else:
            mono = arr.mean(axis=1, dtype=np.float32)
    elif arr.ndim == 1:
        mono = arr
    else:
        raise ValueError(f"Expected 1D or 2D vocal audio array, got shape {arr.shape}")

    if mono.size == 0:
        return np.zeros(0, dtype=np.float32)
    if not np.all(np.isfinite(mono)):
        raise ValueError("Vocal audio contains NaN or infinite samples.")

    sr = int(sr)
    if sr <= 0:
        raise ValueError(f"Sample rate must be positive, got {sr}")
    if sr == PITCH_SR:
        return np.ascontiguousarray(mono, dtype=np.float32)

    try:
        import soxr

        resampled = soxr.resample(mono, sr, PITCH_SR, quality="HQ")
        return np.ascontiguousarray(resampled, dtype=np.float32)
    except ImportError:
        g = math.gcd(PITCH_SR, sr)
        resampled = resample_poly(mono, PITCH_SR // g, sr // g).astype(np.float32)
        return np.ascontiguousarray(resampled, dtype=np.float32)


def _compute_cmndf_and_rms(
    mono_16k: np.ndarray,
    *,
    batch_frames: int = 2048,
) -> tuple[np.ndarray, np.ndarray]:
    """Compute YIN CMNDF ``(n_frames, MAX_LAG + 1)`` and frame RMS ``(n_frames,)``."""
    n_samples = len(mono_16k)
    buf_lags = MAX_LAG + 2  # +1 for lag 0, +1 for right-neighbor check at MAX_LAG
    if n_samples == 0:
        return np.zeros((0, buf_lags), dtype=np.float32), np.zeros(0, dtype=np.float32)

    n_frames = max(1, int(math.ceil(n_samples / HOP_LEN)))
    # Center frame k's integration window [0..WINDOW_LEN) on sample k * HOP_LEN.
    pad_left = WINDOW_LEN // 2
    needed_end = pad_left + (n_frames - 1) * HOP_LEN + FRAME_LEN
    pad_right = max(0, needed_end - (pad_left + n_samples))
    padded = np.pad(mono_16k, (pad_left, pad_right), mode="constant")

    cmndf_out = np.ones((n_frames, buf_lags), dtype=np.float32)
    rms_out = np.zeros(n_frames, dtype=np.float32)
    lags = np.arange(1, buf_lags, dtype=np.float32)[None, :]

    stride = padded.strides[0]
    all_frames = np.lib.stride_tricks.as_strided(
        padded,
        shape=(n_frames, FRAME_LEN),
        strides=(HOP_LEN * stride, stride),
    )

    for start in range(0, n_frames, batch_frames):
        end = min(n_frames, start + batch_frames)
        X = np.ascontiguousarray(all_frames[start:end], dtype=np.float32)
        bsz = X.shape[0]

        sq = np.empty((bsz, FRAME_LEN + 1), dtype=np.float64)
        sq[:, 0] = 0.0
        np.cumsum(X.astype(np.float64) ** 2, axis=1, out=sq[:, 1:])

        e0 = sq[:, WINDOW_LEN : WINDOW_LEN + 1]  # (B, 1)
        rms_out[start:end] = np.sqrt(np.maximum(e0[:, 0] / WINDOW_LEN, 0.0)).astype(np.float32)

        # Energy of shifted window sum_{j=0}^{W-1} x[j + tau]^2
        e_tau = sq[:, WINDOW_LEN : WINDOW_LEN + buf_lags] - sq[:, :buf_lags]

        # Cross-correlation sum_{j=0}^{W-1} x[j] * x[j + tau] via FFT
        fa = np.fft.rfft(X[:, :WINDOW_LEN], n=N_FFT, axis=1)
        fb = np.fft.rfft(X, n=N_FFT, axis=1)
        acf = np.fft.irfft(np.conj(fa) * fb, n=N_FFT, axis=1)[:, :buf_lags]

        diff = np.maximum(0.0, e0 + e_tau - 2.0 * acf).astype(np.float32)
        running = np.cumsum(diff[:, 1:], axis=1)
        cmndf = np.ones((bsz, buf_lags), dtype=np.float32)
        nonzero = running > 1e-12
        cmndf[:, 1:] = np.where(nonzero, diff[:, 1:] * lags / np.where(nonzero, running, 1.0), 1.0)
        cmndf_out[start:end] = cmndf

    return cmndf_out, rms_out


def _parabolic_refine(y_prev: float, y_curr: float, y_next: float) -> tuple[float, float]:
    """Return ``(delta_lag, refined_value)`` for a local minimum at offset 0."""
    denom = y_prev - 2.0 * y_curr + y_next
    if denom <= 1e-12:
        return 0.0, y_curr
    delta = 0.5 * (y_prev - y_next) / denom
    delta = max(-0.5, min(0.5, float(delta)))
    val = y_curr - 0.25 * (y_prev - y_next) * delta
    return delta, max(0.0, float(val))


def _extract_candidates(
    cmndf: np.ndarray,
    energy_ok: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Extract up to ``_MAX_CANDIDATES`` local-minimum pitch candidates per frame.

    Returns ``(cand_midi, cand_cmndf, cand_count)`` with shapes
    ``(T, K)``, ``(T, K)``, ``(T,)``.
    """
    n_frames = cmndf.shape[0]
    cand_midi = np.full((n_frames, _MAX_CANDIDATES), np.nan, dtype=np.float32)
    cand_val = np.ones((n_frames, _MAX_CANDIDATES), dtype=np.float32)
    cand_count = np.zeros(n_frames, dtype=np.int32)

    # Interior lags in [MIN_LAG, MAX_LAG]
    # Compare each lag against left and right neighbors for local minima.
    lo = MIN_LAG
    hi = MAX_LAG  # inclusive, MAX_LAG <= WINDOW_LEN - 2 < cmndf.shape[1] - 1
    sub = cmndf[:, lo : hi + 1]
    left = cmndf[:, lo - 1 : hi]
    right = cmndf[:, lo + 1 : hi + 2] if hi + 1 < cmndf.shape[1] else np.ones_like(sub)
    is_min = (sub <= left) & (sub < right) & (sub < 0.55)

    for t in range(n_frames):
        if not energy_ok[t]:
            continue
        row = cmndf[t]
        min_idxs = np.flatnonzero(is_min[t]) + lo
        if min_idxs.size == 0:
            best_lag = int(np.argmin(sub[t])) + lo
            if row[best_lag] < 0.45:
                min_idxs = np.array([best_lag], dtype=np.int64)
            else:
                continue

        # Keep both the first low-lag dips (fundamental) and the globally deepest dips.
        vals = row[min_idxs]
        order = np.argsort(vals)
        picked_lags: list[int] = []
        # Always include the earliest strong dip below threshold (classic YIN preference
        # for fundamental over 2x/3x subharmonics).
        strong = min_idxs[vals < _CMNDF_THRESHOLD]
        if strong.size > 0:
            picked_lags.append(int(strong[0]))
        for idx in order:
            lag = int(min_idxs[idx])
            if lag not in picked_lags:
                picked_lags.append(lag)
            if len(picked_lags) >= _MAX_CANDIDATES:
                break

        count = 0
        for lag in picked_lags:
            if 1 <= lag < row.shape[0] - 1:
                delta, rval = _parabolic_refine(float(row[lag - 1]), float(row[lag]), float(row[lag + 1]))
            else:
                delta, rval = 0.0, float(row[lag])
            refined_lag = lag + delta
            if refined_lag <= 0:
                continue
            hz = PITCH_SR / refined_lag
            if FMIN_HZ * 0.95 <= hz <= FMAX_HZ * 1.05:
                cand_midi[t, count] = float(hz_to_midi(hz))
                cand_val[t, count] = rval
                count += 1
        cand_count[t] = count

    return cand_midi, cand_val, cand_count


def _viterbi_smooth(
    cand_midi: np.ndarray,
    cand_val: np.ndarray,
    cand_count: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Viterbi decoding over per-frame pitch candidates + 1 unvoiced state.

    Suppresses single-frame octave flips and voicing flicker while preserving
    authentic melodic leaps. Returns ``(midi_track, conf_track)`` where unvoiced
    frames have ``midi_track[t] = np.nan`` and ``conf_track[t] = 0.0``.
    """
    n_frames = cand_midi.shape[0]
    if n_frames == 0:
        return np.zeros(0, dtype=np.float32), np.zeros(0, dtype=np.float32)

    K = _MAX_CANDIDATES
    S = K + 1  # state K is UNVOICED
    UNV = K
    NEG = -1e9

    dp = np.full(S, NEG, dtype=np.float64)
    dp[UNV] = 0.0
    back = np.full((n_frames, S), UNV, dtype=np.int32)

    # Unvoiced observation baseline: a candidate beats unvoiced when CMNDF < _CMNDF_THRESHOLD.
    unv_obs = (1.0 - max(0.0, _CMNDF_THRESHOLD - 0.10)) * 5.0
    switch_penalty = 0.65

    prev_midi = np.full(K, np.nan, dtype=np.float64)
    prev_k = 0

    for t in range(n_frames):
        cnt = int(cand_count[t])
        cur_dp = np.full(S, NEG, dtype=np.float64)
        cur_back = np.full(S, UNV, dtype=np.int32)

        # Unvoiced transition
        best_u = dp[UNV]
        best_u_prev = UNV
        for p in range(prev_k):
            score = dp[p] - switch_penalty
            if score > best_u:
                best_u = score
                best_u_prev = p
        cur_dp[UNV] = best_u + unv_obs
        cur_back[UNV] = best_u_prev

        if cnt > 0:
            cm = cand_midi[t, :cnt].astype(np.float64)
            cv = cand_val[t, :cnt].astype(np.float64)
            # Any dip <= 0.10 is strongly periodic; saturating the floor prevents
            # integer-aligned subharmonics (2*tau, 3*tau) from beating a fractional-lag
            # fundamental purely due to discrete sample-grid rounding.
            eff_cv = np.maximum(0.0, cv - 0.10)
            max_m = float(np.max(cm))
            obs = (1.0 - eff_cv) * 5.0 - 0.45 * np.maximum(0.0, max_m - cm) / 12.0

            # Transition from previous unvoiced state
            from_unv = dp[UNV] - switch_penalty
            best_scores = np.full(cnt, from_unv, dtype=np.float64)
            best_prev = np.full(cnt, UNV, dtype=np.int32)

            if prev_k > 0:
                # Pairwise delta matrix: (prev_k, cnt)
                delta = np.abs(prev_midi[:prev_k, None] - cm[None, :])
                # Smooth cost for normal singing motion / vibrato, heavier for large jumps,
                # extra penalty around octave flips (10..14 semitones) so transient dips don't flip.
                trans = np.where(
                    delta <= 1.5,
                    0.06 * delta,
                    np.where(
                        delta <= 9.5,
                        0.09 + 0.18 * (delta - 1.5),
                        2.60 + 0.22 * (delta - 9.5),
                    ),
                )
                cand_totals = dp[:prev_k, None] - trans
                arg = np.argmax(cand_totals, axis=0)
                vals = cand_totals[arg, np.arange(cnt)]
                better = vals > best_scores
                best_scores = np.where(better, vals, best_scores)
                best_prev = np.where(better, arg, best_prev)

            cur_dp[:cnt] = best_scores + obs
            cur_back[:cnt] = best_prev
            prev_midi[:cnt] = cm
            prev_k = cnt
        else:
            prev_k = 0

        dp = cur_dp
        back[t] = cur_back

    # Backtrack
    states = np.empty(n_frames, dtype=np.int32)
    s = int(np.argmax(dp))
    for t in range(n_frames - 1, -1, -1):
        states[t] = s
        s = int(back[t, s])

    midi_track = np.full(n_frames, np.nan, dtype=np.float32)
    conf_track = np.zeros(n_frames, dtype=np.float32)
    for t in range(n_frames):
        st = int(states[t])
        if st < K and st < cand_count[t]:
            midi_track[t] = cand_midi[t, st]
            conf_track[t] = float(max(0.0, min(1.0, 1.0 - cand_val[t, st])))
    return midi_track, conf_track


def _median_smooth_voiced(midi_track: np.ndarray, kernel: int = 5) -> np.ndarray:
    """Apply median filter independently to each contiguous voiced run."""
    out = midi_track.copy()
    voiced = np.isfinite(out)
    n = len(out)
    i = 0
    while i < n:
        if not voiced[i]:
            i += 1
            continue
        j = i
        while j < n and voiced[j]:
            j += 1
        run_len = j - i
        if run_len >= 3:
            k = min(kernel, run_len if run_len % 2 == 1 else run_len - 1)
            if k >= 3:
                out[i:j] = medfilt(out[i:j].astype(np.float64), kernel_size=k).astype(np.float32)
        i = j
    return out


def classify_rap_notes(notes: list[dict[str, Any]]) -> list[bool]:
    """Classify percussive spoken/rap notes using local phrase duration structure.

    Deterministic and note-only so the frontend can apply the exact same
    algorithm as a fallback on cached v2 ``pitch.json`` files that predate the
    explicit ``rap`` boolean field.

    A note qualifies when it is short (``< RAP_MAX_NOTE_DUR_S``), not golden,
    and sits inside a ``±RAP_WINDOW_S`` (7.0 s) neighborhood with at least
    ``RAP_MIN_NEIGHBORS`` notes where:
      - upper-middle median duration ``<= RAP_MEDIAN_DUR_S`` (0.20 s),
      - longest neighbor duration ``< RAP_MAX_NEIGHBOR_DUR_S`` (0.48 s), and
      - at least ``RAP_MIN_SHORT_FRAC`` (60%) of neighbors are ``<= RAP_SHORT_DUR_S`` (0.22 s).

    Single-note gaps (``< RAP_MAX_NOTE_DUR_S``, total span ``<= RAP_BRIDGE_GAP_S``)
    inside a rap run are bridged, and isolated runs shorter than ``RAP_MIN_RUN``
    (4 notes) are cleared to avoid false positives on brief melodic ornaments.
    """
    n = len(notes)
    if n < RAP_MIN_NEIGHBORS:
        return [False] * n

    mids = [0.5 * (float(item["start"]) + float(item["end"])) for item in notes]
    durs = [max(0.0, float(item["end"]) - float(item["start"])) for item in notes]
    golden = [bool(item.get("golden")) for item in notes]

    raw = [False] * n
    left = 0
    right = 0
    for i in range(n):
        mi = mids[i]
        while left < n and mi - mids[left] > RAP_WINDOW_S:
            left += 1
        while right < n and mids[right] - mi <= RAP_WINDOW_S:
            right += 1
        if durs[i] >= RAP_MAX_NOTE_DUR_S or golden[i]:
            continue
        nbr_count = right - left
        if nbr_count < RAP_MIN_NEIGHBORS:
            continue
        nbr_durs = sorted(durs[left:right])
        med_d = nbr_durs[nbr_count >> 1]
        max_d = nbr_durs[-1]
        short_frac = sum(1 for d in nbr_durs if d <= RAP_SHORT_DUR_S) / nbr_count
        if (
            med_d <= RAP_MEDIAN_DUR_S
            and max_d < RAP_MAX_NEIGHBOR_DUR_S
            and short_frac >= RAP_MIN_SHORT_FRAC
        ):
            raw[i] = True

    out = list(raw)
    # Bridge single short non-rap note sandwiched between two rap notes.
    for i in range(1, n - 1):
        if (
            not out[i]
            and out[i - 1]
            and out[i + 1]
            and durs[i] < RAP_MAX_NOTE_DUR_S
            and not golden[i]
            and float(notes[i + 1]["start"]) - float(notes[i - 1]["end"]) <= RAP_BRIDGE_GAP_S
        ):
            out[i] = True

    # Drop isolated runs shorter than RAP_MIN_RUN notes.
    i = 0
    while i < n:
        if not out[i]:
            i += 1
            continue
        j = i
        while j < n and out[j]:
            j += 1
        if j - i < RAP_MIN_RUN:
            for k in range(i, j):
                out[k] = False
        i = j

    return out


def _flatten_lyrics_words(lyrics_lines: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """Extract sorted timed words ``[{t, end, text}]`` from karaoke lyrics lines."""
    if not lyrics_lines:
        return []
    words: list[dict[str, Any]] = []
    for line in lyrics_lines:
        line_words = line.get("words")
        if isinstance(line_words, list) and line_words:
            for w in line_words:
                txt = str(w.get("text") or "").strip()
                if not txt:
                    continue
                t0 = float(w.get("t", 0.0))
                t1 = float(w.get("end", t0))
                if t1 > t0:
                    words.append({"t": t0, "end": t1, "text": txt})
    words.sort(key=lambda w: w["t"])
    return words


def _segment_note_bars(
    smoothed_midi: np.ndarray,
    conf_track: np.ndarray,
    timed_words: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Quantize voiced frames to semitones and segment into SingStar note bars."""
    n = len(smoothed_midi)
    if n == 0:
        return []

    hop_s = HOP_MS / 1000.0
    voiced = np.isfinite(smoothed_midi)
    # Quantize with semitone hysteresis so natural vibrato near a half-semitone
    # midpoint (e.g. 64.45 <-> 64.55) does not fracture a sustained note.
    q_midi = np.full(n, -1, dtype=np.int32)
    cur_q = -1
    for i in range(n):
        if not voiced[i]:
            cur_q = -1
            continue
        val = float(smoothed_midi[i])
        if cur_q == -1 or abs(val - cur_q) > _HYSTERESIS_SEMITONES:
            cur_q = int(round(val))
        q_midi[i] = cur_q

    # 1. Fill micro-gaps (< 50 ms, i.e., 1 or 2 unvoiced frames) between identical semitones.
    max_merge_frames = int(math.floor((_MERGE_GAP_S - 1e-9) / hop_s))  # 2 frames = 40 ms
    i = 0
    while i < n:
        if q_midi[i] != -1:
            i += 1
            continue
        j = i
        while j < n and q_midi[j] == -1:
            j += 1
        gap_frames = j - i
        if (
            0 < gap_frames <= max_merge_frames
            and i > 0
            and j < n
            and q_midi[i - 1] != -1
            and q_midi[i - 1] == q_midi[j]
        ):
            q_midi[i:j] = q_midi[i - 1]
            # Interpolate pitch & confidence across the tiny bridged gap.
            smoothed_midi[i:j] = 0.5 * (smoothed_midi[i - 1] + smoothed_midi[j])
            conf_track[i:j] = 0.5 * (conf_track[i - 1] + conf_track[j])
        i = j

    # 2. Extract contiguous runs of identical quantized semitone.
    raw_runs: list[tuple[int, int, int]] = []  # (start_frame, end_frame_excl, midi_int)
    i = 0
    while i < n:
        m = int(q_midi[i])
        if m == -1:
            i += 1
            continue
        j = i + 1
        while j < n and int(q_midi[j]) == m:
            j += 1
        raw_runs.append((i, j, m))
        i = j

    # 3. Merge adjacent runs of the same semitone separated by < _SPLIT_GAP_S if any remain.
    split_gap_frames = int(math.ceil((_SPLIT_GAP_S - 1e-9) / hop_s))  # 3 frames = 60 ms
    merged_runs: list[tuple[int, int, int]] = []
    for s, e, m in raw_runs:
        if merged_runs and merged_runs[-1][2] == m and (s - merged_runs[-1][1]) < split_gap_frames:
            ps, _pe, pm = merged_runs[-1]
            merged_runs[-1] = (ps, e, pm)
        else:
            merged_runs.append((s, e, m))

    # 4. Split long sustained notes at aligned word start boundaries when both halves >= 90 ms.
    word_starts = [w["t"] for w in timed_words]
    split_runs: list[tuple[int, int, int]] = []
    min_frames = int(math.ceil((_MIN_NOTE_DURATION_S - 1e-9) / hop_s))  # 5 frames = 100 ms / 0.09s
    for s, e, m in merged_runs:
        dur_s = (e - s) * hop_s
        if dur_s < 0.35 or not word_starts:
            split_runs.append((s, e, m))
            continue
        t_start = s * hop_s
        t_end = e * hop_s
        cuts = [
            int(round(wt / hop_s))
            for wt in word_starts
            if t_start + _MIN_NOTE_DURATION_S <= wt <= t_end - _MIN_NOTE_DURATION_S
        ]
        if not cuts:
            split_runs.append((s, e, m))
            continue
        cur = s
        for c in sorted(set(cuts)):
            if c - cur >= min_frames and e - c >= min_frames:
                split_runs.append((cur, c, m))
                cur = c
        split_runs.append((cur, e, m))

    # 5. Build note dicts, dropping tiny blips (< 90 ms).
    notes: list[dict[str, Any]] = []
    for s, e, m in split_runs:
        t0 = s * hop_s
        t1 = e * hop_s
        if (t1 - t0) < _MIN_NOTE_DURATION_S - 1e-6:
            continue
        seg_midi = smoothed_midi[s:e]
        valid = seg_midi[np.isfinite(seg_midi)]
        if valid.size == 0:
            continue
        midi_float = float(np.median(valid))
        seg_conf = conf_track[s:e]
        conf = float(np.mean(seg_conf[seg_conf > 0])) if np.any(seg_conf > 0) else 0.0
        notes.append(
            {
                "start": round(t0, 3),
                "end": round(t1, 3),
                "midi": int(m),
                "midi_float": round(midi_float, 2),
                "confidence": round(max(0.0, min(1.0, conf)), 3),
                "golden": False,
                "rap": False,
                "text": None,
            }
        )

    # 6. Attach aligned word snippets to the best-overlapping note bar (no duplicate spam).
    if notes and timed_words:
        note_words: list[list[str]] = [[] for _ in notes]
        for w in timed_words:
            wt0, wt1, wtxt = w["t"], w["end"], w["text"]
            best_idx = -1
            best_ov = 0.0
            for idx, note in enumerate(notes):
                if note["start"] >= wt1:
                    break
                if note["end"] <= wt0:
                    continue
                ov = min(note["end"], wt1) - max(note["start"], wt0)
                if ov > best_ov:
                    best_ov = ov
                    best_idx = idx
            if best_idx >= 0 and best_ov > 0.01:
                note_words[best_idx].append(wtxt)
        for idx, words_here in enumerate(note_words):
            if words_here:
                snippet = " ".join(words_here)
                if len(snippet) > 32:
                    snippet = snippet[:31].rstrip() + "…"
                notes[idx]["text"] = snippet

    # 6b. Classify percussive rap / spoken-rhythm notes BEFORE Golden Note promotion
    # so Golden Notes are strictly reserved for sustained melodic singing.
    if notes:
        rap_flags = classify_rap_notes(notes)
        for idx, is_rap in enumerate(rap_flags):
            notes[idx]["rap"] = bool(is_rap)

    # 7. Select SingStar Golden Notes: sustained (>= 0.75 s), high confidence (>= 0.7),
    # melodic (not rap), top ~10-15% ranked by duration * confidence. If a vocal track
    # has many notes (>= 8) but fast phrasing leaves none >= 0.75 s, allow sustained
    # >= 0.50 s melodic phrases.
    if notes:
        qualifying = [
            (idx, (n_item["end"] - n_item["start"]) * n_item["confidence"])
            for idx, n_item in enumerate(notes)
            if not n_item["rap"]
            and (n_item["end"] - n_item["start"]) >= _GOLDEN_MIN_DURATION_S
            and n_item["confidence"] >= _GOLDEN_MIN_CONFIDENCE
        ]
        if not qualifying and len(notes) >= 8:
            qualifying = [
                (idx, (n_item["end"] - n_item["start"]) * n_item["confidence"])
                for idx, n_item in enumerate(notes)
                if not n_item["rap"]
                and (n_item["end"] - n_item["start"]) >= _GOLDEN_FALLBACK_DURATION_S
                and n_item["confidence"] >= 0.72
            ]
        if qualifying:
            qualifying.sort(key=lambda pair: pair[1], reverse=True)
            cap = max(1, min(len(qualifying), int(round(len(notes) * _GOLDEN_MAX_FRACTION))))
            chosen: set[int] = set()
            for idx, _score in qualifying:
                if len(chosen) >= cap:
                    break
                # Avoid immediately adjacent golden notes when enough spaced candidates exist.
                if (idx - 1 in chosen or idx + 1 in chosen) and len(qualifying) > cap + 1:
                    continue
                chosen.add(idx)
            # Fill up to cap if spacing filter skipped too many.
            if len(chosen) < cap:
                for idx, _score in qualifying:
                    if len(chosen) >= cap:
                        break
                    chosen.add(idx)
            for idx in chosen:
                notes[idx]["golden"] = True

    return notes


def _downsample_contour_40ms(smoothed_midi: np.ndarray) -> list[float | None]:
    """Downsample 20 ms pitch contour to 40 ms hop, rounded to 1 decimal place."""
    n = len(smoothed_midi)
    contour: list[float | None] = []
    for i in range(0, n, 2):
        pair = smoothed_midi[i : min(n, i + 2)]
        valid = pair[np.isfinite(pair)]
        if valid.size == 0:
            contour.append(None)
        else:
            contour.append(round(float(np.mean(valid)), 1))
    return contour


def extract_vocal_pitch(
    vocals: np.ndarray,
    sr: int,
    *,
    lyrics_lines: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Extract F0 contour and SingStar note bars from an isolated vocal stem.

    Args:
        vocals: Isolated vocal waveform (mono or stereo ``float32`` numpy array).
        sr: Sample rate of ``vocals`` in Hz.
        lyrics_lines: Optional aligned lyrics lines ``[{t, text, words: [{t, end, text}]}]``
            used to refine note splits at word boundaries and attach lyric labels.

    Returns:
        Dict matching the ``pitch.json`` schema:
        ``{version, hop_ms, min_midi, max_midi, median_midi, notes, contour_midi}``.
    """
    mono_16k = _to_mono_16k(vocals, sr)
    if mono_16k.size == 0:
        return {
            "version": PITCH_VERSION,
            "hop_ms": CONTOUR_HOP_MS,
            "min_midi": 60,
            "max_midi": 60,
            "median_midi": 60.0,
            "notes": [],
            "contour_midi": [],
        }

    cmndf, rms = _compute_cmndf_and_rms(mono_16k)
    db = 20.0 * np.log10(np.maximum(rms, 1e-10))
    peak_db = float(np.percentile(db, 95)) if db.size else -120.0
    if peak_db <= _ENERGY_FLOOR_DBFS:
        # Pure silence / instrumental stem
        return {
            "version": PITCH_VERSION,
            "hop_ms": CONTOUR_HOP_MS,
            "min_midi": 60,
            "max_midi": 60,
            "median_midi": 60.0,
            "notes": [],
            "contour_midi": [None] * ((len(rms) + 1) // 2),
        }

    gate_db = max(peak_db - _ENERGY_REL_DB, _ENERGY_FLOOR_DBFS)
    energy_ok = db > gate_db

    cand_midi, cand_val, cand_count = _extract_candidates(cmndf, energy_ok)
    raw_midi, conf = _viterbi_smooth(cand_midi, cand_val, cand_count)
    smoothed = _median_smooth_voiced(raw_midi, kernel=5)
    timed_words = _flatten_lyrics_words(lyrics_lines)
    notes = _segment_note_bars(smoothed.copy(), conf.copy(), timed_words)
    contour = _downsample_contour_40ms(smoothed)

    if notes:
        note_midis = [n["midi"] for n in notes]
        min_midi = int(min(note_midis))
        max_midi = int(max(note_midis))
        median_midi = round(float(np.median([n["midi_float"] for n in notes])), 2)
    else:
        valid = smoothed[np.isfinite(smoothed)]
        if valid.size > 0:
            min_midi = int(round(float(np.min(valid))))
            max_midi = int(round(float(np.max(valid))))
            median_midi = round(float(np.median(valid)), 2)
        else:
            min_midi, max_midi, median_midi = 60, 60, 60.0

    return {
        "version": PITCH_VERSION,
        "hop_ms": CONTOUR_HOP_MS,
        "min_midi": min_midi,
        "max_midi": max_midi,
        "median_midi": median_midi,
        "notes": notes,
        "contour_midi": contour,
    }


def pitch_summary(pitch_payload: dict[str, Any]) -> dict[str, Any]:
    """Build compact ``pitch_summary`` metadata for ``manifest.json``."""
    notes = pitch_payload.get("notes") or []
    return {
        "note_count": len(notes),
        "golden_count": sum(1 for n in notes if n.get("golden")),
        "min_midi": int(pitch_payload.get("min_midi", 60)),
        "max_midi": int(pitch_payload.get("max_midi", 60)),
        "median_midi": float(pitch_payload.get("median_midi", 60.0)),
    }
