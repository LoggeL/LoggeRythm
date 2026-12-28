"""Lightweight vocal extraction for word recognition.

Karaoke still produces full-resolution, replayable stems with BS-RoFormer.
This path only needs a mono, 16 kHz recognition signal. It estimates the
instrumental in a fixed MDX-Net window and preserves some original consonants
where the vocal estimate is strong. Never persist this signal as a karaoke stem.

Model: UVR-MDX-NET-Inst_HQ_4, trained by Anjok07 and aufr33 (UVR).
"""

from __future__ import annotations

import logging
import os
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import cache
from pathlib import Path

import numpy as np
from scipy import fft, signal

from . import ASR_SR
from .separation import (
    SEPARATION_SR,
    KaraokeDependencyError,
    KaraokeSeparationError,
    decode_stereo_f32,
)
from .transcription import VAD_FLOOR_DBFS, VAD_HOP, _compute_frame_db

log = logging.getLogger(__name__)
_NFFT = 5120
_BINS = _NFFT // 2  # Trained without Nyquist
_HOP = 1024
_FRAMES = 256
_SHAPE = (1, 4, _BINS, _FRAMES)
_GAIN = 1.019
_WINDOW = (_FRAMES - 1) * _HOP
_MARGIN = 8 * _HOP
_STEP = _WINDOW - 2 * _MARGIN
_Predict = Callable[[np.ndarray], np.ndarray]


def _predictor(threads: int) -> _Predict:
    path = Path(os.environ.get("KARAOKE_LYRICS_SEPARATOR", ""))
    if not path.is_file():
        raise KaraokeDependencyError(
            "KARAOKE_LYRICS_SEPARATOR must point to the local UVR-MDX-NET-Inst_HQ_4 IR"
        )
    try:
        import openvino as ov
    except ImportError as exc:
        raise KaraokeDependencyError(
            "OpenVINO CPU runtime is missing for lyrics separation"
        ) from exc

    core = ov.Core()
    capabilities = core.get_property("CPU", "OPTIMIZATION_CAPABILITIES")
    precision = "bf16" if "BF16" in capabilities else "f32"
    log.info("MDX-Net CPU separation (%s, %d threads)", precision, threads)
    net = core.read_model(str(path))
    net.reshape(list(_SHAPE))
    if tuple(net.output().shape) != _SHAPE:
        raise KaraokeSeparationError("Unexpected MDX-Net model output shape")
    compiled = core.compile_model(
        net,
        "CPU",
        {
            "INFERENCE_NUM_THREADS": threads,
            "NUM_STREAMS": "1",
            "INFERENCE_PRECISION_HINT": precision,
            "PERFORMANCE_HINT": "LATENCY",
            "ENABLE_CPU_PINNING": False,
        },
    )
    request = compiled.create_infer_request()

    def predict(data: np.ndarray) -> np.ndarray:
        # The result is consumed before the next synchronous request.
        return request.infer([data], share_inputs=True, share_outputs=True)[0]

    return predict


@cache
def _analysis_window() -> tuple[np.ndarray, np.ndarray]:
    """The periodic Hann window and its overlap-add power on the kept samples."""
    hann = signal.get_window("hann", _NFFT).astype(np.float32)
    square = hann * hann
    norm = np.zeros(_WINDOW + _NFFT, np.float32)
    for start in range(0, _WINDOW + 1, _HOP):
        norm[start : start + _NFFT] += square
    hann.setflags(write=False)
    norm.setflags(write=False)
    return hann, norm[_BINS + _MARGIN : _BINS + _WINDOW - _MARGIN]


def _window(stereo: np.ndarray, predict: _Predict) -> np.ndarray:
    hann, norm = _analysis_window()
    # Match scipy.signal.stft(boundary="even", padded=False) without a
    # complex stereo window, time axis or per-chunk window construction.
    padded = np.pad(stereo, ((0, 0), (_BINS, _BINS)), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, _NFFT, axis=1)
    spectrum = fft.rfft(frames[:, ::_HOP] * hann)
    spectrum *= np.float32(1 / _BINS)

    # Pack L.real, L.imag, R.real, R.imag directly into the model buffer.
    # Keep both scale steps so BF16 inference receives the same input bits.
    bins = spectrum[:, :, :_BINS].view(np.float32).reshape(2, _FRAMES, _BINS, 2)
    data = np.empty(_SHAPE, np.float32)
    np.multiply(
        bins.transpose(0, 3, 2, 1), _BINS, out=data.reshape(2, 2, _BINS, _FRAMES)
    )
    instrumental = predict(data)
    if instrumental.shape != _SHAPE or not np.isfinite(instrumental).all():
        raise KaraokeSeparationError("Invalid instrumental prediction")
    lr, li, rr, ri = instrumental[0]
    mono = spectrum[0]
    mono += spectrum[1]
    mono *= np.float32(0.5)
    mono[:, :_BINS] -= (((lr + rr) + 1j * (li + ri)) * (_GAIN / _NFFT)).T

    samples = fft.irfft(mono, n=_NFFT)
    samples *= np.float32(_BINS)
    samples *= hann
    combined = np.zeros(_WINDOW + _NFFT, np.float32)
    for i, block in enumerate(samples):
        start = i * _HOP
        combined[start : start + _NFFT] += block
    return combined[_BINS + _MARGIN : _BINS + _WINDOW - _MARGIN] / norm


