"""BS-RoFormer vocal/instrumental separation and atomic AAC-LC (.m4a) stem encoding.

Uses ``turbo-roformer`` (BS-RoFormer Instrumental Resurrection) with default
``overlap=1.5`` (~24% faster than overlap 2.0 at 29.6 dB SNR):

- On an explicitly enabled RDNA3 worker, runs the same model with FP16
  matrix inputs, FP32 accumulation, residuals, band split and mask.
- On Linux x86_64 with AVX512-BF16 (HomeBox Zen 4), runs ``turbo-roformer``'s
  custom C++ bf16 kernels automatically (~0.56 RTF).
- On Apple Silicon macOS with PyTorch MPS, runs a verified hybrid forward
  (CPU STFT/band-split/iSTFT + MPS fp16 transformer/mask with fp32 residual
  stream): ~5x faster than Mac CPU fp32 at ~69 dB SNR vs exact fp32.
- On other CPUs, runs ``turbo-roformer``'s exact restructured torch path.

Never falls back silently if ``turbo-roformer`` or ``ffmpeg`` is unavailable.
"""
from __future__ import annotations

import logging
import math
import os
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from . import accelerator

log = logging.getLogger(__name__)

SEPARATION_SR = 44100
DEFAULT_OVERLAP = 1.5
DEFAULT_MODEL = "resurrection"
DEFAULT_BITRATE = "192k"
_PEAK = 0.9


class KaraokeDependencyError(RuntimeError):
    """Raised when required Karaoke ML dependencies or tools are missing."""


class KaraokeSeparationError(RuntimeError):
    """Raised when vocal/instrumental separation or stem encoding fails."""


@dataclass(frozen=True)
class SeparationResult:
    mix_sr: int
    instrumental: np.ndarray  # float32 (2, samples)
    vocals: np.ndarray  # float32 (2, samples)
    duration_s: float
    separation_s: float
    backend: str


def decode_stereo_f32(input_path: str | Path, sample_rate: int = SEPARATION_SR) -> np.ndarray:
    """Decode any ffmpeg-readable audio file to contiguous float32 ``(2, n)``."""
    path = Path(input_path)
    if not path.is_file():
        raise KaraokeSeparationError(f"Input audio file does not exist: {path}")
    try:
        proc = subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-nostdin",
                "-i",
                str(path),
                "-vn",
                "-f",
                "f32le",
                "-acodec",
                "pcm_f32le",
                "-ac",
                "2",
                "-ar",
                str(sample_rate),
                "pipe:1",
            ],
            capture_output=True,
            timeout=300,
            check=False,
        )
    except FileNotFoundError as exc:
        raise KaraokeDependencyError("ffmpeg is not installed or not on PATH.") from exc
    except subprocess.TimeoutExpired as exc:
        raise KaraokeSeparationError(f"ffmpeg timed out decoding {path.name}") from exc

    if proc.returncode != 0:
        err = proc.stderr.decode(errors="replace").strip()[-300:]
        raise KaraokeSeparationError(f"ffmpeg failed to decode {path.name}: {err}")

    raw = np.frombuffer(proc.stdout, dtype=np.float32)
    if raw.size < 2:
        raise KaraokeSeparationError(f"Decoded audio is empty: {path.name}")
    usable = raw.size - (raw.size % 2)
    stereo = np.ascontiguousarray(raw[:usable].reshape(-1, 2).T, dtype=np.float32)
    if not np.all(np.isfinite(stereo)):
        raise KaraokeSeparationError(f"Decoded audio contains NaN/inf samples: {path.name}")
    return stereo


