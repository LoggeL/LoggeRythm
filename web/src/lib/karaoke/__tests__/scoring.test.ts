import assert from "node:assert/strict";
import test from "node:test";
import type { KaraokePitchNote } from "@/types";
import {
  KaraokeScorer,
  MAX_SINGSTAR_SCORE,
  classifyPitchHit,
  comboMultiplier,
  formatPitchNotePill,
  hzToMidi,
  midiToHz,
  midiToNoteName,
  ratingForScore,
  semitoneError,
} from "../scoring";
import { detectPitchMpm, runPitchDetectorSelfCheck } from "../micPitch";

function synthSine(hz: number, sampleRate: number, length = 2048, amplitude = 0.5): Float32Array {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    buf[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / sampleRate);
  }
  return buf;
}

function makeNote(
  start: number,
  end: number,
  midi: number,
  golden = false,
  text: string | null = "la",
): KaraokePitchNote {
  return {
    start,
    end,
    midi,
    midi_float: midi,
    confidence: 0.95,
    golden,
    text,
  };
}

test("semitoneError supports octave-folded matching and strict raw matching", () => {
  // Singing one octave below A4 (A3 = 57 vs A4 = 69) is 0 error when octave-tolerant.
  const folded = semitoneError(57, 69, true);
  assert.ok(Math.abs(folded.signed) < 1e-9);
  assert.ok(Math.abs(folded.abs) < 1e-9);

  // Two octaves up + 0.3 semitones sharp folds to +0.3.
  const sharp = semitoneError(93.3, 69, true);
  assert.ok(Math.abs(sharp.signed - 0.3) < 1e-6);
  assert.ok(Math.abs(sharp.abs - 0.3) < 1e-6);

  // One octave down and 0.4 semitones flat folds to -0.4.
  const flat = semitoneError(56.6, 69, true);
  assert.ok(Math.abs(flat.signed - -0.4) < 1e-6);

  // Strict mode preserves full 12-semitone distance.
  const strict = semitoneError(57, 69, false);
  assert.equal(strict.signed, -12);
  assert.equal(strict.abs, 12);
});

test("classifyPitchHit enforces Perfect (<=0.65), Good (<=1.15), and Miss thresholds", () => {
  assert.equal(classifyPitchHit(69.0, 69, true).quality, "perfect");
  assert.equal(classifyPitchHit(57.6, 69, true).quality, "perfect"); // octave-folded +0.6
  assert.equal(classifyPitchHit(69.65, 69, true).quality, "perfect");
  assert.equal(classifyPitchHit(69.9, 69, true).quality, "good");
  assert.equal(classifyPitchHit(68.0, 69, true).quality, "good"); // -1.0 semitone
  assert.equal(classifyPitchHit(70.5, 69, true).quality, "miss");
  assert.equal(classifyPitchHit(57.0, 69, false).quality, "miss");
});

test("MIDI helpers and note pill formatting stay exact", () => {
  assert.equal(midiToNoteName(69), "A4");
  assert.equal(midiToNoteName(60), "C4");
  assert.equal(midiToNoteName(48), "C3");
  assert.ok(Math.abs(midiToHz(69) - 440) < 1e-9);
  assert.ok(Math.abs(hzToMidi(261.6255653) - 60) < 1e-4);
  assert.equal(formatPitchNotePill(69.04).label, "A4 +4¢");
  assert.equal(formatPitchNotePill(60 - 0.12).label, "C4 -12¢");
});

test("comboMultiplier and ratingForScore follow SingStar bands", () => {
  assert.equal(comboMultiplier(0), 1);
  assert.equal(comboMultiplier(2), 1);
  assert.equal(comboMultiplier(3), 2);
  assert.equal(comboMultiplier(5), 2);
  assert.equal(comboMultiplier(6), 3);
  assert.equal(comboMultiplier(11), 3);
  assert.equal(comboMultiplier(12), 4);

  assert.equal(ratingForScore(9200), "S");
  assert.equal(ratingForScore(8500), "S");
  assert.equal(ratingForScore(7400), "A");
  assert.equal(ratingForScore(5200), "B");
  assert.equal(ratingForScore(4999), "C");
});

test("KaraokeScorer awards exact 10,000 S-rank on a perfect playthrough with combos and golden notes", () => {
  const notes: KaraokePitchNote[] = Array.from({ length: 14 }, (_, idx) =>
    makeNote(idx * 1.0, idx * 1.0 + 0.8, 60 + (idx % 5), idx === 5 || idx === 13),
  );
  const scorer = new KaraokeScorer(notes, { octaveTolerant: true });

  // Simulate 50fps frames across the entire song singing one octave lower (octave-tolerant).
  const dt = 0.02;
  for (let step = 0; step <= Math.ceil(15.0 / dt); step += 1) {
    const t = step * dt;
    const activeIdx = scorer.findActiveNoteIndex(t);
    const sungMidi = activeIdx >= 0 ? notes[activeIdx].midi - 12 : null;
    scorer.evaluateFrame(t, sungMidi, dt);
  }
  scorer.finalizeSong();

  const snap = scorer.getSnapshot();
  assert.equal(snap.score, MAX_SINGSTAR_SCORE);
  assert.equal(snap.rating, "S");
  assert.equal(snap.notesHit, 14);
  assert.equal(snap.goldenHits, 2);
  assert.equal(snap.maxCombo, 14);
  assert.equal(snap.multiplier, 4);
  assert.ok(snap.accuracy > 0.99);
  for (let i = 0; i < notes.length; i += 1) {
    assert.ok(scorer.getNoteCoverage(i) > 0.99);
  }
});

