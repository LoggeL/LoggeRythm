"""Unit tests for the Karaoke ML/DSP backend pipeline.

Covers:
1. ``compute_gate`` cross-process exclusive ``flock`` serialization.
2. FFT-YIN pitch tracking accuracy (within ±0.2 semitones across C3..A5),
   harmonic-rich vocal synthesis + octave-jump resistance, SingStar note-bar
   segmentation, word-boundary splitting + label attachment, Golden Note
   selection, and 40 ms contour downsampling.
3. Energy VAD packing and exact timestamp round-trip remapping (including
   words spanning pauses / gaps).
4. LRC-banded CTC Viterbi alignment preventing chorus jumps on repeated phrases.
5. Reference-to-ASR alignment for BOTH synced AND plain LRCLIB lyrics.
6. Loud failure on missing transcription backends (no silent fallback).
7. Stem ``encode_stem_m4a`` atomic AAC-LC output + ffprobe verification.
8. Worker subprocess JSONL protocol, pure stdout hygiene, atomic manifest,
   and loud error event on failure.
"""
from __future__ import annotations

import json
import math
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from app.services.compute_gate import LOCK_FILENAME, compute_gate
from app.services.karaoke import pitch, separation, transcription, worker


def _synth_voice_note(
    freq_hz: float,
    dur_s: float,
    sr: int = 16000,
    *,
    amp: float = 0.5,
    vibrato_hz: float = 0.0,
    vibrato_cents: float = 0.0,
    harmonics: tuple[float, ...] = (1.0, 0.55, 0.30, 0.15),
) -> np.ndarray:
    """Synthesize a harmonic vocal-like tone with optional vibrato and smooth envelope."""
    n = int(round(dur_s * sr))
    t = np.arange(n, dtype=np.float64) / sr
    if vibrato_hz > 0 and vibrato_cents > 0:
        inst_freq = freq_hz * (2.0 ** ((vibrato_cents / 1200.0) * np.sin(2.0 * np.pi * vibrato_hz * t)))
        phase = 2.0 * np.pi * np.cumsum(inst_freq) / sr
    else:
        phase = 2.0 * np.pi * freq_hz * t
    sig = np.zeros(n, dtype=np.float64)
    for k, weight in enumerate(harmonics, start=1):
        if freq_hz * k < sr * 0.45:
            sig += weight * np.sin(k * phase)
    # 15 ms attack/release cosine ramp
    ramp = min(n // 4, int(0.015 * sr))
    if ramp > 1:
        env = np.ones(n, dtype=np.float64)
        win = 0.5 * (1.0 - np.cos(np.pi * np.arange(ramp) / ramp))
        env[:ramp] = win
        env[-ramp:] = win[::-1]
        sig *= env
    peak = np.max(np.abs(sig)) or 1.0
    return (sig / peak * amp).astype(np.float32)


def _midi_to_hz(midi: float) -> float:
    return 440.0 * (2.0 ** ((midi - 69.0) / 12.0))


class ComputeGateTests(unittest.TestCase):
    def test_exclusive_cross_process_lock(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            lock_dir = Path(tmp) / "sub"
            # Hold lock in parent; spawn child process that tries to acquire it and timestamps acquisition.
            with compute_gate(lock_dir=lock_dir, label="parent", nice_delta=0) as lock_path:
                self.assertEqual(lock_path, lock_dir / LOCK_FILENAME)
                self.assertTrue(lock_path.exists())
                api_root = Path(__file__).resolve().parents[1]
                child_code = (
                    "import time\n"
                    "from app.services.compute_gate import compute_gate\n"
                    "print('READY', flush=True)\n"
                    "t0 = time.monotonic()\n"
                    f"with compute_gate({str(lock_dir)!r}, label='child', nice_delta=0):\n"
                    "    print(f'{time.monotonic() - t0:.4f}', flush=True)\n"
                )
                env = {**os.environ, "PYTHONPATH": str(api_root)}
                proc = subprocess.Popen(
                    [sys.executable, "-c", child_code],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    env=env,
                )
                assert proc.stdout is not None
                ready_line = proc.stdout.readline()
                if ready_line.strip() != "READY":
                    err_out = proc.stderr.read() if proc.stderr else ""
                    self.fail(f"Child failed before READY (rc={proc.poll()}): {err_out}")
                time.sleep(0.35)
                # Child must still be waiting while parent holds the lock.
                self.assertIsNone(proc.poll(), "Child acquired lock while parent still held it!")
            out, err = proc.communicate(timeout=5)
            self.assertEqual(proc.returncode, 0, f"Child failed: {err}")
            waited = float(out.strip())
            self.assertGreaterEqual(waited, 0.25)


class PitchExtractionTests(unittest.TestCase):
    def test_synthetic_melody_accuracy_and_golden_notes(self) -> None:
        # C4 (60), E4 (64), G4 (67, sustained golden), A4 (69, with vibrato), C5 (72)
        sr = 16000
        silence = lambda s: np.zeros(int(round(s * sr)), dtype=np.float32)  # noqa: E731
        melody_spec = [
            (60, 0.45, 0.0),
            (64, 0.45, 0.0),
            (67, 1.20, 0.0),  # sustained -> should be Golden Note
            (69, 0.65, 35.0),  # vibrato +/- 35 cents
            (72, 0.50, 0.0),
        ]
        parts = [silence(0.25)]
        expected_midis = []
        cursor = 0.25
        words = []
        labels = ["Hel-lo", "world", "shi-ning", "bright", "now"]
        for (midi, dur, vib), label in zip(melody_spec, labels):
            parts.append(_synth_voice_note(_midi_to_hz(midi), dur, sr=sr, vibrato_hz=5.5, vibrato_cents=vib))
            words.append({"t": cursor, "end": cursor + dur, "text": label})
            expected_midis.append(midi)
            cursor += dur
            parts.append(silence(0.12))
            cursor += 0.12
        parts.append(silence(0.25))
        wav = np.concatenate(parts)

        lyrics_lines = [{"t": 0.25, "text": " ".join(labels), "words": words}]
        result = pitch.extract_vocal_pitch(wav, sr, lyrics_lines=lyrics_lines)

        self.assertEqual(result["version"], 1)
        self.assertEqual(result["hop_ms"], 40)
        notes = result["notes"]
        self.assertEqual(len(notes), len(expected_midis), f"Unexpected notes: {notes}")

        for note, exp_midi, exp_label in zip(notes, expected_midis, labels):
            self.assertEqual(note["midi"], exp_midi)
            self.assertLessEqual(abs(note["midi_float"] - exp_midi), 0.20, f"Drift too large on {note}")
            self.assertGreaterEqual(note["confidence"], 0.70)
            self.assertEqual(note["text"], exp_label)

        # The sustained 1.2s G4 note must be marked Golden.
        self.assertTrue(notes[2]["golden"], f"Expected sustained note to be golden: {notes}")
        self.assertEqual(result["min_midi"], 60)
        self.assertEqual(result["max_midi"], 72)
        self.assertGreater(len(result["contour_midi"]), 20)

    def test_wide_vocal_range_c3_to_a5(self) -> None:
        sr = 16000
        # C3 (48, 130.8Hz), G3 (55, 196Hz), D4 (62, 293.7Hz), B4 (71, 493.9Hz), F#5 (78, 740Hz), A5 (81, 880Hz)
        targets = [48, 55, 62, 71, 78, 81]
        parts = [np.zeros(int(0.2 * sr), dtype=np.float32)]
        for midi in targets:
            parts.append(_synth_voice_note(_midi_to_hz(midi), 0.35, sr=sr))
            parts.append(np.zeros(int(0.12 * sr), dtype=np.float32))
        wav = np.concatenate(parts)
        res = pitch.extract_vocal_pitch(wav, sr)
        notes = res["notes"]
        self.assertEqual(len(notes), len(targets), f"Unexpected notes across C3..A5: {notes}")
        for note, exp in zip(notes, targets):
            self.assertEqual(note["midi"], exp, f"Mismatch on MIDI {exp}: {note}")
            self.assertLessEqual(abs(note["midi_float"] - exp), 0.20)

    def test_octave_jump_resistance_with_strong_second_harmonic(self) -> None:
        # Vocal note at A3 (220 Hz, MIDI 57) with strong 2nd harmonic + brief noisy glitch mid-note
        sr = 16000
        base = _synth_voice_note(220.0, 1.0, sr=sr, harmonics=(0.7, 1.0, 0.4, 0.2))
        # Inject a 20 ms burst of 440 Hz (1 octave up) right in the middle of the note
        glitch = _synth_voice_note(440.0, 0.02, sr=sr, harmonics=(1.0,))
        mid = len(base) // 2
        base[mid : mid + len(glitch)] = glitch
        wav = np.concatenate([np.zeros(3200, dtype=np.float32), base, np.zeros(3200, dtype=np.float32)])

        res = pitch.extract_vocal_pitch(wav, sr)
        self.assertEqual(len(res["notes"]), 1, f"Brief octave glitch split note: {res['notes']}")
        self.assertEqual(res["notes"][0]["midi"], 57)
        self.assertLessEqual(abs(res["notes"][0]["midi_float"] - 57.0), 0.2)

    def test_word_boundary_splits_sustained_same_pitch_note(self) -> None:
        sr = 16000
        # 1.2s sustained C4 note spanning two words ("one" [0.2..0.8], "two" [0.8..1.4])
        wav = np.concatenate([
            np.zeros(int(0.2 * sr), dtype=np.float32),
            _synth_voice_note(_midi_to_hz(60), 1.2, sr=sr),
            np.zeros(int(0.2 * sr), dtype=np.float32),
        ])
        lyrics = [
            {
                "t": 0.2,
                "text": "one two",
                "words": [
                    {"t": 0.2, "end": 0.78, "text": "one"},
                    {"t": 0.8, "end": 1.4, "text": "two"},
                ],
            }
        ]
        res = pitch.extract_vocal_pitch(wav, sr, lyrics_lines=lyrics)
        self.assertEqual(len(res["notes"]), 2, f"Expected word split on sustained pitch: {res['notes']}")
        self.assertEqual([n["text"] for n in res["notes"]], ["one", "two"])
        self.assertTrue(all(n["midi"] == 60 for n in res["notes"]))

    def test_pure_silence_returns_empty_notes(self) -> None:
        wav = np.zeros(16000 * 2, dtype=np.float32)
        res = pitch.extract_vocal_pitch(wav, 16000)
        self.assertEqual(res["notes"], [])
        self.assertEqual(res["hop_ms"], 40)
        self.assertTrue(all(v is None for v in res["contour_midi"]))


class TranscriptionAndVadTests(unittest.TestCase):
    def test_vad_pack_and_timestamp_roundtrip(self) -> None:
        sr = transcription.ASR_SR
        # Voiced islands at [2.0..4.0] and [10.0..12.5] inside a 15s stem (large instrumental intro & break)
        wav = np.zeros(15 * sr, dtype=np.float32)
        wav[2 * sr : 4 * sr] = _synth_voice_note(330.0, 2.0, sr=sr, amp=0.5)
        wav[10 * sr : int(12.5 * sr)] = _synth_voice_note(392.0, 2.5, sr=sr, amp=0.5)

        packed = transcription.pack_voiced_audio(wav)
        self.assertEqual(len(packed.pieces), 2)
        # Packed duration should strip the 2s intro, 6s break, and 2.5s outro -> ~5.5s instead of 15s!
        self.assertLess(packed.packed_duration_s, 7.0)

        # Forward check: midpoint of piece 0 and piece 1 map cleanly back to ~3.0s and ~11.25s.
        p0, p1 = packed.pieces
        t0 = packed.to_original(p0.packed_start + 0.5 * p0.duration)
        t1 = packed.to_original(p1.packed_start + 0.5 * p1.duration)
        self.assertAlmostEqual(t0, 3.0, delta=0.2)
        self.assertAlmostEqual(t1, 11.25, delta=0.2)

        # A word near the edge of piece 1 must map inside piece 1, never stretching across the 6s break.
        ws, we = packed.map_word(p1.packed_start - 0.05, p1.packed_start + 0.4)
        self.assertGreaterEqual(ws, 9.8)
        self.assertLessEqual(we - ws, 0.7)

    def test_banded_ctc_prevents_chorus_jump(self) -> None:
        # Construct emissions where the exact same token sequence [1, 2] fires strongly at
        # frames 10..15 AND at frames 80..85 (simulating a repeated chorus).
        T, C = 100, 4
        logp = np.full((T, C), -10.0, dtype=np.float32)
        logp[:, 0] = -0.05  # blank
        # First occurrence (frames 10..15) slightly weaker than second occurrence (frames 80..85)
        logp[10:13, 1] = -0.20
        logp[13:16, 2] = -0.20
        logp[80:83, 1] = -0.02
        logp[83:86, 2] = -0.02

        tokens = [transcription.STAR, 1, 2, transcription.STAR]
        # Unconstrained Viterbi jumps to the louder 2nd chorus at frame 80.
        unconstrained = transcription.banded_ctc_align(logp, tokens, blank=0, token_bands=None)
        assert unconstrained is not None
        self.assertGreaterEqual(unconstrained[1][0], 75)

        # Banded Viterbi constrained to LRC window [0..35] locks onto the 1st occurrence at frame 10!
        bands = [(0, 35), (0, 35), (0, 35), (0, 100)]
        banded = transcription.banded_ctc_align(logp, tokens, blank=0, token_bands=bands)
        assert banded is not None
        self.assertLessEqual(abs(banded[1][0] - 10), 2)
        self.assertLessEqual(abs(banded[2][0] - 13), 2)

    def test_plain_reference_lyrics_align_to_asr(self) -> None:
        # Plain LRCLIB lyrics (no timestamps) should still get exact word timings from vocal ASR!
        ref = transcription.ReferenceLyrics(
            source="lrclib-plain",
            lines=["Hello shining world", "Sing it loud tonight"],
            line_times=None,
            synced=False,
        )
        asr_words = [
            {"text": "Hello", "t": 1.0, "end": 1.4},
            {"text": "shinning", "t": 1.45, "end": 1.9},  # ASR typo fixed by reference!
            {"text": "world", "t": 1.95, "end": 2.4},
            {"text": "Sing", "t": 3.0, "end": 3.3},
            {"text": "it", "t": 3.35, "end": 3.55},
            {"text": "loud", "t": 3.6, "end": 4.0},
            {"text": "tonight", "t": 4.05, "end": 4.6},
        ]
        mask = np.ones(300, dtype=bool)
        aligned = transcription._align_reference_to_asr(ref, asr_words, mask, duration=6.0)
        self.assertIsNotNone(aligned)
        lines, meta = aligned
        self.assertEqual(len(lines), 2)
        self.assertEqual(lines[0]["text"], "Hello shining world")
        self.assertEqual([w["text"] for w in lines[0]["words"]], ["Hello", "shining", "world"])
        self.assertAlmostEqual(lines[0]["words"][1]["t"], 1.45, delta=0.05)
        self.assertEqual(meta, {"aligned_lines": 2, "text_lines": 2})

    def test_missing_all_asr_backends_fails_loudly(self) -> None:
        packed = transcription.PackedAudio(
            audio_16k=np.ones(16000, dtype=np.float32) * 0.1,
            pieces=[transcription.PackedPiece(0.0, 1.0, 0.0)],
            regions=[(0.0, 1.0)],
            duration_s=1.0,
        )
        with (
            mock.patch.dict(os.environ, {"GROQ_API_KEY": ""}, clear=False),
            mock.patch.dict(sys.modules, {"faster_whisper": None, "whisper": None}),
        ):
            with self.assertRaises(transcription.KaraokeTranscriptionError):
                transcription._run_vocal_asr(packed)

    def test_mms_tokens_folds_german_eszett_and_umlauts(self) -> None:
        # Standard 28-char MMS_FA ASCII dictionary ('-', a-z, "'")
        labels = {"-": 0, **{chr(ord("a") + i): i + 1 for i in range(26)}, "'": 27}
        inv = {v: k for k, v in labels.items()}
        words = ["Ich", "weiß", "Straße", "GROẞ", "schön", "über", "cœur"]
        toks, rngs = transcription._mms_tokens(words, labels)
        decoded = ["".join(inv[t] for t in toks[a:b]) for a, b in rngs]
        self.assertEqual(decoded, ["ich", "weiss", "strasse", "gross", "schon", "uber", "coeur"])

    def test_cpu_has_bf16_flag_detection(self) -> None:
        zen4_cpuinfo = "processor\t: 0\nflags\t\t: fpu avx2 avx512f avx512_bf16 avx512_vnni\n"
        amx_cpuinfo = "processor\t: 0\nflags\t\t: fpu avx512f amx_bf16\n"
        avx2_cpuinfo = "processor\t: 0\nflags\t\t: fpu sse4_2 avx2\n"
        with mock.patch("builtins.open", mock.mock_open(read_data=zen4_cpuinfo)):
            self.assertTrue(transcription._cpu_has_bf16())
        with mock.patch("builtins.open", mock.mock_open(read_data=amx_cpuinfo)):
            self.assertTrue(transcription._cpu_has_bf16())
        with mock.patch("builtins.open", mock.mock_open(read_data=avx2_cpuinfo)):
            self.assertFalse(transcription._cpu_has_bf16())
        with mock.patch("builtins.open", side_effect=OSError("no procfs")):
            self.assertFalse(transcription._cpu_has_bf16())

    def test_fill_missing_words_clamps_leading_and_trailing_gaps(self) -> None:
        # Simulates an ASR intro noise at 14.26s while word 1 ("tired") matches at 21.83s,
        # and an outro noise at 45.0s after the last matched word ends at 25.0s.
        words_no_lrc = [
            {"text": "I'm", "t": None, "end": None},
            {"text": "tired", "t": 21.83, "end": 22.30},
            {"text": "now", "t": 24.50, "end": 25.00},
            {"text": "yeah", "t": None, "end": None},
        ]
        transcription._fill_missing_words(words_no_lrc, start_bound=14.26, end_bound=45.0)
        self.assertGreaterEqual(words_no_lrc[0]["t"], 21.37)
        self.assertAlmostEqual(words_no_lrc[0]["end"], 21.83, places=3)
        self.assertAlmostEqual(words_no_lrc[3]["t"], 25.00, places=3)
        self.assertLessEqual(words_no_lrc[3]["end"], 25.46)

        # With synced LRC start at 21.58s, leading word uses the tighter LRC start bound.
        words_with_lrc = [
            {"text": "I'm", "t": None, "end": None},
            {"text": "tired", "t": 21.83, "end": 22.30},
        ]
        transcription._fill_missing_words(words_with_lrc, start_bound=21.58, end_bound=30.0)
        self.assertAlmostEqual(words_with_lrc[0]["t"], 21.58, places=3)
        self.assertAlmostEqual(words_with_lrc[0]["end"], 21.83, places=3)

    def test_mms_fa_calls_get_model_with_star_false_and_passes_gate(self) -> None:
        import contextlib
        import types

        labels = {"-": 0, **{chr(ord("a") + i): i + 1 for i in range(26)}, "'": 27}
        get_model_kwargs: list[dict] = []

        class _FakeTensor:
            def __init__(self, arr: np.ndarray) -> None:
                self._arr = np.asarray(arr, dtype=np.float32)
                self.shape = self._arr.shape

            def unsqueeze(self, dim: int) -> "_FakeTensor":
                return _FakeTensor(np.expand_dims(self._arr, axis=dim))

            def float(self) -> "_FakeTensor":
                return self

            def numpy(self) -> np.ndarray:
                return self._arr

            def __getitem__(self, idx):
                return _FakeTensor(self._arr[idx])

        def _fake_log_softmax(t: _FakeTensor, dim: int = -1) -> _FakeTensor:
            a = t._arr
            m = np.max(a, axis=dim, keepdims=True)
            ex = np.exp(a - m)
            return _FakeTensor(a - m - np.log(np.sum(ex, axis=dim, keepdims=True)))

        fake_torch = types.ModuleType("torch")
        fake_torch.bfloat16 = "bf16"
        fake_torch.set_num_threads = lambda _n: None
        fake_torch.inference_mode = contextlib.nullcontext
        fake_torch.autocast = lambda *_a, **_kw: contextlib.nullcontext()
        fake_torch.from_numpy = lambda arr: _FakeTensor(arr)
        fake_torch.log_softmax = _fake_log_softmax

        class _FakeFaModel:
            def eval(self) -> None:
                pass

            def __call__(self, t_sub: _FakeTensor):
                n_frames = max(10, int(round(t_sub.shape[-1] / 320)))
                logits = np.full((1, n_frames, len(labels)), -12.0, dtype=np.float32)
                logits[:, :, 0] = -0.02
                logits[:, 10:15, labels["h"]] = -0.02
                logits[:, 10:15, 0] = -8.0
                logits[:, 15:20, labels["i"]] = -0.02
                logits[:, 15:20, 0] = -8.0
                logits[:, 30:35, labels["y"]] = -0.02
                logits[:, 30:35, 0] = -8.0
                logits[:, 35:40, labels["o"]] = -0.02
                logits[:, 35:40, 0] = -8.0
                return _fake_log_softmax(_FakeTensor(logits), dim=-1), None

        class _FakeBundle:
            @staticmethod
            def get_model(*, with_star: bool = True):
                get_model_kwargs.append({"with_star": with_star})
                return _FakeFaModel()

            @staticmethod
            def get_dict(*, star=None):
                return labels

        fake_ta = types.ModuleType("torchaudio")
        fake_ta.pipelines = types.SimpleNamespace(MMS_FA=_FakeBundle)

        wav = np.zeros(16000 * 2, dtype=np.float32)
        mask = np.zeros(100, dtype=bool)
        mask[10:20] = True
        mask[30:40] = True
        regions = [(0.20, 0.40), (0.60, 0.80)]
        ref = transcription.ReferenceLyrics(
            source="lrclib", lines=["hi", "yo"], line_times=[0.20, 0.60], synced=True
        )

        with mock.patch.dict(
            sys.modules, {"turbo_lyrics": None, "torch": fake_torch, "torchaudio": fake_ta}
        ):
            res = transcription._try_ctc_reference_alignment(wav, mask, regions, ref, threads=2)

        self.assertEqual(get_model_kwargs, [{"with_star": False}])
        self.assertIsNotNone(res)
        assert res is not None
        self.assertEqual(res["source"], "karaoke-ref-aligned")
        self.assertFalse(res["ai_generated"])
        self.assertEqual(res["word_alignment"], {"aligned_lines": 2, "text_lines": 2})


class EncodingAndWorkerTests(unittest.TestCase):
    def test_encode_stem_m4a_atomic_and_playable(self) -> None:
        sr = 44100
        tone = _synth_voice_note(440.0, 1.0, sr=sr)
        stereo = np.stack([tone, tone], axis=0)
        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "vocals.m4a"
            separation.encode_stem_m4a(stereo, sr, out_path, bitrate="192k")
            self.assertTrue(out_path.is_file())
            self.assertGreater(out_path.stat().st_size, 1000)
            # Ensure no leftover .part files
            self.assertEqual(list(Path(tmp).glob("*.part*")), [])
            probe = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=codec_name,channels,sample_rate:format=duration",
                    "-of",
                    "json",
                    str(out_path),
                ],
                capture_output=True,
                text=True,
                check=True,
            )
            info = json.loads(probe.stdout)
            self.assertEqual(info["streams"][0]["codec_name"], "aac")
            self.assertEqual(int(info["streams"][0]["channels"]), 2)
            self.assertAlmostEqual(float(info["format"]["duration"]), 1.0, delta=0.15)

    def test_worker_jsonl_protocol_and_artifacts(self) -> None:
        sr = 44100
        voc = _synth_voice_note(440.0, 1.5, sr=sr, amp=0.5)
        inst = _synth_voice_note(220.0, 1.5, sr=sr, amp=0.3)
        stereo_voc = np.stack([voc, voc], axis=0)
        stereo_inst = np.stack([inst, inst], axis=0)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fake_in = tmp_path / "song.mp3"
            fake_in.write_bytes(b"fake-input-bytes")
            out_dir = tmp_path / "out"

            events: list[dict] = []

            class _MemStream:
                def write(self, s: str) -> int:
                    for line in s.splitlines():
                        if line.strip():
                            events.append(json.loads(line))
                    return len(s)

                def flush(self) -> None:
                    pass

            def fake_separate(_path, *, overlap, threads, progress_cb=None):
                if progress_cb:
                    progress_cb(0, 2)
                    progress_cb(1, 2)
                    progress_cb(2, 2)
                return separation.SeparationResult(
                    mix_sr=sr,
                    instrumental=stereo_inst,
                    vocals=stereo_voc,
                    duration_s=1.5,
                    separation_s=0.12,
                    backend="fake-test",
                )

            def fake_transcribe(_voc, _sr, **kwargs):
                cb = kwargs.get("progress_cb")
                if cb:
                    cb(1.0, "done")
                return {
                    "lines": [
                        {
                            "t": 0.1,
                            "text": "La la",
                            "words": [
                                {"t": 0.1, "end": 0.6, "text": "La"},
                                {"t": 0.7, "end": 1.3, "text": "la"},
                            ],
                        }
                    ],
                    "synced": True,
                    "source": "karaoke-ref-aligned",
                    "ai_generated": False,
                    "word_alignment": {"aligned_lines": 1, "text_lines": 1},
                }

            emitter = worker._JsonlEmitter(_MemStream())
            with (
                mock.patch("app.services.karaoke.separation.separate_audio", side_effect=fake_separate),
                mock.patch("app.services.karaoke.transcription.transcribe_vocals", side_effect=fake_transcribe),
            ):
                manifest_path = worker.run_pipeline(
                    input_path=fake_in,
                    out_dir=out_dir,
                    track_id="test-123",
                    overlap=1.5,
                    threads=2,
                    storage_dir=tmp_path,
                    emitter=emitter,
                )

            self.assertTrue(manifest_path.is_file())
            for fname in ("instrumental.m4a", "vocals.m4a", "lyrics.json", "pitch.json", "manifest.json"):
                self.assertTrue((out_dir / fname).is_file(), f"Missing {fname}")

            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(manifest["version"], 1)
            self.assertEqual(manifest["track_id"], "test-123")
            self.assertEqual(manifest["source_binding"]["size"], len(b"fake-input-bytes"))
            self.assertEqual(manifest["lyrics_source"], "karaoke-ref-aligned")
            self.assertGreaterEqual(manifest["pitch_summary"]["note_count"], 1)
            self.assertEqual(manifest["stems"], {"instrumental": "instrumental.m4a", "vocals": "vocals.m4a"})

            # Verify JSONL event stream structure & monotonic progress
            stages = [e["stage"] for e in events if e["event"] == "progress"]
            self.assertIn("separating", stages)
            self.assertIn("transcribing", stages)
            self.assertIn("extracting_pitch", stages)
            self.assertIn("encoding", stages)
            self.assertEqual(events[-1]["event"], "complete")
            progresses = [e["progress"] for e in events if e["event"] == "progress"]
            self.assertEqual(progresses, sorted(progresses))
            self.assertGreaterEqual(progresses[0], 0.02)
            self.assertEqual(progresses[-1], 1.0)

    def test_worker_subprocess_loud_error_on_missing_input(self) -> None:
        api_root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            proc = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "app.services.karaoke.worker",
                    "--input",
                    str(Path(tmp) / "does_not_exist.mp3"),
                    "--out-dir",
                    str(Path(tmp) / "out"),
                    "--track-id",
                    "missing-1",
                ],
                cwd=str(api_root),
                env={**os.environ, "PYTHONPATH": str(api_root)},
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
            self.assertNotEqual(proc.returncode, 0)
            # stdout must contain strictly valid JSONL error event
            lines = [ln for ln in proc.stdout.splitlines() if ln.strip()]
            self.assertTrue(lines, f"Expected JSONL error on stdout, stderr={proc.stderr}")
            last = json.loads(lines[-1])
            self.assertEqual(last["event"], "error")
            self.assertIn("not found", last["message"].lower())


if __name__ == "__main__":
    unittest.main()
