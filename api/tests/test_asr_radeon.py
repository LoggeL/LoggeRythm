"""Wire format, selection, and operator controls without a GPU or a model."""

from __future__ import annotations

import json
import os
import socket
import struct
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np

from app.services.karaoke import ASR_SR, KaraokeTranscriptionError, asr, private_worker
from app.services.karaoke.accelerator import RadeonError
from app.services.karaoke.asr_amd import protocol as wire, server, timing
from scripts import asr_radeon as admin
from scripts import benchmark_vocals
from scripts import karaoke_radeon as separator


class WireTests(unittest.TestCase):
    def setUp(self):
        self.client, self.peer = socket.socketpair()
        for channel in (self.client, self.peer):
            channel.settimeout(3)
            self.addCleanup(channel.close)
        self.session = wire.RemoteSession(self.client)
        self.pcm = np.arange(ASR_SR, dtype=np.float32) / ASR_SR

    def send(self, value):
        data = json.dumps(value).encode()
        self.peer.sendall(wire.HEADER.pack(wire.VERSION, len(data)) + data)

    def test_roundtrip_and_per_window_failure(self):
        chunks = [self.pcm[:2400], self.pcm, self.pcm[:9000]]

        def respond():
            actual = wire.receive(self.peer)
            for x, y in zip(actual, chunks, strict=True):
                np.testing.assert_array_equal(x, y)
            word = wire.Word("größer", 0, 100)
            wire.respond(
                self.peer,
                [wire.Result("", [word]), wire.Truncated(), wire.Result("x", [])],
                wire.Truncated,
            )
            wire.respond(self.peer, [wire.Truncated()], wire.Truncated)
            np.testing.assert_array_equal(wire.receive(self.peer)[0], self.pcm)

        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(respond)
            items = self.session.run_batch(chunks, timestamps="word", return_exceptions=True)
            self.assertEqual(items[0].words, [wire.Word("größer", 0, 100)])
            self.assertIsInstance(items[1], wire.Truncated)
            self.assertEqual(items[2].text, "x")
            with self.assertRaises(wire.Truncated):
                self.session.run(self.pcm, timestamps="word")
            future.result()
        self.client.shutdown(socket.SHUT_WR)
        self.assertIsNone(wire.receive(self.peer))

    def test_chant_repair_uses_the_same_session_and_keeps_good_sibling(self):
        def answer():
            initial = wire.receive(self.peer)
            self.assertEqual([len(x) for x in initial], [ASR_SR, 6 * ASR_SR])
            good = wire.Result("", [wire.Word("eins", 0, 120)])
            wire.respond(self.peer, [good, wire.Truncated()], wire.Truncated)
            repair = wire.receive(self.peer)
            self.assertEqual(len(repair), 2)
            self.assertEqual(sum(map(len, repair)), 6 * ASR_SR)
            wire.respond(self.peer, [good, good], wire.Truncated)

        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(answer)
            w = asr._decode(
                self.session,
                np.zeros(7 * ASR_SR, dtype=np.float32),
                [(0, ASR_SR), (ASR_SR, 7 * ASR_SR)],
                wire.Truncated,
            )
            future.result()
        self.assertEqual([v["t"] for v in w], [0, 1, 4])

    def test_bad_client_frames(self):
        for chunks in (
            [],
            [self.pcm] * (wire.BATCH + 1),
            [np.empty(0)],
            [self.pcm[::2]],
            [self.pcm.reshape(-1, 1)],
            [self.pcm.astype(">f4")],
            [self.pcm.astype("f8")],
            [np.zeros(wire.MAX_SAMPLES + 1, np.float32)],
        ):
            with self.assertRaises(KaraokeTranscriptionError):
                self.session.run_batch(chunks, timestamps="word", return_exceptions=True)
        for tag, n in [(b"LRV1", 1), (wire.VERSION, 0), (wire.VERSION, wire.BATCH + 1)]:
            self.client.sendall(wire.HEADER.pack(tag, n))
            with self.assertRaisesRegex(KaraokeTranscriptionError, "batch header"):
                wire.receive(self.peer)
        for n in (0, wire.MAX_SAMPLES + 1):
            self.client.sendall(wire.HEADER.pack(wire.VERSION, 1) + struct.pack("<I", n))
            with self.assertRaisesRegex(KaraokeTranscriptionError, "window sizes"):
                wire.receive(self.peer)
        self.client.sendall(wire.HEADER.pack(wire.VERSION, 1) + struct.pack("<If", 1, float("nan")))
        with self.assertRaisesRegex(KaraokeTranscriptionError, "Non-finite"):
            wire.receive(self.peer)

    def test_partial_frames_and_other_errors_never_look_like_empty_lyrics(self):
        self.client.sendall(wire.HEADER.pack(wire.VERSION, 1)[:5])
        self.client.shutdown(socket.SHUT_WR)
        with self.assertRaisesRegex(RadeonError, "outstanding"):
            wire.receive(self.peer)
        with self.assertRaisesRegex(RuntimeError, "device failure"):
            wire.respond(self.peer, [RuntimeError("device failure")], wire.Truncated)

    def test_cancelled_upload_releases_connection_without_poisoning_next_job(self):
        # A user can close lyrics in the middle of sending a 12-window batch.
        second, peer = socket.socketpair()
        self.addCleanup(second.close)
        self.addCleanup(peer.close)
        for channel in (second, peer):
            channel.settimeout(3)
        self.client.sendall(wire.HEADER.pack(wire.VERSION, 1) + struct.pack("<If", 4, 0.1))
        self.client.shutdown(socket.SHUT_WR)
        second.sendall(wire.HEADER.pack(wire.VERSION, 1) + struct.pack("<If", 1, 0.5))
        listener = Mock()
        listener.accept.side_effect = [(self.peer, None), (peer, None)]
        session = Mock()
        seen = []

        def process(conn, model):
            seen.extend(wire.receive(conn))
            self.assertIs(model, session)

        with (
            patch.object(private_worker.signal, "signal"),
            patch.object(private_worker.signal, "alarm"),
            patch.object(private_worker.os, "nice"),
            patch.object(private_worker.select, "select", side_effect=[([1],), ([1],), ([],)]),
            self.assertLogs(private_worker.log, "WARNING") as logs,
        ):
            private_worker.serve(listener, lambda: session, process)
        self.assertIn("bytes outstanding", logs.output[0])
        self.assertEqual(len(seen), 1)
        np.testing.assert_array_equal(seen[0], np.array([0.5], dtype=np.float32))
        self.assertTrue(peer.fileno() < 0 and self.peer.fileno() < 0)
        session.close.assert_called_once_with()

    def test_native_failure_terminates_session_and_notifies_caller(self):
        listener = Mock()
        listener.accept.return_value = (self.peer, None)
        session = Mock()
        with (
            patch.object(private_worker.signal, "signal"),
            patch.object(private_worker.signal, "alarm"),
            patch.object(private_worker.os, "nice"),
            patch.object(private_worker.select, "select", return_value=([1], [], [])),
            self.assertRaisesRegex(RuntimeError, "GPU failed"),
        ):
            private_worker.serve(
                listener, lambda: session, Mock(side_effect=RuntimeError("GPU failed"))
            )
        with self.assertRaisesRegex(KaraokeTranscriptionError, "GPU failed"):
            wire._reply(self.client, 1)
        listener.accept.assert_called_once_with()
        session.close.assert_called_once_with()

    def test_invalid_reply(self):
        for tag, size in [
            (wire.VERSION, 0),
            (b"LRV1", 1),
            (wire.VERSION, wire.MAX_REPLY + 1),
            (wire.FAILURE, wire.MAX_ERROR + 1),
        ]:
            self.peer.sendall(wire.HEADER.pack(tag, size))
            with self.assertRaises(KaraokeTranscriptionError):
                wire._reply(self.client, 1)
        self.peer.sendall(wire.HEADER.pack(wire.FAILURE, 6) + b"driver")
        with self.assertRaisesRegex(KaraokeTranscriptionError, "driver"):
            wire._reply(self.client, 1)
        self.peer.sendall(wire.HEADER.pack(wire.VERSION, 3) + b"bad")
        with self.assertRaisesRegex(KaraokeTranscriptionError, "JSON"):
            wire._reply(self.client, 1)
        for bad in (
            [],
            [0],
            [None],
            [["", [None]]],
            [["", [["a", True, 50]]]],
            [["", [[0, 0, 50]]]],
        ):
            self.send(bad)
            with self.assertRaises(KaraokeTranscriptionError):
                wire._reply(self.client, 1)

    def test_truncation_survives_single_clip_inference(self):
        fake = SimpleNamespace(OutputTruncated=wire.Truncated)
        session = server.Session.__new__(server.Session)
        session.core = Mock()
        session.core.run.side_effect = wire.Truncated()
        with patch.dict(sys.modules, transcribe_cpp=fake):
            self.assertIsInstance(session.infer([self.pcm])[0], wire.Truncated)
            session.core.run.side_effect = ValueError("unavailable")
            with self.assertRaisesRegex(ValueError, "unavailable"):
                session.infer([self.pcm])


