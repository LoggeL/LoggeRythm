"""RDNA3 forward for a single Instrumental Resurrection stereo window.

The parent library owns the checkpoint, STFT definition, projection scales,
rotary frequencies and learned mask groups. The GPU executes one recorded
graph between the forward and inverse STFT. Only activations entering matrix
products and their weights are stored as half precision. The residual stream,
band projections, softmax reductions and all mask arithmetic stay float32.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import torch

from .device import GPU, verify_layout

KERNELS = Path("/opt/roformer")


def _pack(matrix: torch.Tensor, *, pairs: bool) -> torch.Tensor:
    """Pack a projection into row-major 16x16 half tiles.

    Interleaving rows 0,8,1,9,... makes one Wave32 lane own eight
    consecutive features for rotary pairs, value tiles or GELU.
    """
    m, k = matrix.shape
    if matrix.dtype != torch.float32 or m % 16 or k % 16:
        raise ValueError(f"Invalid matrix for RDNA3: {matrix.shape}, {matrix.dtype}")
    if pairs:
        matrix = matrix.view(m // 16, 2, 8, k).transpose(1, 2).reshape(m, k)
    tiles = matrix.view(m // 16, 16, k // 16, 16).transpose(1, 2)
    return tiles.half().contiguous().view(-1)


class RoFormer:
    """One context per shape. Call close() before replacing this graph."""

    @torch.inference_mode()
    def __init__(self, net: Any, frames: int, *, base: Path = KERNELS, profile: bool = False):
        if not (
            (net.dim, net.H, net.DH, net.dtype) == (256, 8, 64, torch.float32)
            and [layer["mode"] for layer in net.layers] == [0, 1] * 12
            and net.mask_width == 4100
            and net.mask_dtype == torch.float32
            and 4 <= frames <= 1700
        ):
            raise ValueError("This shader set requires the stereo Resurrection checkpoint")
        self.frames = frames
        self.padded = (frames + 63) // 64 * 64
        self.stft = net.model.stft_kwargs
        self.window = net.model.stft_window_fn()
        verify_layout(base)
        self.gpu = GPU(base, profile=profile)
        try:
            self._workspace()
            self._transformer_weights(net)
            self._band_weights(net)
            self._record()
        except BaseException:
            self.close()
            raise

    def close(self) -> None:
        self.gpu.close()

    def _workspace(self) -> None:
        gpu = self.gpu
        padded, frames = self.padded, self.frames
        # Temporal sequences are 62 bands x padded time. Frequency
        # sequences are real time x 64 bands, including two padding bands.
        tokens = max(padded * 62, frames * 64)
        self.residual = gpu.buffer(padded * 64 * 256 * 4)
        self.gate = gpu.buffer(tokens * 8 * 4)
        self.attended = gpu.buffer(tokens * 512 * 2)
        # QKV die at attention. FF1 and the final two mask projections
        # reuse that storage after a compute barrier. No intermediate
        # tensor or probability matrix crosses the CPU/GPU boundary.
        self.query = self.ff = self.hidden = gpu.buffer(
            max(tokens * 512 * 2, frames * 64 * 1024 * 2, padded * 62 * 1024 * 4)
        )
        self.key = self.features = gpu.buffer(tokens * 512 * 2)
        self.value = self.product = gpu.buffer(max(tokens * 512 * 2, padded * 8200 * 4))
        self.input = gpu.put(np.zeros((padded, 4100), dtype=np.float32))
        self.scales = gpu.buffer(padded * 62 * 4)
        self.mask = gpu.buffer(padded * 4100 * 4, cached=True)
        self.dest = torch.empty((frames, 4100), dtype=torch.float32)

    def _upload(self, tensor: torch.Tensor) -> int:
        if not torch.isfinite(tensor).all():
            raise ValueError("Non-finite RDNA3 model parameter")
        return self.gpu.put(tensor.contiguous())

    def _transformer_weights(self, net: Any) -> None:
        self.offsets: list[dict[str, tuple[int, int]]] = []
        matrices, biases = [], []
        w_offset = b_offset = 0
        for layer in net.layers:
            w = layer["W"]
            if (
                w.shape != (1544, 256)
                or layer["Wo"].shape != (256, 512)
                or layer["W1"].shape != (1024, 256)
                or layer["W2"].shape != (256, 1024)
            ):
                raise ValueError("Invalid Resurrection projection sizes")
            gate = torch.nn.functional.pad(w[1536:], (0, 0, 0, 8))
            block = {}
            for name, weight, bias in (
                ("QK", w[:1024], None),
                ("VALUE", w[1024:1536], None),
                ("GATE", gate, layer["b"][1536:]),
                ("OUT", layer["Wo"], None),
                ("UP", layer["W1"], layer["b1"]),
                ("DOWN", layer["W2"], layer["b2"]),
            ):
                rows = weight.shape[0]
                block[name] = (w_offset, b_offset)
                packed = _pack(weight, pairs=name in ("QK", "VALUE", "UP"))
                matrices.append(packed)
                w_offset += packed.numel() // 8  # uvec4 units
                if bias is not None:
                    if bias.numel() != (8 if name == "GATE" else rows):
                        raise ValueError(f"Invalid {name} bias")
                    biases.append(bias)
                    b_offset += bias.numel()
            self.offsets.append(block)
        self.weights = self._upload(torch.cat(matrices))
        self.biases = self._upload(torch.cat(biases))
        self.rotary = [
            self._upload(torch.stack(net._tables(axis, length), -1))
            for axis, length in enumerate((self.padded, 64))
        ]

    def _band_weights(self, net: Any) -> None:
        split = net.model.band_split
        bands, jobs, matrices, biases = [], [], [], []
        start = 0
        for b, (size, layers) in enumerate(zip(split.dim_inputs, split.to_features, strict=True)):
            norm, linear = layers
            if size % 4 or linear.weight.shape != (256, size):
                raise ValueError("Invalid stereo band projection")
            width = size // 4
            bands.append((start, width))
            for offset in range(0, width * 2, 16):
                jobs.append((start, width, offset, b))
            start += width
            matrices.append(linear.weight.T * (norm.scale * norm.gamma).view(-1, 1))
            biases.append(linear.bias)
        if start != 1025 or len(bands) != 62:
            raise ValueError("Unexpected number of spectral bands")
        self.job_count = len(jobs)
        self.bands = self.gpu.put(np.asarray(bands, dtype=np.uint32))
        self.jobs = self.gpu.put(np.asarray(jobs, dtype=np.uint32))
        self.in_weight = self._upload(torch.cat(matrices))
        self.in_bias = self._upload(torch.cat(biases))
        self.gamma = self._upload(net.final_g)
        self.mask_params = {}
        for name, size in (("W1", 62 * 256 * 1024), ("b1", 62 * 1024), ("W2", 1024 * 8200), ("b2", 8200)):
            packed = torch.cat([group[name].flatten() for group in net.mask_groups])
            if packed.numel() != size:
                raise ValueError(f"Unexpected Resurrection mask shape: {name}")
            self.mask_params[name] = self._upload(packed)

    def _record(self) -> None:
        gpu = self.gpu
        t, p = self.frames, self.padded
        tables = [self.bands, self.scales, self.jobs]
        gpu.begin()
        gpu.add("BIN_SCALE", [self.input, self.bands, self.scales], [t, p], (p // 4, 62, 1))
        gpu.add(
            "PROJECT",
            [self.input, self.in_weight, self.in_bias, self.residual, *tables],
            [t, p],
            (4, p // 32, 64),
        )
        for i in range(24):
            temporal = i % 2 == 0
            length, pad, sequences = (t, p, 62 * 8) if temporal else (62, 64, t * 8)
            tokens = p * 62 if temporal else t * 64
            # HEADS uses one consecutive pack of Q, K, V and gate weights.
            # The bias offset at the start of QK is the first gate bias.
            offsets = self.offsets[i]
            gpu.add(
                "HEADS",
                [
                    self.residual,
                    self.weights,
                    self.biases,
                    self.query,
                    self.key,
                    self.value,
                    self.gate,
                    self.rotary[i % 2],
                ],
                [t, p, int(temporal), i, *offsets["QK"]],
                (tokens // 16, 1, 1),
            )
            gpu.add(
                "TEMPORAL" if temporal else "FREQUENCY",
                [self.query, self.key, self.value, self.attended, self.gate],
                [length, pad],
                (pad // 32, sequences, 1),
            )
            gpu.add(
                "OUT",
                [self.attended, self.weights, self.biases, self.residual],
                [t, p, int(temporal), i, *offsets["OUT"]],
                (2, tokens // 64, 1),
            )
            # Both feed-forward steps operate in time-major order, 32 tokens
            # per group. They always consume t * 64 tokens, not padded time.
            gpu.add(
                "EXPAND",
                [self.residual, self.weights, self.biases, self.ff],
                [t, p, 0, i, *offsets["UP"]],
                (t * 2, 1, 1),
            )
            gpu.add(
                "DOWN",
                [self.ff, self.weights, self.biases, self.residual],
                [t, p, 0, i, *offsets["DOWN"]],
                (2, t * 2, 1),
            )
        param = self.mask_params
        gpu.add("MASK_NORM", [self.residual, self.gamma, self.features], [t, p], (p // 4, 62, 1))
        gpu.add(
            "HIDDEN",
            [self.features, param["W1"], param["b1"], self.hidden, *tables],
            [t, p],
            (16, p // 64, 62),
        )
        gpu.add(
            "FINISH",
            [self.hidden, param["W2"], param["b2"], self.product, *tables],
            [t, p],
            (1, p // 32, self.job_count),
        )
        gpu.add("GLU", [self.product, self.bands, self.mask], [t, p], (p // 4, 62, 1))
        gpu.end()

    @torch.inference_mode()
    def __call__(self, window: torch.Tensor) -> torch.Tensor:
        spec = torch.stft(window.reshape(2, -1), **self.stft, window=self.window, return_complex=True)
        if spec.shape != (2, 1025, self.frames) or spec.dtype != torch.complex64:
            raise ValueError(f"Unexpected STFT: {spec.shape}, {spec.dtype}")
        bins = spec.permute(2, 1, 0).contiguous()
        self.gpu.copy(self.input, bins)
        self.gpu.run()
        self.gpu.copy(self.mask, self.dest, download=True)
        masked = bins * torch.view_as_complex(self.dest.view(self.frames, 1025, 2, 2))
        audio = torch.istft(
            masked.permute(2, 1, 0).contiguous(), **self.stft, window=self.window, return_complex=False
        )
        return audio.unsqueeze(0)
