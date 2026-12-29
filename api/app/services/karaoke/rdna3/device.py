"""Private compute context with short-lived contiguous NumPy / PyTorch buffers."""

from __future__ import annotations

import ctypes as C
import time
from pathlib import Path

import numpy as np


class GPU:
    def __init__(self, base: Path, profile=False):
        self.base = base
        self.lib = C.CDLL(str(base / "libkaraoke.so"))
        self.profile = profile
        self.bufbytes = {}
        self.kernels = {}
        self.labels = []
        self.ready = False
        self.handle = None
        self.bytes = 0
        self.lgr_error = self._symbol("error", C.c_char_p)
        self.lgr_open = self._symbol("open", C.c_void_p)
        self.lgr_close = self._symbol("close", None, C.c_void_p)
        self.lgr_name = self._symbol("name", C.c_char_p, C.c_void_p)
        i, p, n = C.c_int, C.c_void_p, C.c_size_t
        self.lgr_buffer = self._symbol("buffer", i, p, n, i)
        self.lgr_copy = self._symbol("copy", i, p, i, p, n, i)
        self.lgr_kernel = self._symbol("kernel", i, p, p, n)
        self.lgr_begin = self._symbol("begin", i, p, i)
        self.lgr_add = self._symbol("add", i, p, i, p, i, p, i, i, i)
        self.lgr_end = self._symbol("end", i, p)
        self.lgr_run = self._symbol("run", i, p, p, i)
        self.handle = self.lgr_open()
        if not self.handle:
            raise RuntimeError(self.lgr_error().decode())
        self.name = self.lgr_name(self.handle).decode()

    def _symbol(self, key, result, *args):
        fun = getattr(self.lib, "lgr_" + key)
        fun.argtypes = args
        fun.restype = result
        return fun

    def _call(self, func, *args):
        if not self.handle:
            raise RuntimeError("GPU is closed")
        r = func(self.handle, *args)
        if r < 0:
            raise RuntimeError(self.lgr_error().decode())
        return int(r)

    def buffer(self, size, cached=False):
        key = self._call(self.lgr_buffer, size, int(cached))
        self.bufbytes[key] = size
        self.bytes += size
        return key

    def put(self, data, cached=False):
        ix = self.buffer(data.nbytes, cached)
        self.copy(ix, data)
        return ix

    def copy(self, ix, data, download=False):
        if data.nbytes > self.bufbytes[ix]:
            raise ValueError(f"Buffer {ix} exceeds its allocation")
        if isinstance(data, np.ndarray):
            if (
                not data.flags.c_contiguous
                or (download and not data.flags.writeable)
                or data.dtype.hasobject
                or not data.dtype.isnative
            ):
                raise ValueError("Expected C-contiguous native numeric array")
            ptr = data.ctypes.data
        else:
            if data.device.type != "cpu" or not data.is_contiguous():
                raise ValueError("Expected contiguous CPU tensor")
            ptr = data.data_ptr()
        self._call(self.lgr_copy, ix, ptr, data.nbytes, int(download))

    def kernel(self, path):
        if path not in self.kernels:
            shader = (self.base / (path + ".spv")).read_bytes()
            self.kernels[path] = self._call(self.lgr_kernel, shader, len(shader))
        return self.kernels[path]

    def begin(self):
        self._call(self.lgr_begin, int(self.profile))
        self.ready = False
        self.labels.clear()

    def add(self, name, buffers, params, grid):
        if len(grid) != 3 or any(not 0 < x < 2**31 for x in grid) or any(not 0 <= x < 2**32 for x in params):
            raise ValueError(f"Invalid launch for {name}: {grid}, {params}")
        if any(ix not in self.bufbytes for ix in buffers):
            raise ValueError(f"Unknown buffer for {name}")
        if len(params) > 16 or not 1 <= len(buffers) <= 8:
            raise ValueError("Invalid arguments to shader")
        ids = (C.c_int * len(buffers))(*buffers)
        push = (C.c_uint32 * 16)(*params)
        self._call(self.lgr_add, self.kernel(name), ids, len(ids), push, *grid)
        if self.profile:
            self.labels.append(name)

    def end(self):
        self._call(self.lgr_end)
        self.values = np.empty(len(self.labels), np.float64)
        self.ready = True

    def run(self):
        if not self.ready:
            raise RuntimeError("No valid GPU instructions recorded")
        start = time.perf_counter()
        self._call(self.lgr_run, self.values.ctypes.data, self.values.size)
        return time.perf_counter() - start

    def close(self):
        if self.handle:
            self.lgr_close(self.handle)
            self.handle = None

    def __enter__(self):
        return self

    def __exit__(self, typ, val, tb):
        self.close()


def verify_layout(base: Path) -> None:
    """Refuse an incompatible driver before loading a model or returning any sound."""
    with GPU(base) as gpu:
        x = gpu.put(np.arange(256, dtype=np.float16))
        w = gpu.put(np.eye(16, dtype=np.float16))
        codes = np.full(64, 0xFFFF, dtype=np.uint32)
        result = gpu.put(codes, cached=True)
        gpu.begin()
        gpu.add("layout", [x, w, result], [], (1, 1, 1))
        gpu.end()
        gpu.run()
        gpu.copy(result, codes, download=True)
        if codes.any():
            raise RuntimeError(f"Unsupported Wave32 matrix layout on {gpu.name}: {codes.tolist()}")
