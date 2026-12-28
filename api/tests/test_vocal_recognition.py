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

    def test_runaway_text_without_times_gets_one_uniform_short_batch(self):
        session = Mock()
        runaway = SimpleNamespace(words=[], text="ta " * 220)
        session.run.side_effect = Truncated()
        session.run_batch.side_effect = [
            [result("Intro"), runaway],
            [runaway, result("Ende")],
            [result("La"), result("La"), result("La")],
        ]
        words = asr._decode(
            session, np.zeros(24 * SR, np.float32), [(0, 24 * SR)], Truncated
        )
        self.assertEqual(
            [w["text"] for w in words], ["Intro", "La", "La", "La", "Ende"]
        )
        self.assertEqual([w["t"] for w in words], [0.1, 12.1, 14.1, 16.1, 18.1])
        self.assertEqual(
            [len(chunk) for chunk in session.run_batch.call_args.args[0]], [2 * SR] * 3
        )

    def test_final_short_batch_rejects_missing_or_broken_parts(self):
        runaway = SimpleNamespace(words=[], text="ta " * 220)
        for bad in (
            SimpleNamespace(words=[], text=""),
            runaway,
            Truncated(),
            result(b=5000),
        ):
            with self.subTest(bad=bad):
                session = Mock()
                session.run.return_value = runaway
                session.run_batch.return_value = [result("La"), bad, result("La")]
                with self.assertRaises(KaraokeTranscriptionError):
                    asr._decode(
                        session,
                        np.zeros(6 * SR, np.float32),
                        [(0, 6 * SR)],
                        Truncated,
                        splits_left=0,
                    )
                self.assertEqual(session.run_batch.call_count, 1)

    def test_short_untimed_text_is_not_a_runaway_loop(self):
        session = Mock()
        session.run.return_value = SimpleNamespace(words=[], text="without times")
        with self.assertRaisesRegex(KaraokeTranscriptionError, "no word timestamps"):
            asr._decode(
                session,
                np.zeros(6 * SR, np.float32),
                [(0, 6 * SR)],
                Truncated,
                splits_left=0,
            )
        session.run_batch.assert_not_called()

    def test_short_gap_recheck_can_repair_one_truncated_half(self):
        samples = np.zeros(13 * SR, np.float32)
        session = Mock()
        session.run.side_effect = Truncated()
        session.run_batch.side_effect = [
            [result("Anfang"), Truncated()],
            [result("Mitte"), result("Ende")],
        ]
        words = asr._decode(session, samples, [(3 * SR, 13 * SR)], Truncated)
        self.assertEqual([w["text"] for w in words], ["Anfang", "Mitte", "Ende"])
        self.assertEqual([w["t"] for w in words], [3.1, 8.1, 10.6])
        self.assertEqual(
            [
                [len(chunk) / SR for chunk in c.args[0]]
                for c in session.run_batch.call_args_list
            ],
            [[5, 5], [2.5, 2.5]],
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
        for seconds, second, attempts in (
            (7, [result(), Truncated()], 1),
            (8, [result(), Truncated()], 2),
            (8, [SimpleNamespace(words=[], text="")] * 2, 1),
        ):
            session = Mock()
            session.run.side_effect = Truncated()
            session.run_batch.return_value = second
            with self.assertRaises(KaraokeTranscriptionError):
                asr._decode(
                    session,
                    np.zeros(seconds * SR, np.float32),
                    [(0, seconds * SR)],
                    Truncated,
                )
            self.assertEqual(session.run_batch.call_count, attempts)
        session.run_batch.return_value = [result(), RuntimeError("model error")]
        with self.assertRaisesRegex(RuntimeError, "model error"):
            asr._decode(
                session,
                np.zeros(8 * SR, np.float32),
                [(0, 4 * SR), (4 * SR, 8 * SR)],
                Truncated,
            )

    @staticmethod
    def _phrase(*tokens, delay=100):
        return SimpleNamespace(
            text=" ".join(tokens),
            words=[
                SimpleNamespace(
                    text=text, t0_ms=delay + 1000 * i, t1_ms=delay + 1000 * i + 300
                )
                for i, text in enumerate(tokens)
            ],
        )

    def test_recovers_a_sustained_gap_only_where_two_cuts_agree(self):
        audio = np.full(SR * 10, 0.075, dtype=np.float32)
        words = [
            {"t": 0.0, "end": 1.0, "text": "vor"},
            {"t": 9.0, "end": 9.8, "text": "nach"},
        ]
        session = Mock()
        session.run.return_value = self._phrase("A,", "B", "C", "D", "E", "F", "G", "H")
        session.run_batch.return_value = [
            self._phrase("a", "b", "c", "d"),
            self._phrase("e", "f", "g", "x"),
        ]
        asr._recover_gaps(session, audio, words, Truncated)
        self.assertEqual(
            [w["text"] for w in words],
            ["vor", "A,", "B", "C", "D", "E", "F", "G", "H", "nach"],
        )
        self.assertAlmostEqual(words[1]["t"], 1.1)
        self.assertAlmostEqual(words[-2]["end"], 8.4)
        self.assertTrue(np.shares_memory(audio, session.run.call_args.args[0]))
        self.assertEqual(
            [len(x) for x in session.run_batch.call_args.args[0]], [4 * SR, 4 * SR]
        )

    def test_ignores_silence_low_bleed_intros_outros_and_timestamp_spikes(self):
        samples = np.ones(72 * SR, np.float32)
        samples[10 * SR : 18 * SR] = 0.04
        samples[19 * SR : 28 * SR] = 0
        # A forward spike has a later word inside the apparent gap.
        words = [
            {"t": t, "end": t + 1, "text": "A"} for t in (9, 18, 28, 40, 30, 31, 61)
        ]
        for wave in (samples, np.full_like(samples, 0.0001)):
            self.assertEqual(asr._active_gaps(wave, words), [])

    def test_does_not_add_spurious_gaps_on_inconsistent_timing_wording_or_loops(self):
        audio = np.ones(10 * SR, np.float32)
        words = [
            {"t": 0.0, "end": 1.0, "text": "vor"},
            {"t": 9.0, "end": 9.8, "text": "nach"},
        ]
        phrase = self._phrase
        whole = phrase("a", "b", "c", "d", "e", "f", "g", "h")
        for first, left, right in [
            (whole, phrase("m", "n", "o", "p"), phrase("w", "x", "y", "z")),
            (
                whole,
                phrase("a", "b", "c", delay=1100),
                phrase("e", "f", "g", delay=1100),
            ),
            (phrase(*("a",) * 8), phrase(*("a",) * 4), phrase(*("a",) * 4)),
            (phrase(), phrase("a", "b"), phrase("f", "g")),
        ]:
            session = Mock()
            session.run.return_value = first
            session.run_batch.return_value = [left, right]
            asr._recover_gaps(session, audio, words, Truncated)
            self.assertEqual(len(words), 2)
        session.run_batch.assert_not_called()

    def test_recovers_both_ends_only_after_repeating_with_vocal_context(self):
        audio = np.full(SR * 24, 0.07, dtype=np.float32)
        middle = [{"t": t, "end": t + 1, "text": "OK"} for t in range(8, 16)]
        words = middle.copy()
        session = Mock()
        ending = self._phrase("A", "B", "C", "D", delay=2600)
        ending.words.insert(0, result("OK").words[0])
        opening = self._phrase("E", "F", "G", "H")
        opening.words.append(result("OK", a=8100, b=8500).words[0])
        session.run.side_effect = [
            self._phrase("a", "b", "c", "d!"),
            ending,
            self._phrase("e", "f", "g", "h"),
            opening,
        ]
        asr._recover_gaps(session, audio, words, Truncated)
        self.assertEqual(words[4:-4], middle)
        self.assertEqual([w["text"] for w in words[:4]], ["e", "f", "g", "h"])
        self.assertEqual([w["t"] for w in words[:4]], [0.1, 1.1, 2.1, 3.1])
        self.assertEqual([w["text"] for w in words[-4:]], ["a", "b", "c", "d!"])
        self.assertEqual([w["t"] for w in words[-4:]], [16.1, 17.1, 18.1, 19.1])
        self.assertEqual(
            [len(c.args[0]) / SR for c in session.run.call_args_list],
            [8, 10.5, 8, 10.5],
        )
        session.run_batch.assert_not_called()

    def test_instrumental_edges_require_distinct_words_and_matching_times(self):
        audio = np.ones(16 * SR, np.float32)
        original = [{"t": t, "end": t + 1, "text": "ok"} for t in range(8)]
        phrase = self._phrase("a", "b", "c", "d")
        short = self._phrase("a", "b", "c", "d")
        for w in short.words:
            w.t0_ms /= 5
            w.t1_ms /= 5
        for calls in (
            [self._phrase()],
            [short],
            [self._phrase("a", "b", "a", "b")],
            [phrase, self._phrase("a", "b", "c", "z", delay=2600)],
            [phrase, self._phrase("a", "b", "c", "d", delay=3400)],
        ):
            session = Mock()
            session.run.side_effect = calls
            words = original.copy()
            asr._recover_gaps(session, audio, words, Truncated)
            self.assertEqual(words, original)
            self.assertEqual(session.run.call_count, len(calls))

    def test_edge_probes_are_local_and_do_not_displace_internal_gaps(self):
        audio = np.ones(100 * SR, np.float32)
        times = (20, 21, 33, 35, 54, 55, 66, 67, 68, 69)
        words = [{"t": t, "end": t + 1, "text": "ok"} for t in times]
        spans = asr._active_gaps(audio, words)
        self.assertEqual(
            [(i, s / SR, e / SR) for i, s, e in spans],
            [(4, 36, 54), (2, 22, 33), (0, 10, 20), (10, 70, 80)],
        )
        audio[10 * SR : 20 * SR] = 0.03
        audio[70 * SR : 80 * SR] = 0
        self.assertEqual(asr._active_gaps(audio, words), spans[:2])

    def test_gap_check_bounds_extra_work_and_reports_runtime_errors(self):
        audio = np.ones(60 * SR, np.float32)
        words = [{"t": t, "end": t + 1, "text": "A"} for t in (0, 10, 26, 38, 47)]
        session = Mock()
        session.run.return_value = self._phrase()
        asr._recover_gaps(session, audio, words, Truncated)
        self.assertEqual(
            sorted(len(c.args[0]) // SR for c in session.run.call_args_list), [11, 15]
        )
        session.run.side_effect = RuntimeError("device lost")
        with self.assertRaisesRegex(RuntimeError, "device lost"):
            asr._recover_gaps(session, audio, words, Truncated)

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