test("KaraokeScorer weights golden notes 2x and resets combo on missed notes", () => {
  const notes: KaraokePitchNote[] = [
    makeNote(0.0, 1.0, 60, false),
    makeNote(1.2, 2.2, 62, true), // golden = 2x weight
    makeNote(2.4, 3.4, 64, false),
    makeNote(3.6, 4.6, 65, false),
  ];

  // Run A: hit ONLY the golden note
  const scorerGolden = new KaraokeScorer(notes);
  // Run B: hit ONLY one regular note (same duration)
  const scorerNormal = new KaraokeScorer(notes);

  const dt = 0.02;
  for (let step = 0; step <= 250; step += 1) {
    const t = step * dt;
    const idx = scorerGolden.findActiveNoteIndex(t);
    scorerGolden.evaluateFrame(t, idx === 1 ? 62 : null, dt);
    scorerNormal.evaluateFrame(t, idx === 0 ? 60 : null, dt);
  }
  scorerGolden.finalizeSong();
  scorerNormal.finalizeSong();

  const goldenSnap = scorerGolden.getSnapshot();
  const normalSnap = scorerNormal.getSnapshot();
  assert.equal(goldenSnap.goldenHits, 1);
  assert.equal(normalSnap.goldenHits, 0);
  // Golden note earns strictly 2x the score of an equal-duration regular note at x1 combo.
  assert.ok(
    Math.abs(goldenSnap.score - normalSnap.score * 2) <= 2,
    `Expected golden (${goldenSnap.score}) ~= 2x normal (${normalSnap.score})`,
  );

  // Verify combo breaks when a note is missed in the middle
  const scorerCombo = new KaraokeScorer(notes);
  for (let step = 0; step <= 250; step += 1) {
    const t = step * dt;
    const idx = scorerCombo.findActiveNoteIndex(t);
    // Hit notes 0, 1; miss note 2; hit note 3
    const sung = idx === 0 ? 60 : idx === 1 ? 62 : idx === 3 ? 65 : null;
    scorerCombo.evaluateFrame(t, sung, dt);
  }
  scorerCombo.finalizeSong();
  const comboSnap = scorerCombo.getSnapshot();
  assert.equal(comboSnap.notesHit, 3);
  assert.equal(comboSnap.maxCombo, 2);
  assert.equal(comboSnap.combo, 1);

  // Seeking back to 0 resets cleanly
  scorerCombo.handleSeek(0);
  assert.equal(scorerCombo.getSnapshot().score, 0);
  assert.equal(scorerCombo.getSnapshot().combo, 0);
});

test("detectPitchMpm accurately tracks synthetic sine waves across vocal range (C3, C4, A4, A5)", () => {
  const sampleRate = 48_000;
  const targets = [
    { name: "C3", hz: 130.8128, midi: 48 },
    { name: "C4", hz: 261.6256, midi: 60 },
    { name: "A4", hz: 440.0, midi: 69 },
    { name: "A5", hz: 880.0, midi: 81 },
  ];

  for (const target of targets) {
    const frame = synthSine(target.hz, sampleRate, 2048, 0.45);
    const detected = detectPitchMpm(frame, sampleRate);
    assert.notEqual(detected.hz, null, `Expected pitch detection for ${target.name} (${target.hz} Hz)`);
    assert.notEqual(detected.midi, null);
    const centsErr = Math.abs(1200 * Math.log2((detected.hz as number) / target.hz));
    assert.ok(
      centsErr < 12,
      `${target.name}: detected ${detected.hz?.toFixed(2)} Hz vs ${target.hz} Hz (${centsErr.toFixed(1)} cents error)`,
    );
    assert.ok(detected.clarity > 0.9, `${target.name}: expected high clarity, got ${detected.clarity}`);
  }
});

test("detectPitchMpm rejects silence and uncorrelated noise, and 440 Hz self-check passes", () => {
  const silence = new Float32Array(2048);
  const silentRes = detectPitchMpm(silence, 48_000);
  assert.equal(silentRes.hz, null);
  assert.equal(silentRes.midi, null);

  // Deterministic pseudo-random noise
  const noise = new Float32Array(2048);
  let seed = 1337;
  for (let i = 0; i < noise.length; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    noise[i] = ((seed / 0xffffffff) * 2 - 1) * 0.25;
  }
  const noiseRes = detectPitchMpm(noise, 48_000);
  assert.equal(noiseRes.hz, null);

  const check = runPitchDetectorSelfCheck(440, 48_000);
  assert.ok(Math.abs(check.centsError) < 10, `Self-check cents error too high: ${check.centsError}`);
  assert.ok(check.clarity > 0.95);
});