def encode_stem_m4a(
    audio_stereo_f32: np.ndarray,
    sr: int,
    out_path: Path | str,
    bitrate: str = DEFAULT_BITRATE,
) -> Path:
    """Atomically encode stereo float32 audio to AAC-LC ``.m4a`` with ``+faststart``.

    Writes to ``<out_path>.part`` and atomically replaces ``out_path`` via
    ``os.replace`` only after ffmpeg succeeds and produces a non-empty file.
    """
    target = Path(out_path)
    target.parent.mkdir(parents=True, exist_ok=True)

    arr = np.asarray(audio_stereo_f32, dtype=np.float32)
    if arr.ndim == 1:
        arr = np.stack([arr, arr], axis=0)
    elif arr.ndim == 2 and arr.shape[0] != 2 and arr.shape[1] == 2:
        arr = arr.T
    if arr.ndim != 2 or arr.shape[0] != 2 or arr.shape[1] == 0:
        raise KaraokeSeparationError(f"Expected non-empty stereo (2, N) audio, got shape {arr.shape}")
    if not np.all(np.isfinite(arr)):
        raise KaraokeSeparationError(f"Stem audio for {target.name} contains NaN/inf samples.")

    # Limit the encoder input to digital full scale.
    clipped = np.clip(arr, -1.0, 1.0)
    interleaved = np.ascontiguousarray(clipped.T, dtype=np.float32).tobytes()
    tmp_path = target.with_name(f"{target.name}.part.{os.getpid()}")

    try:
        proc = subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-nostdin",
                "-y",
                "-f",
                "f32le",
                "-ar",
                str(int(sr)),
                "-ac",
                "2",
                "-i",
                "pipe:0",
                "-vn",
                "-c:a",
                "aac",
                "-b:a",
                str(bitrate),
                # Noise substitution produced isolated, full-scale impulses on
                # quiet vocal consonants and overshoots on isolated drum hits.
                "-aac_pns",
                "0",
                "-movflags",
                "+faststart",
                "-f",
                "mp4",
                str(tmp_path),
            ],
            input=interleaved,
            capture_output=True,
            timeout=300,
            check=False,
        )
        if proc.returncode != 0 or not tmp_path.is_file() or tmp_path.stat().st_size == 0:
            err = proc.stderr.decode(errors="replace").strip()[-300:]
            raise KaraokeSeparationError(f"ffmpeg failed to encode {target.name}: {err}")
        os.replace(tmp_path, target)
        return target
    except FileNotFoundError as exc:
        raise KaraokeDependencyError("ffmpeg is not installed or not on PATH.") from exc
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


