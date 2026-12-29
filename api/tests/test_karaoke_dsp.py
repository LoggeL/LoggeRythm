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
from app.services.karaoke import (
    KARAOKE_VERSION,
    pitch,
    separation,
    transcription,
    worker,
)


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

    def test_classify_rap_notes_separates_rap_verses_from_melodic_chorus(self) -> None:
        # Build a realistic hybrid track:
        # - Verse 1 (0..3.6s): 12 short percussive rap syllables (0.12..0.18s)
        # - Chorus (6.0..12.5s): 5 melodic sustained notes (0.35..1.10s)
        # - Brief 3-note ornament inside melodic bridge (14.0..14.9s) followed by 0.8s note -> NOT rap
        # - Verse 2 (20.0..23.2s): 10 short rap syllables (including one 0.24s bridged note)
        notes: list[dict] = []
        t = 0.0
        for idx in range(12):
            dur = 0.14 if idx % 3 != 0 else 0.18
            notes.append({"start": round(t, 3), "end": round(t + dur, 3), "midi": 50 + (idx % 2), "golden": False})
            t += dur + 0.14
        verse1_end = len(notes)

        t = 8.0
        for dur, midi, gold in [(0.95, 54, True), (1.05, 51, True), (0.35, 56, False), (0.85, 54, False), (1.10, 51, True)]:
            notes.append({"start": round(t, 3), "end": round(t + dur, 3), "midi": midi, "golden": gold})
            t += dur + 0.25
        chorus_end = len(notes)

        # Isolated 3-note fast ornament (below RAP_MIN_RUN=4) -> must stay melodic!
        t = 17.0
        for _ in range(3):
            notes.append({"start": round(t, 3), "end": round(t + 0.14, 3), "midi": 62, "golden": False})
            t += 0.24
        ornament_end = len(notes)

        # Verse 2 rap (10 short notes)
        t = 24.0
        for idx in range(10):
            dur = 0.24 if idx == 4 else 0.14
            notes.append({"start": round(t, 3), "end": round(t + dur, 3), "midi": 59, "golden": False})
            t += dur + 0.14

        flags = pitch.classify_rap_notes(notes)
        self.assertEqual(len(flags), len(notes))
        self.assertTrue(all(flags[:verse1_end]), f"Expected all Verse 1 rap: {flags[:verse1_end]}")
        self.assertFalse(any(flags[verse1_end:chorus_end]), f"Chorus falsely marked rap: {flags[verse1_end:chorus_end]}")
        self.assertFalse(any(flags[chorus_end:ornament_end]), f"3-note ornament falsely marked rap: {flags[chorus_end:ornament_end]}")
        self.assertTrue(all(flags[ornament_end:]), f"Expected all Verse 2 rap: {flags[ornament_end:]}")

    def test_extract_vocal_pitch_emits_rap_flag_and_blocks_golden_on_rap(self) -> None:
        sr = 16000
        silence = lambda s: np.zeros(int(round(s * sr)), dtype=np.float32)  # noqa: E731

        # 1. Pure melodic phrase -> every note has explicit rap=False and sustained note is golden.
        mel_parts = [silence(0.2)]
        for midi, dur in [(60, 0.50), (64, 0.55), (67, 1.05), (64, 0.60)]:
            mel_parts.append(_synth_voice_note(_midi_to_hz(midi), dur, sr=sr))
            mel_parts.append(silence(0.12))
        mel_parts.append(silence(0.2))
        mel_res = pitch.extract_vocal_pitch(np.concatenate(mel_parts), sr)
        self.assertGreaterEqual(len(mel_res["notes"]), 4)
        self.assertTrue(all(isinstance(n.get("rap"), bool) for n in mel_res["notes"]))
        self.assertFalse(any(n["rap"] for n in mel_res["notes"]))
        self.assertTrue(any(n["golden"] for n in mel_res["notes"]))

        # 2. Fast percussive 10-syllable rap phrase (0.14s notes) -> marked rap=True and NEVER golden!
        rap_parts = [silence(0.2)]
        for i in range(10):
            rap_parts.append(_synth_voice_note(_midi_to_hz(50 + (i % 2)), 0.15, sr=sr))
            rap_parts.append(silence(0.12))
        rap_parts.append(silence(0.2))
        rap_res = pitch.extract_vocal_pitch(np.concatenate(rap_parts), sr)
        self.assertGreaterEqual(len(rap_res["notes"]), 8)
        self.assertTrue(all(n["rap"] for n in rap_res["notes"]), f"Expected rap=True: {rap_res['notes']}")
        self.assertFalse(any(n["golden"] for n in rap_res["notes"]), "Rap notes must never be golden!")


