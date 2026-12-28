"""Optional MDX inference on the render node passed to the Radeon image."""

from __future__ import annotations

import logging
from collections.abc import Callable
from pathlib import Path

import numpy as np

from .separation import KaraokeDependencyError, KaraokeSeparationError

log = logging.getLogger(__name__)


def load_predictor(path: Path) -> Callable[[np.ndarray], np.ndarray]:
    """Load one network for a single serial queue of stereo windows."""
    weights = path.with_suffix(".bin")
    if path.suffix != ".param" or not path.is_file() or not weights.is_file():
        raise KaraokeDependencyError(
            "KARAOKE_LYRICS_NCNN requires a .param graph and a matching .bin file"
        )
    try:
        import ncnn
    except (ImportError, OSError) as exc:
        raise KaraokeDependencyError(
            "Vulkan separation requires the ncnn runtime"
        ) from exc
    if ncnn.get_gpu_count() < 1:
        raise KaraokeDependencyError("No Vulkan device available for vocal separation")

    net = ncnn.Net()
    net.opt.num_threads = 1
    net.opt.use_vulkan_compute = True
    net.set_vulkan_device(0)
    # Half storage with full precision accumulation won the 780M comparison.
    net.opt.use_fp16_storage = True
    net.opt.use_fp16_arithmetic = False
    if net.load_param(str(path)) or net.load_model(str(weights)):
        raise KaraokeDependencyError("Could not load the ncnn MDX graph or weights")
    if not net.opt.use_vulkan_compute:
        raise KaraokeDependencyError("Vulkan was requested but ncnn disabled it")
    log.info("MDX-Net Vulkan separation on %s", ncnn.get_gpu_info(0).device_name())

    def predict(data: np.ndarray) -> np.ndarray:
        with net.create_extractor() as extractor:
            if extractor.input("in0", ncnn.Mat(data[0]).clone()):
                raise KaraokeSeparationError("Vulkan MDX input rejected")
            status, result = extractor.extract("out0")
            if status:
                raise KaraokeSeparationError(f"Vulkan MDX prediction failed ({status})")
            # The extractor owns the returned Mat.
            return result.numpy()[None].copy()

    return predict