class TimingTests(unittest.TestCase):
    def setUp(self):
        self.pcm = np.zeros(27 * ASR_SR, np.float32)
        self.span = [(ASR_SR, len(self.pcm))]
        self.words = [
            {"text": "Hey!", "t": 4.3, "end": 4.9},
            {"text": "hey", "t": 6.2, "end": 6.3},
            {"text": "du", "t": 10.45, "end": 10.75},
        ]

    def alternate(self, t):
        a, b, c = self.words
        return [{**a}, {**b, "t": t, "end": t + 0.1}, {**c}]

    def test_move_only_timing_with_two_anchored_votes(self):
        original = [w.copy() for w in self.words]
        with patch.object(
            asr, "_decode", side_effect=[self.alternate(9.7), self.alternate(9.76)]
        ) as retry:
            timing.verify_repeats(None, self.pcm, self.span, self.words, wire.Truncated)
        self.assertEqual(retry.call_count, 2)
        offsets = [c.args[2][0][0] / ASR_SR for c in retry.call_args_list]
        self.assertEqual(offsets, [0.9, 1.1])
        self.assertAlmostEqual(self.words[1]["t"], 9.73)
        self.assertAlmostEqual(self.words[1]["end"], 9.83)
        self.assertEqual(self.words[1]["text"], original[1]["text"])
        self.assertEqual([self.words[0], self.words[2]], [original[0], original[2]])

    def test_no_change_on_inconsistent_or_unanchored_result(self):
        original = [w.copy() for w in self.words]
        shift = self.alternate(9.74)
        shift[0]["t"] += 0.4
        wrong = self.alternate(9.74)
        wrong[2]["text"] = "da"
        for other in (
            [],
            self.alternate(10.1),
            self.alternate(6.2),
            shift,
            wrong,
            self.alternate(10.4),
        ):
            with patch.object(asr, "_decode", side_effect=[self.alternate(9.7), other]):
                timing.verify_repeats(None, self.pcm, self.span, self.words, wire.Truncated)
            self.assertEqual(self.words, original)

    def test_no_cross_window_retiming_or_chant_changes(self):
        with patch.object(asr, "_decode") as retry:
            timing.verify_repeats(
                None,
                self.pcm,
                [(ASR_SR, 8 * ASR_SR), (8 * ASR_SR, 27 * ASR_SR)],
                self.words,
                wire.Truncated,
            )
            self.words[2]["text"] = "hey"
            timing.verify_repeats(None, self.pcm, self.span, self.words, wire.Truncated)
            self.words[2]["text"] = "du"
            self.words[1]["end"] = 6.5
            timing.verify_repeats(None, self.pcm, self.span, self.words, wire.Truncated)
            retry.assert_not_called()

    def test_inference_error_on_check_propagates(self):
        with patch.object(asr, "_decode", side_effect=RadeonError("offline")):
            with self.assertRaisesRegex(RadeonError, "offline"):
                timing.verify_repeats(None, self.pcm, self.span, self.words, wire.Truncated)


class ActivationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.flag = self.root / wire.MARKER
        self.sock = self.root / wire.DIRECTORY / wire.SOCKET_NAME
        self.enterContext(patch.dict(os.environ, KARAOKE_ASR_BACKEND="cpu"))
        self.enterContext(patch.multiple(separator, WORKER_UID=os.getuid(), WORKER_GID=os.getgid()))
        self.probe = self.enterContext(patch.object(admin, "probe"))

    def test_benchmark_rejects_a_cpu_run_labelled_as_gpu(self):
        for path in (self.root, Path("relative")):
            with self.assertRaisesRegex(ValueError, "radeon-storage"):
                benchmark_vocals.require_radeon(path)
        self.flag.write_bytes(b"LRA1\n")
        benchmark_vocals.require_radeon(self.root)

    def test_only_a_valid_opt_in_selects_the_worker(self):
        self.assertIsNone(wire.endpoint(None, "cpu"))
        self.assertIsNone(wire.endpoint(self.root, "cpu"))
        admin.configure(self.root, "prepare")
        self.assertIsNone(wire.endpoint(self.root, "cpu"))
        self.flag.write_bytes(b"LRV1\n")
        with self.assertRaisesRegex(KaraokeTranscriptionError, "marker"):
            wire.endpoint(self.root, "cpu")
        self.flag.unlink()
        self.flag.symlink_to(self.root / "missing")
        with self.assertRaisesRegex(KaraokeTranscriptionError, "marker"):
            wire.endpoint(self.root, "cpu")

    def test_activation_and_rollback_are_independent_from_separation(self):
        other = self.root / ".karaoke-radeon.enabled"
        other.write_bytes(b"LRV1\n")
        admin.configure(self.root, "prepare")
        admin.configure(self.root, "check")
        self.assertFalse(self.flag.exists())
        self.probe.assert_called_once_with(self.sock)
        admin.configure(self.root, "enable")
        self.assertEqual(wire.endpoint(self.root, "cpu"), self.sock)
        self.assertEqual(self.flag.stat().st_mode & 0o777, 0o600)
        inode = self.flag.stat().st_ino
        admin.configure(self.root, "enable")
        self.assertEqual(inode, self.flag.stat().st_ino)
        with self.assertRaisesRegex(KaraokeTranscriptionError, "BACKEND"):
            wire.endpoint(self.root, "vulkan")
        self.sock.parent.rmdir()
        with patch.dict(os.environ, KARAOKE_ASR_BACKEND="vulkan"):
            admin.configure(self.root, "disable")
        admin.configure(self.root, "disable")
        self.assertIsNone(wire.endpoint(self.root, "cpu"))
        self.assertEqual(other.read_bytes(), b"LRV1\n")

    def test_no_cpu_retry_on_worker_error(self):
        admin.configure(self.root, "prepare")
        self.probe.side_effect = RuntimeError("no device")
        with self.assertRaisesRegex(RuntimeError, "no device"):
            admin.configure(self.root, "enable")
        self.assertFalse(self.flag.exists())
        self.flag.write_bytes(wire.VERSION + b"\n")
        with self.assertRaisesRegex(RuntimeError, "no device"):
            admin.configure(self.root, "enable")
        self.assertTrue(self.flag.exists())
        with patch.object(asr, "model_path", side_effect=AssertionError("local model")):
            with self.assertRaisesRegex(KaraokeTranscriptionError, "socket"):
                asr.recognize(np.zeros(ASR_SR, np.float32), threads=8, storage_dir=self.root)

    def test_many_windows_share_one_connection_keep_order_and_handle_single_tail(self):
        self.flag.write_bytes(b"LRA1\n")
        count = 2 * wire.BATCH + 1
        audio = np.repeat(np.arange(count, dtype=np.float32), ASR_SR) / count
        spans = [(i * ASR_SR, (i + 1) * ASR_SR) for i in range(count)]
        session = Mock()

        def result(chunk):
            index = round(float(chunk[0]) * count)
            return wire.Result("", [wire.Word(str(index), 0, 900)])

        session.run_batch.side_effect = lambda chunks, **kwargs: [result(c) for c in chunks]
        session.run.side_effect = lambda chunk, **kwargs: result(chunk)
        with (
            patch.object(asr, "windows", return_value=spans),
            patch.object(asr, "model_path", side_effect=AssertionError("unexpected local model")),
            patch.object(wire, "connect", return_value=nullcontext(session)) as connect,
        ):
            words = asr.recognize(audio, threads=8, storage_dir=self.root)
        connect.assert_called_once_with(self.sock)
        self.assertEqual([len(c.args[0]) for c in session.run_batch.call_args_list], [12, 12])
        self.assertEqual(session.run.call_count, 1)
        self.assertEqual([w["text"] for w in words], [str(i) for i in range(count)])
        self.assertEqual([w["t"] for w in words], list(range(count)))

    def test_loud_failure_for_missing_native_kernels(self):
        fake = SimpleNamespace(backend_available=lambda _: True, library_path=lambda: __file__)
        with (
            patch.dict(sys.modules, transcribe_cpp=fake),
            patch.dict(
                os.environ,
                LGR_ASR_ZEN="1",
                LGR_ASR_PIPELINE="1",
                LGR_ASR_SHADERS=str(self.root),
                KARAOKE_ASR_MODEL=__file__,
                TRANSCRIBE_LIBRARY=__file__,
            ),
            patch.object(server.ctypes, "CDLL") as lib,
        ):
            lib.return_value.lgr_asr_version.return_value = 0
            with self.assertRaisesRegex(RuntimeError, "Radeon recognition library"):
                server.check_native()


if __name__ == "__main__":
    unittest.main()