class TranscriptionAndVadTests(unittest.TestCase):
    def test_no_recognizable_words_is_distinct_from_empty_audio_and_silence(self) -> None:
        wave = np.zeros(2 * 16000, dtype=np.float32)
        quiet = transcription.transcribe_vocals(wave, 16000)
        self.assertEqual(quiet["source"], "karaoke-instrumental")
        wave[4000:20000] = 0.1
        with (
            mock.patch.object(transcription, "_run_vocal_asr", return_value=([], "test")),
            self.assertRaises(transcription.NoRecognizedWords),
        ):
            transcription.transcribe_vocals(wave, 16000)
        with self.assertRaises(transcription.KaraokeTranscriptionError) as error:
            transcription.transcribe_vocals(wave[:0], 16000)
        self.assertNotIsInstance(error.exception, transcription.NoRecognizedWords)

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

    def test_synced_line_cannot_start_on_vowel_before_a_vocal_break(self) -> None:
        # The previous vowel fires "b" more strongly than the real entrance.
        # Both candidates are in the normal 2.75 s search window.
        logp = np.full((500, 4), -15.0, dtype=np.float32)
        logp[:, 0] = -0.02
        logp[75, 1] = -0.01
        logp[190, 2] = -0.001
        logp[320, 2] = -1.6
        logp[345, 3] = -0.01
        mask = np.zeros(500, dtype=bool)
        mask[75:200] = True
        mask[320:386] = True
        regions = [(1.35, 4.15), (6.25, 7.87)]
        ref = transcription.ReferenceLyrics(
            source="lrclib", lines=["a", "b c"], line_times=[1.5, 6.4], synced=True
        )
        emissions = (logp, 0.02, 0, {"a": 1, "b": 2, "c": 3})
        with (
            mock.patch.dict(sys.modules, {"turbo_lyrics": None}),
            mock.patch.object(transcription, "_compute_mms_fa_emissions", return_value=emissions) as compute,
        ):
            result = transcription._try_ctc_reference_alignment(
                np.zeros(10 * transcription.ASR_SR, dtype=np.float32), mask, regions, ref
            )
        compute.assert_called_once()
        self.assertIsNotNone(result)
        assert result is not None
        self.assertEqual([w["t"] for ln in result["lines"] for w in ln["words"]], [1.5, 6.4, 6.9])

    def test_line_bands_require_a_pause_and_a_matching_cue(self) -> None:
        def lower(regions, *, cue=6.4, previous=1.5, offset=0.0):
            bands = transcription._build_line_bands(
                [["a"], ["b", "c"]], [1, 2], [previous, cue], line_ends=None,
                lrc_offset=offset, frame_s=0.02, total_frames=500, duration=10.0,
                band_slack_s=2.75, voiced_regions=regions,
            )
            return bands[3][0]

        gap = [(1.35, 4.15), (6.25, 7.87)]
        self.assertEqual(lower(gap), 312)
        self.assertEqual(lower(gap, cue=6.0, offset=0.4), 312)
        self.assertEqual(lower(gap, cue=6.0), lower(None, cue=6.0))
        self.assertEqual(lower(gap, cue=7.6), lower(None, cue=7.6))
        self.assertEqual(lower(gap, previous=6.3), lower(None))
        self.assertEqual(lower(gap, cue=None), lower(None, cue=None))
        self.assertEqual(lower([(1.35, 7.87)]), lower(None))
        self.assertEqual(lower([(1.35, 6.0), (6.25, 7.87)]), lower(None))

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
        with mock.patch.dict(os.environ, {"KARAOKE_ASR_MODEL": "", "GROQ_API_KEY": "unused"}):
            with self.assertRaisesRegex(transcription.KaraokeTranscriptionError, "KARAOKE_ASR_MODEL"):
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

    def test_vad_rejects_intro_bleed_blips_and_splits_reverb_breaks(self) -> None:
        sr = transcription.ASR_SR
        wav = np.zeros(20 * sr, dtype=np.float32)
        # Main vocals at -9 dBFS in [8.6..11.0] and [16.0..18.5]
        wav[int(8.6 * sr) : int(11.0 * sr)] = _synth_voice_note(330.0, 2.4, sr=sr, amp=0.5)
        wav[int(16.0 * sr) : int(18.5 * sr)] = _synth_voice_note(392.0, 2.5, sr=sr, amp=0.5)

        # Inject two 1-frame (20 ms) -44 dB separation bleed blips at 0.78s and 1.18s
        # (under old -32 dB VAD these merged across the 0.40s gap into a fake intro region!)
        bleed_44db = 10.0 ** (-44.0 / 20.0)
        wav[int(0.78 * sr) : int(0.80 * sr)] = bleed_44db
        wav[int(1.18 * sr) : int(1.20 * sr)] = bleed_44db

        # Inject a 1-frame louder spike (-20 dB) at 2.0s (too short: 20 ms < 120 ms island min)
        wav[int(2.00 * sr) : int(2.02 * sr)] = 0.10

        # Inject steady low-level reverb bleed (-32 dBFS, 23 dB below -9 dBFS vocals) in [11.5..15.5]
        reverb_amp = 10.0 ** (-32.0 / 20.0)
        wav[int(11.5 * sr) : int(15.5 * sr)] = reverb_amp * np.sin(
            2.0 * np.pi * 200.0 * np.arange(4 * sr, dtype=np.float32) / sr
        )

        frame_db, mask = transcription.compute_vad_mask(wav)
        regions = transcription.find_voiced_regions(wav, mask, frame_db)
        # Must find ONLY the two real vocal sections, zero intro bleed, split across the 5s break!
        self.assertEqual(len(regions), 2, f"Unexpected regions: {regions}")
        self.assertGreaterEqual(regions[0][0], 8.3)
        self.assertLessEqual(regions[0][1], 11.3)
        self.assertGreaterEqual(regions[1][0], 15.7)
        self.assertLessEqual(regions[1][1], 18.8)

    def test_star_voiced_penalty_prevents_one_frame_per_char_collapse(self) -> None:
        # Simulate a 200-frame song with:
        # - Frames 0..20: diffuse intro noise (blank=-1.5, every char=-2.2)
        # - Frames 60..140: real singing of an 8-char line [1..8], where 6 chars match
        #   strongly (-0.05) and 2 chars are pronounced sloppily (-4.5), while real speech
        #   fires strongly on non-blank tokens (blank=-6.0) throughout frames 60..140.
        T, C = 200, 12
        logp = np.full((T, C), -9.0, dtype=np.float32)
        logp[:, 0] = -0.01  # clean silence blank everywhere else
        voiced = np.zeros(T, dtype=bool)

        # Diffuse noise gap at frames 2..18 (gravity well for unpenalized STAR collapse!)
        logp[2:18, :] = -2.2
        logp[2:18, 0] = -1.5

        # Active singing at frames 60..140 (each char ~10 frames)
        voiced[60:140] = True
        line_toks = [1, 2, 3, 4, 5, 6, 7, 8]
        for idx, tok in enumerate(line_toks):
            a = 60 + idx * 10
            b = a + 10
            # First 6 frames are active phoneme, last 4 frames are inter-phoneme blank
            logp[a : a + 6, 0] = -6.0
            if idx in (2, 5):
                # Sloppy/accented pronunciation: another phoneme fires strongly (-0.05)
                logp[a : a + 6, 10] = -0.05
                logp[a : a + 6, tok] = -4.2
            else:
                logp[a : a + 6, tok] = -0.05
            logp[a + 6 : b, 0] = -0.05

        tokens = [transcription.STAR, *line_toks, transcription.STAR]

        # With unpenalized STAR (old behavior), Viterbi collapses all 8 chars into frames 2..18!
        unpenalized = transcription.banded_ctc_align(
            logp, tokens, blank=0, voiced_frames=voiced, star_speech_penalty=0.0, star_voiced_penalty=0.0
        )
        assert unpenalized is not None
        self.assertLess(unpenalized[1][0], 30, "Control case should demonstrate old collapse")

        # With default STAR speech+voiced penalties, Viterbi locks onto the real singing at 60..140!
        penalized = transcription.banded_ctc_align(logp, tokens, blank=0, voiced_frames=voiced)
        assert penalized is not None
        self.assertGreaterEqual(penalized[1][0], 58)
        self.assertLessEqual(penalized[1][0], 64)
        self.assertGreaterEqual(penalized[8][0], 125)

    def test_parenthetical_adlibs_excluded_from_ctc_and_interpolated_tightly(self) -> None:
        import contextlib
        import types

        self.assertEqual(
            transcription._mark_parenthetical_words(["Wir", "sind", "Menschheit", "(Oh,", "shit)"]),
            [False, False, False, True, True],
        )
        self.assertEqual(
            transcription._mark_parenthetical_words(["Hello", "(yeah)", "world", "[adlib]"]),
            [False, True, False, True],
        )
        # All-parenthetical line stays active so backing chorus lines still align.
        self.assertEqual(
            transcription._mark_parenthetical_words(["(Ooh,", "yeah)"]),
            [False, False],
        )

        labels = {"-": 0, **{chr(ord("a") + i): i + 1 for i in range(26)}, "'": 27}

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
                # 10s audio -> 500 frames. Emit ONLY "hi" at 1.0..1.4s (f 50..70) and
                # "yo" at 8.0..8.4s (f 400..420) across a 6.6s instrumental break, with ZERO
                # emissions for "(Oh, shit)"!
                n_frames = max(10, int(round(t_sub.shape[-1] / 320)))
                logits = np.full((1, n_frames, len(labels)), -12.0, dtype=np.float32)
                logits[:, :, 0] = -0.02
                if n_frames > 70:
                    logits[:, 50:60, labels["h"]] = -0.02
                    logits[:, 50:60, 0] = -8.0
                    logits[:, 60:70, labels["i"]] = -0.02
                    logits[:, 60:70, 0] = -8.0
                if n_frames > 420:
                    logits[:, 400:410, labels["y"]] = -0.02
                    logits[:, 400:410, 0] = -8.0
                    logits[:, 410:420, labels["o"]] = -0.02
                    logits[:, 410:420, 0] = -8.0
                return _fake_log_softmax(_FakeTensor(logits), dim=-1), None

        class _FakeBundle:
            @staticmethod
            def get_model(*, with_star: bool = True):
                return _FakeFaModel()

            @staticmethod
            def get_dict(*, star=None):
                return labels

        fake_ta = types.ModuleType("torchaudio")
        fake_ta.pipelines = types.SimpleNamespace(MMS_FA=_FakeBundle)

        wav = np.zeros(16000 * 10, dtype=np.float32)
        mask = np.zeros(500, dtype=bool)
        mask[50:70] = True
        mask[400:420] = True
        regions = [(0.0, 9.5)]
        ref = transcription.ReferenceLyrics(
            source="lrclib",
            lines=["hi (Oh, shit)", "yo"],
            line_times=[1.0, 8.0],
            synced=True,
        )

        with mock.patch.dict(
            sys.modules, {"turbo_lyrics": None, "torch": fake_torch, "torchaudio": fake_ta}
        ):
            res = transcription._try_ctc_reference_alignment(wav, mask, regions, ref, threads=2)

        self.assertIsNotNone(res)
        assert res is not None
        self.assertEqual(res["lines"][0]["text"], "hi (Oh, shit)")
        w0 = res["lines"][0]["words"]
        self.assertEqual([w["text"] for w in w0], ["hi", "(Oh,", "shit)"])
        # Parenthetical ad-lib must stay tight right after "hi" (~1.4s), NOT stretch across the 6.6s break!
        self.assertLessEqual(w0[-1]["end"], 2.35)
        self.assertAlmostEqual(res["lines"][1]["t"], 8.0, delta=0.15)

    def test_mms_fa_30s_chunk_boundary_uses_1s_context_overlap(self) -> None:
        import contextlib
        import types

        labels = {"-": 0, **{chr(ord("a") + i): i + 1 for i in range(26)}, "'": 27}
        seen_slices: list[tuple[float, float]] = []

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

        # Encode sample timestamp directly into the fake audio signal so the fake model
        # can record exact [in_start_s, in_end_s] AND poison the first/last 0.4s edge frames!
        sr = transcription.ASR_SR
        wav = (np.arange(65 * sr, dtype=np.float32) / sr)

        class _EdgePoisonFaModel:
            def eval(self) -> None:
                pass

            def __call__(self, t_sub: _FakeTensor):
                arr = t_sub._arr[0]
                seen_slices.append((float(arr[0]), float(arr[-1])))
                n_frames = max(1, int(round(len(arr) / 320)))
                logits = np.full((1, n_frames, len(labels)), -12.0, dtype=np.float32)
                # Clean interior emits 'a'; poisoned 20-frame (0.4s) boundary cliff emits 'z'!
                logits[:, :, labels["a"]] = 0.0
                edge = min(20, n_frames // 4)
                logits[:, :edge, labels["a"]] = -12.0
                logits[:, :edge, labels["z"]] = 0.0
                logits[:, -edge:, labels["a"]] = -12.0
                logits[:, -edge:, labels["z"]] = 0.0
                return _fake_log_softmax(_FakeTensor(logits), dim=-1), None

        class _FakeBundle:
            @staticmethod
            def get_model(*, with_star: bool = True):
                return _EdgePoisonFaModel()

            @staticmethod
            def get_dict(*, star=None):
                return labels

        fake_ta = types.ModuleType("torchaudio")
        fake_ta.pipelines = types.SimpleNamespace(MMS_FA=_FakeBundle)

        with mock.patch.dict(sys.modules, {"torch": fake_torch, "torchaudio": fake_ta}):
            res = transcription._compute_mms_fa_emissions(wav, [(0.0, 65.0)], threads=2)

        self.assertIsNotNone(res)
        assert res is not None
        out_logp, _fs, _blank, _lbl = res
        # 65s -> 3 chunks: [0..31s], [29..61s], [59..65s]
        self.assertEqual(len(seen_slices), 3, f"Expected 3 overlapped chunks, got {seen_slices}")
        self.assertGreaterEqual(seen_slices[0][1], 30.95)
        self.assertLessEqual(seen_slices[1][0], 29.05)
        self.assertGreaterEqual(seen_slices[1][1], 60.95)
        self.assertLessEqual(seen_slices[2][0], 59.05)

        # Around the 30.0s (frame 1500) and 60.0s (frame 3000) boundaries, every frame must
        # have clean interior 'a' emission (ZERO poisoned 'z' edge frames!).
        for boundary_f in (1500, 3000):
            top_classes = np.argmax(out_logp[boundary_f - 10 : boundary_f + 10], axis=1)
            self.assertTrue(
                np.all(top_classes == labels["a"]),
                f"Edge corruption leaked at frame {boundary_f}: {top_classes}",
            )

    def test_ctc_gate_rejects_per_line_collapse_low_run_and_lrc_drift(self) -> None:
        def _make_good_lines(n_lines: int = 10) -> list[list[dict]]:
            out = []
            t = 2.0
            for _i in range(n_lines):
                ws = []
                for w in ("Wir", "sind", "eine", "tolle", "Band"):
                    ws.append({"text": w, "t": t, "end": t + 0.35, "score": 0.85, "parenthetical": False})
                    t += 0.40
                out.append(ws)
                t += 0.50
            return out

        def _mask_for(lines_ws: list[list[dict]]) -> np.ndarray:
            end_s = lines_ws[-1][-1]["end"] + 1.0
            m = np.zeros(int(math.ceil(end_s / transcription.VAD_FRAME_S)), dtype=bool)
            for ws in lines_ws:
                a = int(ws[0]["t"] / transcription.VAD_FRAME_S)
                b = int(math.ceil(ws[-1]["end"] / transcription.VAD_FRAME_S))
                m[a:b] = True
            return m

        good = _make_good_lines(10)
        mask = _mask_for(good)
        ref_times = [ws[0]["t"] for ws in good]
        passed, metrics_g = transcription._evaluate_ctc_gate(good, mask, ref_line_times=ref_times)
        self.assertTrue(passed, f"Good alignment unexpectedly rejected: {metrics_g}")

        # 1. Collapse line 0 (5 words, 22 chars) into 0.45s (0.09s/word, 0.020s/char)
        #    while keeping song-average score high (~0.83)!
        collapsed = _make_good_lines(10)
        mask_c = _mask_for(collapsed)
        base_t = 0.30
        for idx, w in enumerate(collapsed[0]):
            w["t"] = base_t + idx * 0.09
            w["end"] = base_t + (idx + 1) * 0.09
            w["score"] = 0.65
        # Mark line 0's collapsed span voiced too so voiced_frac stays high and ONLY collapse triggers!
        mask_c[int(0.30 / transcription.VAD_FRAME_S) : int(0.80 / transcription.VAD_FRAME_S)] = True
        passed_c, metrics_c = transcription._evaluate_ctc_gate(collapsed, mask_c, ref_line_times=None)
        self.assertFalse(passed_c, f"Gate failed to reject collapsed line: {metrics_c}")
        self.assertGreaterEqual(metrics_c["collapsed_lines"], 1)

        # 2. Three consecutive low-confidence outro lines despite high song mean (~0.68)
        low_run = _make_good_lines(12)
        mask_l = _mask_for(low_run)
        for li in (9, 10, 11):
            for w in low_run[li]:
                w["score"] = 0.28
        passed_l, metrics_l = transcription._evaluate_ctc_gate(low_run, mask_l, ref_line_times=None)
        self.assertFalse(passed_l, f"Gate failed to reject consecutive low-score run: {metrics_l}")
        self.assertGreaterEqual(metrics_l["max_consec_low"], 3)

        # 3. Synced LRC drift on 2/10 lines (+4.5s off) -> p90 > 3.0s and wild_frac > 0.10
        drifted = _make_good_lines(10)
        drifted_ref = [ws[0]["t"] for ws in drifted]
        drifted_ref[2] -= 4.5
        drifted_ref[7] += 4.5
        passed_d, metrics_d = transcription._evaluate_ctc_gate(drifted, mask, ref_line_times=drifted_ref)
        self.assertFalse(passed_d, f"Gate failed to reject LRC drift: {metrics_d}")
        self.assertGreater(metrics_d["lrc_p90_dev"], 3.0)

    def test_trim_and_clamp_stops_outro_stretch_and_unvoiced_span(self) -> None:
        # 260s song: final word "Hey" sung at [233.64..234.50], then 21.5s silence + stray blip at 256.10s!
        duration = 260.0
        n_frames = int(duration / transcription.VAD_FRAME_S)
        mask = np.zeros(n_frames, dtype=bool)
        a_voiced = int(233.64 / transcription.VAD_FRAME_S)
        b_voiced = int(234.50 / transcription.VAD_FRAME_S)
        mask[a_voiced:b_voiced] = True
        # Stray single voiced blip 21s later at 256.10s
        mask[int(256.10 / transcription.VAD_FRAME_S)] = True

        words = [
            {"text": "Hey", "t": 233.64, "end": 256.20},
            {"text": "ghost", "t": 240.00, "end": 250.00},  # completely unvoiced 10s span
        ]
        transcription._trim_and_clamp_words(words, mask, duration)
        self.assertAlmostEqual(words[0]["t"], 233.64, delta=0.05)
        self.assertLessEqual(words[0]["end"], 234.65, f"Outro tail was not clamped: {words[0]}")
        self.assertLessEqual(words[1]["end"] - words[1]["t"], 1.0, f"Unvoiced word stayed stretched: {words[1]}")

    def test_sanitize_asr_words_repairs_spikes_and_drops_chunk_rewinds(self) -> None:
        # Case 1: isolated forward spike (83.94 inside 76.5..77.5) repaired in spoken order
        spike_words = [
            {"text": "wir", "t": 76.20, "end": 76.45},
            {"text": "komm", "t": 76.50, "end": 76.70},
            {"text": "aus", "t": 83.94, "end": 84.20},  # glitch spike!
            {"text": "Frankfurt", "t": 76.84, "end": 77.20},
            {"text": "am", "t": 77.25, "end": 77.45},
        ]
        clean_spike = transcription._sanitize_asr_words(spike_words, max_dur=100.0)
        self.assertEqual([w["text"] for w in clean_spike], ["wir", "komm", "aus", "Frankfurt", "am"])
        ts = [w["t"] for w in clean_spike]
        self.assertEqual(ts, sorted(ts))
        self.assertGreaterEqual(clean_spike[2]["t"], 76.50)
        self.assertLessEqual(clean_spike[2]["end"], 76.90)

        # Case 2: multi-word backward chunk-overlap duplicate rewind dropped cleanly
        rewind_words = [
            {"text": "Schande", "t": 76.80, "end": 77.15},
            {"text": "Menschheit", "t": 77.20, "end": 77.60},
            {"text": "Frankfurt", "t": 83.40, "end": 83.85},
            {"text": "Main", "t": 83.94, "end": 84.15},
            # Chunk boundary rewinds 7s and repeats already-emitted words!
            {"text": "Schande", "t": 76.84, "end": 77.12},
            {"text": "Menschheit", "t": 77.22, "end": 77.58},
            {"text": "dabei", "t": 84.30, "end": 84.70},
        ]
        clean_rewind = transcription._sanitize_asr_words(rewind_words, max_dur=100.0)
        self.assertEqual([w["text"] for w in clean_rewind], ["Schande", "Menschheit", "Frankfurt", "Main", "dabei"])
        ts2 = [w["t"] for w in clean_rewind]
        self.assertEqual(ts2, sorted(ts2))

    def test_plain_lrclib_anchored_with_local_asr_before_ctc_and_no_double_call(self) -> None:
        sr = transcription.ASR_SR
        wav = np.zeros(16 * sr, dtype=np.float32)
        wav[8 * sr : 14 * sr] = _synth_voice_note(330.0, 6.0, sr=sr, amp=0.5)

        plain_ref = transcription.ReferenceLyrics(
            source="lrclib-plain",
            lines=["Hello shining world", "Sing it loud tonight"],
            line_times=None,
            synced=False,
        )
        local_words = [
            {"text": "Hello", "t": 8.60, "end": 9.00},
            {"text": "shining", "t": 9.05, "end": 9.55},
            {"text": "world", "t": 9.60, "end": 10.10},
            {"text": "Sing", "t": 11.20, "end": 11.55},
            {"text": "it", "t": 11.60, "end": 11.80},
            {"text": "loud", "t": 11.85, "end": 12.25},
            {"text": "tonight", "t": 12.30, "end": 12.90},
        ]
        captured_ctc_kwargs: dict = {}

        def _fake_ctc(_wav, _mask, _regions, _ref, **kwargs):
            captured_ctc_kwargs.update(kwargs)
            return None  # force fallback to verify ASR is NOT called a second time!

        with (
            mock.patch("app.services.karaoke.transcription.fetch_lrclib_reference", return_value=plain_ref),
            mock.patch(
                "app.services.karaoke.transcription._run_vocal_asr", return_value=(local_words, transcription.ASR_ENGINE)
            ) as local_asr,
            mock.patch(
                "app.services.karaoke.transcription._try_ctc_reference_alignment", side_effect=_fake_ctc
            ),
        ):
            res = transcription.transcribe_vocals(wav, sr, artist="Test", title="Song")

        # ASR called ONCE, anchor_times & anchor_ends forwarded to CTC, fallback reused alignment!
        self.assertEqual(local_asr.call_count, 1)
        self.assertIsNotNone(captured_ctc_kwargs.get("anchor_times"))
        self.assertIsNotNone(captured_ctc_kwargs.get("anchor_ends"))
        self.assertAlmostEqual(captured_ctc_kwargs["anchor_times"][0], 8.60, delta=0.1)
        self.assertAlmostEqual(captured_ctc_kwargs["anchor_times"][1], 11.20, delta=0.1)
        self.assertEqual(res["source"], f"karaoke-ref-{transcription.ASR_ENGINE}")
        self.assertEqual(len(res["lines"]), 2)

    def test_sanitize_asr_words_caps_stretched_chorus_skip_and_unmatched_anchors_span_gap(self) -> None:
        # Reproduces the exact 3668858292 Groq bug: Whisper skips a repeated hook
        # (18..27.8s) and stretches the preceding word "dabei." across 10.42 seconds.
        raw_asr = [
            {"text": "Spaßgetränke", "t": 15.80, "end": 17.20},
            {"text": "dabei.", "t": 17.35, "end": 27.77},  # 10.42s stretched tail!
            {"text": "Okay,", "t": 27.83, "end": 28.33},
            {"text": "weiter", "t": 28.40, "end": 29.10},
        ]
        sanitized = transcription._sanitize_asr_words(raw_asr, max_dur=40.0)
        self.assertLessEqual(
            sanitized[1]["end"] - sanitized[1]["t"],
            1.5,
            f"Stretched ASR word was not capped: {sanitized[1]}",
        )
        self.assertLessEqual(sanitized[1]["end"], 18.5)

        # Align 4 reference lines where the middle 2 lines were skipped by Whisper.
        ref = transcription.ReferenceLyrics(
            source="lrclib-plain",
            lines=[
                "Spaßgetränke dabei",
                "Erste übersprungene Hook Zeile",
                "Zweite übersprungene Hook Zeile",
                "Okay weiter",
            ],
            line_times=None,
            synced=False,
        )
        mask = np.ones(2000, dtype=bool)
        detailed = transcription._align_reference_to_asr_detailed(ref, sanitized, mask, duration=40.0)
        self.assertIsNotNone(detailed)
        assert detailed is not None
        out_lines, _meta, matched_flags = detailed
        self.assertEqual(matched_flags, [True, False, False, True])
        # Skipped middle lines must spread across the ~9.5s gap instead of squeezing into 0.06s!
        self.assertGreater(out_lines[2]["words"][-1]["end"] - out_lines[1]["t"], 5.0)

        # Unmatched lines become None anchors and inherit the full [L0..L3] gap in _build_line_bands.
        anchor_times = [float(ln["t"]) if m else None for ln, m in zip(out_lines, matched_flags)]
        anchor_ends = [float(ln["words"][-1]["end"]) if m else None for ln, m in zip(out_lines, matched_flags)]
        bands = transcription._build_line_bands(
            [ln["text"].split() for ln in out_lines],
            [4, 4, 4, 4],
            anchor_times,
            line_ends=anchor_ends,
            lrc_offset=0.0,
            frame_s=0.02,
            total_frames=2000,
            duration=40.0,
            band_slack_s=2.5,
        )
        # Token layout: [STAR0, L0(4), STAR1, L1(4), STAR2, L2(4), STAR3, L3(4), STAR4]
        l0_band = bands[1]
        l1_band = bands[6]
        l3_band = bands[16]
        self.assertLess(l0_band[1] * 0.02, 22.0)  # L0 stays tightly banded around ~18s
        self.assertLessEqual(l1_band[0] * 0.02, 16.0)  # L1 can start right after L0
        self.assertGreaterEqual(l1_band[1] * 0.02, 30.0)  # L1 spans all the way to L3 + slack
        self.assertGreaterEqual(l3_band[0] * 0.02, 25.0)  # L3 stays tightly banded around ~27.8s


class EncodingAndWorkerTests(unittest.TestCase):
    def test_only_lyrics_workers_use_no_words_exit_code(self) -> None:
        for mode, exc, code in (
            ("lyrics", transcription.NoRecognizedWords("empty"), worker.NO_WORDS_EXIT_CODE),
            ("vocals", transcription.NoRecognizedWords("empty"), worker.NO_WORDS_EXIT_CODE),
            ("karaoke", transcription.NoRecognizedWords("empty"), 1),
            ("lyrics", transcription.KaraokeTranscriptionError("invalid timestamps"), 1),
        ):
            with (
                self.subTest(mode=mode, exc=type(exc)),
                mock.patch.object(sys, "stdout"),
                mock.patch.object(sys, "stderr"),
                mock.patch.object(worker.logging, "basicConfig"),
                mock.patch.object(worker.signal, "signal"),
                mock.patch.object(worker, "run_pipeline", side_effect=exc),
            ):
                argv = ["--mode", mode, "--input", "input", "--out-dir", "result", "--track-id", "1"]
                self.assertEqual(worker.main(argv), code)

    def test_encode_stem_m4a_atomic_and_playable(self) -> None:
        sr = 44100
        tone = _synth_voice_note(440.0, 1.0, sr=sr)
        stereo = np.stack([tone, tone], axis=0)
        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "vocals.m4a"
            with mock.patch.object(subprocess, "run", wraps=subprocess.run) as encode:
                separation.encode_stem_m4a(stereo, sr, out_path, bitrate="192k")
            command = encode.call_args.args[0]
            self.assertEqual(command[command.index("-aac_pns") + 1], "0")
            self.assertEqual(command[command.index("-b:a") + 1], "192k")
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

            def fake_separate(_path, *, overlap, threads, storage_dir, progress_cb=None):
                self.assertEqual(storage_dir, tmp_path)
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
            self.assertEqual(KARAOKE_VERSION, 2)
            self.assertEqual(manifest["version"], KARAOKE_VERSION)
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
