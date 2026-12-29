"""Protocol and routing tests. No Vulkan loader, ML weights or GPU required."""

from __future__ import annotations

import contextlib
import os
import socket
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np

from app.services.karaoke import accelerator as wire
from app.services.karaoke import separation
from scripts import karaoke_radeon as admin


class RoutingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.storage = Path(tmp.name)
        self.flag = self.storage / ".karaoke-radeon.enabled"
        self.path = self.storage / ".karaoke-radeon" / "worker.sock"

    def test_operator_controls_activation_independently_of_socket_lifetime(self):
        self.assertIsNone(wire.endpoint(None, "auto"))
        self.assertIsNone(wire.endpoint(self.storage, "auto"))
        self.path.parent.mkdir()
        self.path.touch()
        self.assertIsNone(wire.endpoint(self.storage, "auto"))
        self.assertEqual(self.path, wire.endpoint(self.storage, "radeon"))
        self.path.unlink()
        self.flag.write_bytes(b"LRV1\n")
        self.assertEqual(self.path, wire.endpoint(self.storage, "auto"))
        for override in ("cpu", "mps"):
            self.assertIsNone(wire.endpoint(self.storage, override))
        self.flag.unlink()
        self.assertIsNone(wire.endpoint(self.storage, "auto"))

    def test_invalid_activation_is_not_silently_ignored(self):
        with self.assertRaisesRegex(ValueError, "KARAOKE_SEPARATION_DEVICE"):
            wire.endpoint(self.storage, "typo")
        with self.assertRaisesRegex(wire.RadeonError, "storage-dir"):
            wire.endpoint(None, "radeon")
        self.flag.write_bytes(b"LRV2\n")
        with self.assertRaisesRegex(wire.RadeonError, "marker"):
            wire.endpoint(self.storage, "auto")
        self.flag.unlink()
        self.flag.symlink_to(self.storage / "no-such-file")
        with self.assertRaisesRegex(wire.RadeonError, "marker"):
            wire.endpoint(self.storage, "auto")

    def test_enabled_but_offline_worker_never_runs_the_cpu_model(self):
        self.flag.write_bytes(b"LRV1\n")
        factory = mock.Mock(side_effect=AssertionError("unexpected CPU forward"))
        deps = {"torch": mock.Mock(), "turbo_roformer": SimpleNamespace(Separator=factory)}
        with (
            mock.patch.dict(os.environ, KARAOKE_SEPARATION_DEVICE="auto"),
            mock.patch.dict(sys.modules, deps),
            mock.patch.object(separation, "decode_stereo_f32", return_value=np.zeros((2, 1), np.float32)),
            self.assertRaisesRegex(wire.RadeonError, "Radeon socket"),
        ):
            separation.separate_audio("unused", storage_dir=self.storage)
        factory.assert_not_called()

    def test_explicit_cpu_still_uses_original_separator_and_progress(self):
        self.flag.write_bytes(b"LRV1\n")
        mix = np.array([[0.25, 0.75], [-0.5, 0.25]], np.float32)
        cpu = mock.Mock(backend="kernels", precision="bf16")
        cpu.n_chunks.return_value = 1
        cpu.separate.return_value = mix / 2
        factory = mock.Mock(return_value=cpu)
        cb = mock.Mock()
        with (
            mock.patch.dict(os.environ, KARAOKE_SEPARATION_DEVICE="cpu"),
            mock.patch.dict(
                sys.modules, {"torch": mock.Mock(), "turbo_roformer": SimpleNamespace(Separator=factory)}
            ),
            mock.patch.object(separation, "decode_stereo_f32", return_value=mix),
        ):
            result = separation.separate_audio("unused", storage_dir=self.storage, progress_cb=cb)
        factory.assert_called_once_with(
            model="resurrection", precision="bf16", threads=8, backend="auto", progress=False
        )
        cb.assert_called_once_with(0, 1)
        cpu.separate.assert_called_once_with(mix, sr=44100, overlap=1.5, progress=cb)
        self.assertEqual(result.backend, "turbo-roformer-kernels-bf16")
        np.testing.assert_array_equal(result.instrumental + result.vocals, mix)

    def test_shared_short_clip_padding_gain_and_trim(self):
        # Exercise the adapter around the library's real scheduling contract.
        mix = np.array([[1.25, -0.25], [-0.5, 0.75]], dtype=np.float32)
        progress = []

        def overlap_add(x, chunk, overlap, runner, callback):
            self.assertEqual(x.shape, (2, 3 * wire.HOP))
            self.assertEqual(chunk, wire.CHUNK)
            self.assertEqual(overlap, 1.5)
            self.assertAlmostEqual(float(np.abs(x).max()), 0.9, places=6)
            self.assertEqual(np.count_nonzero(x[:, 2:]), 0)
            callback(1, 1)
            return SimpleNamespace(div_=lambda gain: np.divide(x, gain, out=x), numpy=lambda: x)

        deps = {
            "torch": SimpleNamespace(from_numpy=lambda x: x, inference_mode=contextlib.nullcontext),
            "turbo_roformer.chunking": SimpleNamespace(
                chunk_starts=lambda *args: [0],
                overlap_add=overlap_add,
                step_for=lambda n, ratio: int(n / ratio),
            ),
        }
        with mock.patch.dict(sys.modules, deps):
            pred = separation._accelerated_forward(
                mix,
                mock.Mock(),
                wire.CHUNK,
                wire.HOP,
                1.5,
                lambda i, n: progress.append((i, n)),
            )
        np.testing.assert_allclose(pred, mix, atol=1e-6)
        self.assertEqual(progress, [(0, 1), (1, 1)])


class OperatorTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.storage = Path(tmp.name)
        self.flag = self.storage / ".karaoke-radeon.enabled"
        self.directory = self.storage / ".karaoke-radeon"
        self.enterContext(mock.patch.multiple(admin, WORKER_UID=os.getuid(), WORKER_GID=os.getgid()))
        self.enterContext(mock.patch.dict(os.environ, KARAOKE_SEPARATION_DEVICE="auto"))
        self.probe = self.enterContext(mock.patch.object(admin, "probe", autospec=True))

    def test_check_activation_and_offline_rollback(self):
        admin.configure(self.storage, "prepare")
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o700)
        admin.configure(self.storage, "prepare")
        self.probe.assert_not_called()
        admin.configure(self.storage, "check")
        self.probe.assert_called_once_with(self.directory / "worker.sock")
        self.assertFalse(self.flag.exists())
        admin.configure(self.storage, "enable")
        self.assertEqual(self.flag.read_bytes(), b"LRV1\n")
        self.assertEqual(self.flag.stat().st_mode & 0o777, 0o600)
        inode = self.flag.stat().st_ino
        admin.configure(self.storage, "enable")
        self.assertEqual(inode, self.flag.stat().st_ino)
        self.probe.reset_mock()
        self.directory.rmdir()
        admin.configure(self.storage, "disable")
        admin.configure(self.storage, "disable")
        self.probe.assert_not_called()
        self.assertFalse(self.flag.exists())

    def test_probe_failure_cannot_enable_or_silently_disable(self):
        admin.configure(self.storage, "prepare")
        self.probe.side_effect = wire.RadeonError("probe failed")
        with self.assertRaisesRegex(wire.RadeonError, "probe failed"):
            admin.configure(self.storage, "enable")
        self.assertFalse(self.flag.exists())
        self.flag.write_bytes(b"LRV1\n")
        with self.assertRaisesRegex(wire.RadeonError, "probe failed"):
            admin.configure(self.storage, "enable")
        self.assertEqual(self.flag.read_bytes(), b"LRV1\n")

    def test_never_take_over_an_existing_storage_entry(self):
        self.directory.symlink_to(self.storage, target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError, "private"):
            admin.configure(self.storage, "prepare")
        self.directory.unlink()
        self.directory.mkdir()
        self.directory.chmod(0o755)
        with self.assertRaisesRegex(RuntimeError, "private"):
            admin.configure(self.storage, "enable")
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o755)
        self.flag.write_bytes(b"unexpected")
        for action in ("disable", "enable"):
            with self.assertRaisesRegex(wire.RadeonError, "Invalid"):
                admin.configure(self.storage, action)
        with self.assertRaises(FileExistsError):
            admin.activate(self.flag)
        self.assertEqual(self.flag.read_bytes(), b"unexpected")
        self.assertFalse(list(self.storage.glob(".radeon-probe-*")))
        self.probe.assert_not_called()

    def test_forced_device_disallows_marker_activation(self):
        admin.configure(self.storage, "prepare")
        with (
            mock.patch.dict(os.environ, KARAOKE_SEPARATION_DEVICE="cpu"),
            self.assertRaisesRegex(ValueError, "auto"),
        ):
            admin.configure(self.storage, "enable")
        self.assertFalse(self.flag.exists())
        self.probe.assert_not_called()


