"""On-demand local inference. No network listener, filenames or model selection.

The tiny parent owns the Unix socket. A single child serves one song at a
time and reuses the recorded compute graph between nearby requests. Exiting
after an idle period returns *all* model, shader and allocator memory to the
host. A failed Vulkan context is never reused for another song.
"""

from __future__ import annotations

import logging
import signal
import socket
import time
from pathlib import Path
from typing import TYPE_CHECKING

from .. import accelerator as wire
from .. import private_worker

if TYPE_CHECKING:
    import torch

    from .model import RoFormer

SOCKET_DIR = Path("/run/karaoke")
log = logging.getLogger("karaoke-radeon")


class Session:
    def __init__(self) -> None:
        self.core: RoFormer | None = None
        self.net = None

    def close(self) -> None:
        if self.core is not None:
            self.core.close()
            self.core = None

    def predict(self, pcm: torch.Tensor) -> torch.Tensor:
        import torch
        from turbo_roformer import Separator

        from .model import RoFormer

        frames = pcm.shape[-1] // wire.HOP + 1
        with torch.inference_mode():
            if self.net is None:
                sep = Separator(
                    model="resurrection",
                    precision="fp32",
                    threads=2,
                    backend="torch",
                    progress=False,
                )
                if sep.chunk != wire.CHUNK or sep.hop != wire.HOP:
                    raise RuntimeError("Incompatible Resurrection STFT parameters")
                self.net = sep.net
            if self.core is None or self.core.frames != frames:
                self.close()
                self.core = RoFormer(self.net, frames)
                log.info("Graph ready on %s for %s frames", self.core.gpu.name, frames)
            result = self.core(pcm)
            if result.shape != pcm.shape or not torch.isfinite(result).all():
                raise RuntimeError("Invalid Radeon prediction")
            return result.contiguous()


def process(conn: socket.socket, session: Session) -> None:
    conn.settimeout(wire.TIMEOUT_S)
    start = time.monotonic()
    windows = 0
    while (n := wire.read_header(conn, allow_end=True)) is not None:
        samples = wire.receive_pcm(conn, n)
        import torch

        # A driver stall must not strand every later song. SIGALRM also
        # terminates a child blocked inside native code. The Unix client
        # receives a failed request and the supervisor owns the listener.
        signal.alarm(int(wire.TIMEOUT_S) - 5)
        try:
            result = session.predict(torch.from_numpy(samples))
        finally:
            signal.alarm(0)
        wire.send_pcm(conn, result)
        windows += 1
    log.info("Processed %d windows in %.3f s", windows, time.monotonic() - start)


if __name__ == "__main__":
    private_worker.run(SOCKET_DIR, "app.services.karaoke.rdna3.server", Session, process)
