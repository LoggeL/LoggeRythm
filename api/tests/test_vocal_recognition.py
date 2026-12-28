"""Small numeric and decoder regressions. No model or native library required."""

from __future__ import annotations

import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np

from app.services.karaoke import ASR_SR as SR
from app.services.karaoke import KaraokeTranscriptionError, asr


class Truncated(Exception):
    pass


def result(text="Test", a=100, b=400):
    return SimpleNamespace(
        text=text, words=[SimpleNamespace(text=text, t0_ms=a, t1_ms=b)]
    )


class VocalRecognitionTests(unittest.TestCase):
    def test_device_is_explicit_and_unavailable_gpu_is_never_silently_replaced(self):
        audio = np.zeros(SR, dtype="f4")
        binding = Mock(OutputTruncated=Truncated)
        with (
            patch.dict("os.environ", {"KARAOKE_ASR_BACKEND": "auto"}),
            patch.dict(sys.modules, {"transcribe_cpp": binding}),
            patch.object(asr, "model_path", return_value=__file__),
        ):
            with self.assertRaisesRegex(KaraokeTranscriptionError, "cpu or vulkan"):
                asr.recognize(audio, threads=2)
            os.environ["KARAOKE_ASR_BACKEND"] = "vulkan"
            binding.backend_available.return_value = False
            with self.assertRaisesRegex(KaraokeTranscriptionError, "unavailable"):
                asr.recognize(audio, threads=2)
            binding.Model.assert_not_called()
            binding.backend_available.return_value = True
            with patch.object(binding, "Model") as factory:
                model = factory.return_value.__enter__.return_value
                model.device.kind = "cpu"
                with self.assertRaisesRegex(KaraokeTranscriptionError, "loaded cpu"):
                    asr.recognize(audio, threads=2)
                factory.assert_called_once_with(__file__, backend="vulkan")
                model.session.assert_not_called()
                session = model.session.return_value.__enter__.return_value
                session.run.return_value = result()
                model.device.kind = "vulkan"
                self.assertEqual(asr.recognize(audio, threads=2)[0]["text"], "Test")
                model.session.assert_called_once_with(n_threads=2)
                os.environ.pop("KARAOKE_ASR_BACKEND")
                model.device.kind = "cpu"
                asr.recognize(audio, threads=2)
                factory.assert_called_with(__file__, backend="cpu")

    def test_partition_covers_every_sample_once_even_around_thresholds(self):
        for size in (
            1,
            200,
            28 * SR,
            28 * SR + 1,
            48 * SR,
            60 * SR,
            153 * SR + 31,
            419 * SR,
        ):
            with self.subTest(size=size):
                spans = asr.windows(np.zeros(size, np.float32))
                self.assertEqual(spans[0][0], 0)
                self.assertEqual(spans[-1][1], size)
                self.assertEqual([a for a, _ in spans[1:]], [b for _, b in spans[:-1]])
                self.assertTrue(all(0 < b - a <= 28 * SR for a, b in spans))

    def test_quiet_cut_avoids_a_loud_syllable_even_if_it_is_at_the_midpoint(self):
        audio = np.ones(48 * SR, dtype="f4")
        audio[22 * SR : 23 * SR] = 0.0
        spans = asr.windows(audio)
        self.assertEqual(len(spans), 2)
        self.assertLessEqual(spans[0][1] / SR, 23)
        self.assertGreaterEqual(spans[0][1] / SR, 22)

    def test_only_the_broken_window_is_split_and_times_stay_absolute(self):
        samples = np.zeros(48 * SR, np.float32)
        spans = [(0, 24 * SR), (24 * SR, 48 * SR)]
        for damaged in (
            Truncated(),
            result("a" * 65),
            result(a=-1),
            result(b=50000),
            result(b=float("nan")),
            result(" "),
            SimpleNamespace(words=[], text="x"),
        ):
            with self.subTest(damaged=damaged):
                session = Mock()
                session.run_batch.side_effect = [
                    [result(), damaged],
                    [result("A"), result("B")],
                ]
                words = asr._decode(session, samples, spans, Truncated)
                self.assertEqual([w["text"] for w in words], ["Test", "A", "B"])
                self.assertEqual([w["t"] for w in words], [0.1, 24.1, 36.1])
                self.assertEqual(session.run_batch.call_count, 2)
                self.assertEqual(
                    sum(map(len, session.run_batch.call_args.args[0])), 24 * SR
                )
                self.assertTrue(
                    all(
                        np.shares_memory(samples, x)
                        for x in session.run_batch.call_args.args[0]
                    )
                )
                session.run.assert_not_called()

    def test_a_decoder_loop_with_valid_times_is_rechecked_not_deduplicated(self):
        samples = np.zeros(24 * SR, np.float32)
        loop = SimpleNamespace(
            text="La " * 100,
            words=[
                result("La," if i % 2 else "la", i * 170, (i + 1) * 170).words[0]
                for i in range(100)
            ],
        )
        session = Mock()
        session.run.return_value = loop
        chant = SimpleNamespace(text="La " * 14, words=loop.words[:14])
        session.run_batch.return_value = [chant, result("Ende")]
        words = asr._decode(session, samples, [(0, 24 * SR)], Truncated)
        self.assertEqual(len(words), 15)
        self.assertEqual([w["text"] for w in words[:14]], ["la", "La,"] * 7)
        self.assertEqual(words[-1]["t"], 12.1)
        session.run_batch.assert_called_once()

    def test_repeated_chant_can_exhaust_only_one_half_again(self):
        samples = np.zeros(48 * SR, np.float32)
        session = Mock()
        session.run_batch.side_effect = [
            [result("Intro"), Truncated()],
            [result("La"), Truncated()],
            [result("La"), result("Outro")],
        ]
        words = asr._decode(
            session, samples, [(0, 24 * SR), (24 * SR, 48 * SR)], Truncated
        )
        self.assertEqual([w["text"] for w in words], ["Intro", "La", "La", "Outro"])
        self.assertEqual([w["t"] for w in words], [0.1, 24.1, 36.1, 42.1])
        self.assertEqual(
            [
                [len(chunk) // SR for chunk in c.args[0]]
                for c in session.run_batch.call_args_list
            ],
            [[24, 24], [12, 12], [6, 6]],
        )

    def test_repair_budget_is_bounded_even_for_long_windows(self):
        session = Mock()
        session.run.side_effect = Truncated()
        session.run_batch.return_value = [result(), Truncated()]
        with self.assertRaisesRegex(KaraokeTranscriptionError, "Token budget"):
            asr._decode(
                session, np.zeros(40 * SR, np.float32), [(0, 40 * SR)], Truncated
            )
        self.assertEqual(session.run_batch.call_count, 2)

    def test_real_decode_failures_are_not_replaced_with_partial_output(self):
        for second in (
            [result(), Truncated()],
            [SimpleNamespace(words=[], text="")] * 2,
        ):
            session = Mock()
            session.run.side_effect = Truncated()
            session.run_batch.return_value = second
            with self.assertRaises(KaraokeTranscriptionError):
                asr._decode(
                    session,
                    np.zeros(8 * SR, np.float32),
                    [(0, 8 * SR)],
                    Truncated,
                )
            self.assertEqual(session.run_batch.call_count, 1)
        session.run_batch.return_value = [result(), RuntimeError("model error")]
        with self.assertRaisesRegex(RuntimeError, "model error"):
            asr._decode(
                session,
                np.zeros(8 * SR, np.float32),
                [(0, 4 * SR), (4 * SR, 8 * SR)],
                Truncated,
            )

    def test_rejects_bad_audio_or_missing_weights_before_loading_libraries(self):
        with patch.object(asr, "model_path", return_value=""):
            for audio in [
                np.zeros((2, 32)),
                np.array([]),
                np.array([np.inf]),
                np.array([np.nan]),
            ]:
                with self.assertRaisesRegex(KaraokeTranscriptionError, "mono"):
                    asr.recognize(audio, threads=2)
            with self.assertRaisesRegex(KaraokeTranscriptionError, "KARAOKE_ASR_MODEL"):
                asr.recognize(np.zeros(2400, np.float32), threads=2)