def _extract(
    stereo: np.ndarray,
    predict: _Predict,
    progress_cb: Callable[[int, int], None] | None,
    *,
    gpu: _Predict | None = None,
) -> np.ndarray:
    if stereo.ndim != 2 or stereo.shape[0] != 2 or not stereo.shape[1]:
        raise KaraokeSeparationError("Expected non-empty stereo audio")
    n = stereo.shape[1]
    chunks = (n + _STEP - 1) // _STEP
    estimate = np.empty(n, dtype=np.float32)

    def process(i: int, infer: _Predict) -> None:
        start = i * _STEP
        # Pad only the first and last windows. Interior windows share the
        # input buffer and discard eight frames on either side at the seam.
        end = min(start + _STEP, n)
        a, b = start - _MARGIN, start + _STEP + _MARGIN
        if 0 <= a and b <= n:
            chunk = stereo[:, a:b]
        else:
            # Reflect against the track, not a cropped tail. A final chunk
            # can be only one sample long and still needs genuine context.
            last = n - 1
            phases = np.arange(a, b) % max(1, 2 * last)
            chunk = stereo[:, last - np.abs(last - phases)]
        estimate[start:end] = _window(chunk, infer)[: end - start]

    if gpu is None:
        for i in range(chunks):
            process(i, predict)
            if progress_cb:
                progress_cb(i + 1, chunks)
        return estimate

    # One request at a time per model. The fixed 2:1 split is repeatable
    # despite different FP16/BF16 rounding. Windows write disjoint samples.
    with ThreadPoolExecutor(1) as cpu_lane, ThreadPoolExecutor(1) as gpu_lane:
        tasks = [
            cpu_lane.submit(process, i, predict)
            if i % 3 == 1
            else gpu_lane.submit(process, i, gpu)
            for i in range(chunks)
        ]
        try:
            for done, task in enumerate(as_completed(tasks), 1):
                task.result()
                if progress_cb:
                    progress_cb(done, chunks)
        finally:
            for task in tasks:
                task.cancel()
    return estimate


def _blend(vocals: np.ndarray, original: np.ndarray) -> np.ndarray:
    """Recover quiet phonemes without filling pauses with accompaniment."""
    db = _compute_frame_db(vocals)
    peak = np.percentile(db, 95)
    if peak <= VAD_FLOOR_DBFS:
        # Never turn an empty vocal estimate back into a voiced mix.
        return vocals
    below_peak = peak - db
    # Fade the 19% mix contribution out between 16 and 26 dB below P95.
    level = np.clip((26.0 - below_peak) / 10.0, 0.0, 1.0)
    anchors = np.arange(len(level))
    out = vocals * np.float32(0.81)
    for start in range(0, len(out), ASR_SR * 10):
        end = min(start + ASR_SR * 10, len(out))
        gain = np.interp(np.arange(start, end) / VAD_HOP, anchors, level)
        out[start:end] += 0.19 * gain * original[start:end]
    return out


def extract_for_recognition(
    input_path: Path,
    *,
    threads: int,
    progress_cb: Callable[[int, int], None] | None = None,
) -> np.ndarray:
    graph = os.environ.get("KARAOKE_LYRICS_NCNN", "").strip()
    gpu: _Predict | None = None
    if not graph:
        predict = _predictor(threads)
    else:
        from .lyrics_vulkan import load_predictor

        if threads > 1:
            gpu = load_predictor(Path(graph))
            predict = _predictor(threads - 1)
        else:
            predict = load_predictor(Path(graph))
    stereo = decode_stereo_f32(input_path, SEPARATION_SR)
    # The FFT pool is local to this thread. Independent hybrid lanes
    # retain SciPy's single-worker default so only their assigned cores run.
    with fft.set_workers(min(4, threads)):
        estimate = _extract(stereo, predict, progress_cb, gpu=gpu)
    del predict, gpu
    original = stereo.mean(axis=0)
    del stereo
    return _blend(
        signal.resample_poly(estimate, ASR_SR, SEPARATION_SR),
        signal.resample_poly(original, ASR_SR, SEPARATION_SR),
    )