class WireTests(unittest.TestCase):
    def setUp(self):
        self.client, self.server = socket.socketpair()
        self.peer = self.enterContext(ThreadPoolExecutor(max_workers=1))
        for channel in (self.client, self.server):
            channel.settimeout(3.0)
            self.addCleanup(channel.close)

    def test_read_exact_handles_partial_writes(self):
        class Fragmented:
            def __init__(self):
                self.parts = iter((b"LR", b"V1", b"\x00", b"\x00\x00\x00"))

            def recv_into(self, dst):
                part = next(self.parts)
                dst[: len(part)] = part
                return len(part)

        buf = bytearray(8)
        self.assertTrue(wire.read_exact(Fragmented(), memoryview(buf)))
        self.assertEqual(buf, b"LRV1\x00\x00\x00\x00")

    def test_stereo_frame_roundtrip_and_clean_eof(self):
        n = 3 * wire.HOP
        pcm = np.arange(n * 2, dtype="<f4").reshape(1, 2, n)
        fake = mock.Mock()
        fake.detach.return_value.numpy.return_value = pcm
        sender = self.peer.submit(wire.send_pcm, self.client, fake)
        self.assertEqual(wire.read_header(self.server), n)
        np.testing.assert_array_equal(wire.receive_pcm(self.server, n), pcm)
        sender.result()
        self.client.shutdown(socket.SHUT_WR)
        self.assertIsNone(wire.read_header(self.server, allow_end=True))
        with self.assertRaisesRegex(wire.RadeonError, "closed"):
            wire.read_header(self.server)

    def test_peer_cannot_choose_arbitrary_buffer_sizes(self):
        for tag, size in [
            (b"LRV0", wire.CHUNK),
            (b"FAIL", 513),
            (b"LRV1", 0),
            (b"LRV1", 2 * wire.HOP),
            (b"LRV1", wire.CHUNK - 1),
            (b"LRV1", wire.CHUNK + wire.HOP),
            (b"LRV1", 2**32 - 1),
        ]:
            self.server.sendall(wire.HEADER.pack(tag, size))
            with self.assertRaisesRegex(wire.RadeonError, "header"):
                wire.read_header(self.client)

    def test_partial_header_is_not_a_clean_eof(self):
        self.client.sendall(b"LR")
        self.client.close()
        with self.assertRaisesRegex(wire.RadeonError, "outstanding"):
            wire.read_header(self.server, allow_end=True)

    def test_rejects_truncated_pcm_and_invalid_samples(self):
        n = 3 * wire.HOP
        pcm = np.zeros((1, 2, n), np.float32)
        pcm[0, 1, -1] = np.nan
        sender = self.peer.submit(self.client.sendall, pcm.tobytes())
        with self.assertRaisesRegex(wire.RadeonError, "Non-finite"):
            wire.receive_pcm(self.server, n)
        sender.result()
        self.client.sendall(b"short")
        self.client.shutdown(socket.SHUT_WR)
        with self.assertRaisesRegex(wire.RadeonError, "outstanding"):
            wire.receive_pcm(self.server, n)

    def test_prediction_error_and_mismatched_response_length_propagate(self):
        self.server.sendall(wire.HEADER.pack(wire.FAILURE, 5) + b"model")
        with self.assertRaisesRegex(wire.RadeonError, "model"):
            wire.read_header(self.client)
        window = np.zeros((1, 2, 3 * wire.HOP), np.float32)
        fake = mock.Mock(shape=window.shape)
        fake.detach.return_value.numpy.return_value = window

        def respond():
            n = wire.read_header(self.server)
            wire.receive_pcm(self.server, n)
            self.server.sendall(wire.HEADER.pack(wire.VERSION, wire.CHUNK))

        reply = self.peer.submit(respond)
        with (
            mock.patch.dict(sys.modules, {"torch": mock.Mock()}),
            self.assertRaisesRegex(wire.RadeonError, "length mismatch"),
        ):
            wire.RemoteModel(self.client)(fake)
        reply.result()
