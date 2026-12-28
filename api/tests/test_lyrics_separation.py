"""Recognition only, including the actual FFT and chunk boundary arithmetic."""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch

import numpy as np

from app.services.karaoke import ASR_SOURCE, ASR_SR, separation, transcription, worker
from app.services.karaoke import lyrics_separation as mdx


class RecognitionSignalTests(unittest.TestCase):
    def test_full_band_window_without_an_instrumental_preserves_the_signal(self):
        audio = np.random.default_rng(42).standard_normal(
            (2, mdx._WINDOW), dtype=np.float32
        )

        def instrumental(channels):
            self.assertEqual(channels.shape, (1, 4, 2560, 256))
            self.assertTrue(channels.flags.c_contiguous)
            self.assertEqual(channels.dtype, np.float32)
            return np.zeros_like(channels)

        actual = mdx._window(audio, instrumental)
        mono = audio.mean(axis=0)
        np.testing.assert_allclose(actual, mono[mdx._MARGIN : -mdx._MARGIN], atol=2e-6)

    def test_channel_order_gain_and_overlap_do_not_shift_the_vocal(self):
        i = np.arange(mdx._WINDOW)
        # Bin-centred signals have no energy at the single omitted Nyquist bin.
        x = np.cos(2 * np.pi * 140 * i / mdx._NFFT).astype(np.float32)
        y = np.sin(2 * np.pi * 161 * i / mdx._NFFT).astype(np.float32)

        def left_as_instrumental(channels):
            result = channels.copy()
            result[0, 2:] = 0
            return result / mdx._GAIN

        actual = mdx._window(np.stack([x, y]), left_as_instrumental)
        np.testing.assert_allclose(actual, y[mdx._MARGIN : -mdx._MARGIN] / 2, atol=1e-6)

    def test_reflection_matches_whole_song_at_short_last_window_without_duplicating_samples(
        self,
    ):
        for n in (1, 100, mdx._STEP, 2 * mdx._STEP + 1):
            audio = np.broadcast_to(np.arange(n, dtype=np.float32), (2, n))
            chunks = (n + mdx._STEP - 1) // mdx._STEP
            expected = np.pad(
                audio[0],
                (mdx._MARGIN, chunks * mdx._STEP + mdx._MARGIN - n),
                mode="reflect",
            )
            progress = []

            def identity(x, _, progress=progress, expected=expected):
                start = len(progress) * mdx._STEP
                np.testing.assert_array_equal(
                    x[0], expected[start : start + mdx._WINDOW]
                )
                return x[0, mdx._MARGIN : -mdx._MARGIN]

            with patch.object(mdx, "_window", side_effect=identity):
                result = mdx._extract(
                    audio,
                    None,
                    lambda i, total, progress=progress: progress.append((i, total)),
                )
            np.testing.assert_array_equal(result, audio[0])
            self.assertEqual(progress, [(i + 1, chunks) for i in range(chunks)])

    def test_no_vocals_do_not_let_the_accompaniment_back_in(self):
        music = np.ones(ASR_SR, dtype=np.float32)
        silence = np.zeros_like(music)
        np.testing.assert_array_equal(mdx._blend(silence, music), silence)
        estimate = silence.copy()
        estimate[: ASR_SR // 2] = 0.25
        mixed = mdx._blend(estimate, music)
        self.assertAlmostEqual(mixed[0], 0.25 * 0.81 + 0.19, places=6)
        np.testing.assert_array_equal(mixed[ASR_SR // 2 :], 0)
        self.assertEqual(mixed.dtype, np.float32)

    def test_broken_separation_cannot_be_used_as_a_valid_transcription(self):
        with (
            patch.dict("os.environ", {"KARAOKE_LYRICS_SEPARATOR": ""}),
            self.assertRaisesRegex(
                separation.KaraokeDependencyError, "KARAOKE_LYRICS_SEPARATOR"
            ),
        ):
            mdx._predictor(2)
        with self.assertRaisesRegex(separation.KaraokeSeparationError, "prediction"):
            mdx._window(
                np.zeros((2, mdx._WINDOW), np.float32),
                lambda x: np.full_like(x, np.nan),
            )

    def test_lyrics_only_worker_never_encodes_stems_or_uses_network_reference(self):
        with tempfile.TemporaryDirectory() as root:
            song = Path(root) / "mock.audio"
            song.touch()
            stream = io.StringIO()
            payload = {
                "source": ASR_SOURCE,
                "synced": True,
                "lines": [],
                "ai_generated": True,
            }
            signal = np.zeros(16000, dtype=np.float32)
            with (
                patch.object(worker, "compute_gate", return_value=nullcontext()),
                patch.object(
                    mdx, "extract_for_recognition", return_value=signal
                ) as extract,
                patch.object(
                    separation,
                    "separate_audio",
                    side_effect=AssertionError("full separation"),
                ),
                patch.object(
                    separation,
                    "encode_stem_m4a",
                    side_effect=AssertionError("stem encoding"),
                ),
                patch.object(
                    transcription, "transcribe_vocals", return_value=payload
                ) as asr,
            ):
                target = worker.run_pipeline(
                    input_path=song,
                    out_dir=Path(root) / "out",
                    track_id="25",
                    artist="Example",
                    title="Title",
                    mode="lyrics",
                    emitter=worker._JsonlEmitter(stream),
                    threads=3,
                )
            self.assertEqual(json.loads(target.read_text()), payload)
            self.assertEqual(list(target.parent.iterdir()), [target])
            self.assertEqual(extract.call_args.kwargs["threads"], 3)
            self.assertIs(asr.call_args.args[0], signal)
            self.assertEqual(asr.call_args.args[1], ASR_SR)
            self.assertIsNone(asr.call_args.kwargs["artist"])
            self.assertIsNone(asr.call_args.kwargs["title"])
            self.assertEqual(
                [json.loads(s)["event"] for s in stream.getvalue().splitlines()],
                ["progress", "progress", "complete"],
            )