class _MpsHybridBSRoformer:
    """Apple Silicon MPS-accelerated forward wrapping ``turbo_roformer.fast.FastBSRoformer``.

    Runs complex STFT / band-split / iSTFT on CPU (MPS complex STFT is slower or
    unsupported on some ops) while executing all 24 axial transformer blocks and
    batched mask MLPs on MPS in ``float16`` with an ``float32`` residual stream
    (~69 dB SNR vs exact CPU fp32, ~5x faster than CPU on Apple Silicon).
    """

    def __init__(self, fast_net: Any, *, dtype: Any = None) -> None:
        import torch

        self._torch = torch
        self.net = fast_net
        self.device = torch.device("mps")
        self.dtype = dtype if dtype is not None else torch.float16
        self.layers = [
            {
                k: (v.to(device=self.device, dtype=self.dtype) if isinstance(v, torch.Tensor) else v)
                for k, v in P.items()
            }
            for P in fast_net.layers
        ]
        self.rot = {k: v.to(self.device) for k, v in fast_net.rot.items()}
        self.final_g = fast_net.final_g.to(self.device)
        self.mask_groups = [
            {
                k: (v.to(device=self.device, dtype=self.dtype) if isinstance(v, torch.Tensor) else v)
                for k, v in g.items()
            }
            for g in fast_net.mask_groups
        ]
        self._tab_cache: dict[tuple[int, int], tuple[Any, Any]] = {}

    def _tables(self, mode: int, length: int) -> tuple[Any, Any]:
        key = (mode, length)
        if key not in self._tab_cache:
            torch = self._torch
            pos = torch.arange(length, dtype=torch.float32, device=self.device)
            ang = pos[:, None] * self.rot[mode][None, :]
            self._tab_cache[key] = (ang.cos().contiguous(), ang.sin().contiguous())
        return self._tab_cache[key]

    def _rope(self, x: Any, c: Any, s: Any) -> Any:
        xf = x.float().unflatten(-1, (32, 2))
        x0, x1 = xf[..., 0], xf[..., 1]
        return self._torch.stack((x0 * c - x1 * s, x1 * c + x0 * s), -1).flatten(-2).to(x.dtype)

    def __call__(self, raw_audio: Any) -> Any:
        torch = self._torch
        F = torch.nn.functional
        m = self.net.model
        dt = self.dtype

        with torch.inference_mode():
            x = raw_audio.float().reshape(2, -1)
            win = m.stft_window_fn()
            st = torch.view_as_real(torch.stft(x, **m.stft_kwargs, window=win, return_complex=True))
            fbins, T = st.shape[1], st.shape[2]
            st = st.permute(1, 0, 2, 3).reshape(1, fbins * 2, T, 2)
            xin = st.permute(0, 2, 1, 3).reshape(1, T, fbins * 2 * 2)
            xb = m.band_split(xin)
            fq = xb.shape[2]

            X = xb.reshape(T * fq, self.net.dim).to(device=self.device, dtype=torch.float32)
            H, DH = self.net.H, self.net.DH

            for P in self.layers:
                mode = P["mode"]
                xn = (X / X.norm(dim=-1, keepdim=True).clamp_min(1e-12)).to(dt)
                qkvg = F.linear(xn, P["W"], P["b"])
                qkv = qkvg[:, : 3 * H * DH].view(T, fq, 3, H, DH)
                g = qkvg[:, 3 * H * DH :].float().sigmoid()
                if mode == 0:
                    qkv = qkv.permute(2, 1, 3, 0, 4)
                    L = T
                else:
                    qkv = qkv.permute(2, 0, 3, 1, 4)
                    L = fq
                c, s = self._tables(mode, L)
                q = self._rope(qkv[0], c, s)
                k = self._rope(qkv[1], c, s)
                v = qkv[2]
                o = F.scaled_dot_product_attention(q, k, v, scale=1.0)
                o = o.permute(2, 0, 1, 3) if mode == 0 else o.permute(0, 2, 1, 3)
                o = (o * g.view(T, fq, H, 1).to(o.dtype)).reshape(T * fq, H * DH)
                X = X + F.linear(o, P["Wo"]).float()

                xn = (X / X.norm(dim=-1, keepdim=True).clamp_min(1e-12)).to(dt)
                h = F.gelu(F.linear(xn, P["W1"], P["b1"]))
                X = X + F.linear(h, P["W2"], P["b2"]).float()

            Xn = (X / X.norm(dim=-1, keepdim=True).clamp_min(1e-12)) * self.final_g
            Xt = Xn.to(dt).view(T, fq, self.net.dim).transpose(0, 1)
            mask = torch.empty(T, self.net.mask_width, dtype=torch.float32, device=self.device)
            for grp in self.mask_groups:
                xb_g = Xt[grp["i0"] : grp["i1"]]
                h = torch.baddbmm(grp["b1"], xb_g, grp["W1"]).tanh_()
                o = torch.baddbmm(grp["b2"], h, grp["W2"])
                din = grp["din"]
                o = (o[..., :din] * o[..., din:].sigmoid()).float()
                nb = grp["i1"] - grp["i0"]
                mask[:, grp["off"] : grp["off"] + nb * din] = o.transpose(0, 1).reshape(T, nb * din)

            mask_cpu = mask.to("cpu")
            mask_c = mask_cpu.view(T, fbins * 2, 2).transpose(0, 1)
            stc = torch.view_as_complex(st[0].contiguous())
            mc = torch.view_as_complex(mask_c.contiguous())
            spec = (stc * mc).view(fbins, 2, T).transpose(0, 1)
            out = torch.istft(spec, **m.stft_kwargs, window=win, return_complex=False)
            if not torch.isfinite(out).all():
                raise KaraokeSeparationError("MPS BS-RoFormer produced non-finite samples.")
            return out.unsqueeze(0)


def _accelerated_forward(
    mix: np.ndarray,
    runner: Callable,
    chunk: int,
    hop: int,
    overlap: float,
    progress_cb: Callable[[int, int], None] | None,
) -> np.ndarray:
    """Share the exact short-clip padding, gain and window schedule across GPUs."""
    import torch
    from turbo_roformer.chunking import chunk_starts, overlap_add, step_for

    n = mix.shape[1]
    if n < chunk and (n % hop or n < 3 * hop):
        target = max(-(-n // hop) * hop, 3 * hop)
        mix = np.pad(mix, ((0, 0), (0, target - n)))
    if progress_cb is not None:
        length = min(chunk, mix.shape[1])
        progress_cb(0, len(chunk_starts(mix.shape[1], length, step_for(length, overlap))))
    peak = float(np.abs(mix).max())
    gain = _PEAK / peak if peak > _PEAK else 1.0
    xt = torch.from_numpy(mix * np.float32(gain) if gain != 1.0 else mix)
    with torch.inference_mode():
        inst = overlap_add(xt, chunk, overlap, runner, progress_cb)
        if gain != 1.0:
            inst.div_(gain)
    return np.ascontiguousarray(inst.numpy()[:, :n], dtype=np.float32)


def separate_audio(
    input_path: str | Path,
    *,
    overlap: float = DEFAULT_OVERLAP,
    threads: int = 8,
    model: str = DEFAULT_MODEL,
    storage_dir: Path | None = None,
    progress_cb: Callable[[int, int], None] | None = None,
) -> SeparationResult:
    """Separate ``input_path`` into stereo 44.1 kHz instrumental and vocal stems.

    Args:
        input_path: Path to source audio file (MP3, FLAC, M4A, WAV, ...).
        overlap: Predictions per sample (default ``1.5``).
        threads: CPU intra-op thread count (physical cores on HomeBox: 8).
        model: ``turbo-roformer`` registry model key (default ``"resurrection"``).
        storage_dir: Storage root containing the local accelerator activation file.
        progress_cb: Optional ``(done_chunks, total_chunks)`` callback.

    Returns:
        :class:`SeparationResult` with ``instrumental`` and ``vocals`` float32
        ``(2, samples)`` arrays at ``44100`` Hz.
    """
    try:
        import torch
        from turbo_roformer import Separator
    except ImportError as exc:
        raise KaraokeDependencyError(
            "turbo-roformer is not installed. Install Karaoke ML dependencies via "
            "'pip install -r api/requirements-karaoke.txt' (or "
            "'pip install \"turbo-roformer @ git+https://github.com/LoggeL/turbo-roformer@v0.1.0\"')."
        ) from exc

    if not math.isfinite(overlap) or overlap < 1.0:
        raise ValueError(f"overlap must be >= 1.0, got {overlap}")

    mix = decode_stereo_f32(input_path, sample_rate=SEPARATION_SR)
    n0 = mix.shape[1]
    duration_s = n0 / SEPARATION_SR

    t0 = time.perf_counter()
    pref = os.getenv("KARAOKE_SEPARATION_DEVICE", "auto").strip().lower()
    endpoint = accelerator.endpoint(storage_dir, pref)
    if endpoint is not None:
        if model != DEFAULT_MODEL:
            raise KaraokeSeparationError("Radeon requires the Resurrection checkpoint")
        # Only overlap-add is local. The model and Vulkan device stay in the
        # isolated accelerator process. Avoid a large OpenMP pool for simple adds.
        torch.set_num_threads(min(2, int(threads)))
        with accelerator.connect(endpoint) as runner:
            instrumental = _accelerated_forward(
                mix, runner, accelerator.CHUNK, accelerator.HOP, overlap, progress_cb,
            )
        backend_label = "turbo-roformer-rdna3-fp16-v1"
    else:
        use_mps = (pref != "cpu" and hasattr(torch.backends, "mps")
                   and torch.backends.mps.is_available())
        if pref == "mps" and not use_mps:
            raise KaraokeDependencyError("KARAOKE_SEPARATION_DEVICE=mps requires Apple MPS")
        sep = Separator(
            model=model,
            precision="fp32" if use_mps else "bf16",
            threads=int(threads),
            backend="torch" if use_mps else "auto",
            progress=False,
        )
        if use_mps:
            mps_runner = _MpsHybridBSRoformer(sep.net, dtype=torch.float16)
            instrumental = _accelerated_forward(
                mix, mps_runner, sep.chunk, sep.hop, overlap, progress_cb,
            )
            torch.mps.synchronize()
            backend_label = "turbo-roformer-mps-fp16"
        else:
            if progress_cb is not None:
                progress_cb(0, sep.n_chunks(n0, float(overlap)))
            instrumental = np.ascontiguousarray(
                sep.separate(mix, sr=SEPARATION_SR, overlap=float(overlap), progress=progress_cb),
                dtype=np.float32,
            )
            backend_label = f"turbo-roformer-{sep.backend}-{sep.precision}"

    if instrumental.shape != mix.shape:
        raise KaraokeSeparationError(f"Expected shape {mix.shape}, received {instrumental.shape}.")
    if not np.all(np.isfinite(instrumental)):
        raise KaraokeSeparationError("Separated instrumental contains NaN or infinite samples.")

    vocals = np.ascontiguousarray(mix - instrumental, dtype=np.float32)
    separation_s = time.perf_counter() - t0

    return SeparationResult(
        mix_sr=SEPARATION_SR,
        instrumental=instrumental,
        vocals=vocals,
        duration_s=round(duration_s, 3),
        separation_s=round(separation_s, 3),
        backend=backend_label,
    )
