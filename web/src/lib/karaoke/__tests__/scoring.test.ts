import assert from "node:assert/strict";
import test from "node:test";
import type { KaraokePitchNote } from "@/types";
import {
  KaraokeScorer,
  MAX_SINGSTAR_SCORE,
  classifyPitchHit,
  classifyRapNotes,
  comboMultiplier,
  createOctaveDisplayState,
  formatPitchNotePill,
  hzToMidi,
  midiToHz,
  midiToNoteName,
  ratingForScore,
  resolveDisplayOctaveMidi,
  resolveNoteRapFlags,
  semitoneError,
} from "../scoring";
import {
  CausalPitchSmoother,
  DEFAULT_CUTOFF_RATIO,
  DEFAULT_MIN_CLARITY,
  DEFAULT_MIN_HZ,
  DEFAULT_MIN_RMS,
  detectPitchMpm,
  runPitchDetectorSelfCheck,
  type MicPitchSample,
} from "../micPitch";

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

test("detectPitchMpm uses cutoffRatio=0.80 to avoid subharmonic -12/-19 st snaps on harmonic-rich vocals", () => {
  assert.equal(DEFAULT_CUTOFF_RATIO, 0.8);
  assert.equal(DEFAULT_MIN_HZ, 75);
  assert.equal(DEFAULT_MIN_CLARITY, 0.62);
  assert.equal(DEFAULT_MIN_RMS, 0.006);

  // Realistic singing G4 (392 Hz, MIDI 67) with strong 2nd/3rd harmonics plus
  // subtle subharmonic/octave modulation that caused cutoffRatio=0.88 to snap -12/-19 st down.
  const sampleRate = 48_000;
  const f0 = 392.0; // G4 (MIDI 67)
  const buf = new Float32Array(2048);
  for (let i = 0; i < buf.length; i += 1) {
    const t = i / sampleRate;
    // Period-2 amplitude flutter (~18%) makes the 2*T subharmonic NSDF peak slightly
    // taller than the 1*T fundamental peak (reproducing real human vocal jitter).
    const ampMod = 1 + 0.22 * Math.sin(2 * Math.PI * (f0 * 0.5) * t);
    buf[i] =
      ampMod *
      (0.28 * Math.sin(2 * Math.PI * f0 * t) +
        0.34 * Math.sin(2 * Math.PI * 2 * f0 * t + 0.4) +
        0.2 * Math.sin(2 * Math.PI * 3 * f0 * t + 1.1) +
        0.08 * Math.sin(2 * Math.PI * 4 * f0 * t + 0.2));
  }

  const detected = detectPitchMpm(buf, sampleRate);
  assert.notEqual(detected.midi, null, "Expected voiced detection on harmonic-rich G4 vocal");
  assert.ok(
    Math.abs((detected.midi as number) - 67) < 0.35,
    `Expected G4 (~67.0), got MIDI ${detected.midi?.toFixed(2)} (subharmonic snap!)`,
  );

  // Also verify 96 kHz studio interface 4x decimation reaches baritone E2 (82.41 Hz / MIDI 40)
  // and 16 kHz HFP Bluetooth reaches C4 (261.63 Hz / MIDI 60).
  const e2At96k = synthSine(82.41, 96_000, 4096, 0.35);
  const res96k = detectPitchMpm(e2At96k, 96_000);
  assert.notEqual(res96k.midi, null);
  assert.ok(
    Math.abs((res96k.midi as number) - 40) < 0.35,
    `Expected E2 (~40.0) at 96 kHz, got ${res96k.midi?.toFixed(2)}`,
  );

  const c4At16k = synthSine(261.6256, 16_000, 1024, 0.35);
  const res16k = detectPitchMpm(c4At16k, 16_000);
  assert.notEqual(res16k.midi, null);
  assert.ok(
    Math.abs((res16k.midi as number) - 60) < 0.35,
    `Expected C4 (~60.0) at 16 kHz, got ${res16k.midi?.toFixed(2)}`,
  );
});

test("CausalPitchSmoother enforces 2-frame onset, 5-frame median outlier rejection, clean leap snap, and plosive hang", () => {
  const smoother = new CausalPitchSmoother();
  let ts = 0;
  const feed = (midi: number | null): MicPitchSample => {
    ts += 11;
    return smoother.push({
      hz: midi === null ? null : midiToHz(midi),
      midi,
      clarity: midi === null ? 0.1 : 0.9,
      rms: midi === null ? 0.004 : 0.12,
      timestampMs: ts,
    });
  };

  // Single isolated consonant click is completely rejected by 2-frame onset debounce,
  // while preserving pre-smoother `rawMidi` for offline diagnostics.
  const isolatedClick = feed(65);
  assert.equal(isolatedClick.midi, null);
  assert.equal(isolatedClick.rawMidi, 65);
  assert.equal(feed(null).midi, null);

  // 2 consecutive voiced frames open the voiced run cleanly.
  const firstOnset = feed(60.0);
  assert.equal(firstOnset.midi, null);
  assert.equal(firstOnset.rawMidi, 60.0);
  const onset = feed(60.0);
  assert.notEqual(onset.midi, null);
  assert.equal(onset.rawMidi, 60.0);
  assert.ok(Math.abs((onset.midi as number) - 60.0) < 0.05);

  // Inject an extreme single-frame +12 st octave spike -> 5-frame median completely rejects it,
  // while `rawMidi` records the raw 72.0 reading for debug export.
  const spiked = feed(72.0);
  assert.notEqual(spiked.midi, null);
  assert.equal(spiked.rawMidi, 72.0);
  assert.ok(
    Math.abs((spiked.midi as number) - 60.0) < 0.25,
    `Expected outlier rejection near 60, got ${spiked.midi}`,
  );
  assert.ok(Math.abs((feed(60.0).midi as number) - 60.0) < 0.25);
  assert.ok(Math.abs((feed(60.0).midi as number) - 60.0) < 0.25);

  // Real melodic leap of +7 semitones (> 3.5 st) snaps cleanly once median shifts (3 frames = ~32 ms).
  feed(67.0);
  feed(67.0);
  const leaped = feed(67.0);
  assert.notEqual(leaped.midi, null);
  assert.equal(leaped.rawMidi, 67.0);
  assert.ok(
    Math.abs((leaped.midi as number) - 67.0) < 0.05,
    `Expected clean leap snap to 67.0, got ${leaped.midi}`,
  );

  // Brief 2-frame plosive dip holds pitch with rawMidi=null, 3rd unvoiced frame resets cleanly to null.
  const hang1 = feed(null);
  assert.ok(Math.abs((hang1.midi as number) - 67.0) < 0.05);
  assert.equal(hang1.rawMidi, null);
  assert.ok(Math.abs((feed(null).midi as number) - 67.0) < 0.05);
  assert.equal(feed(null).midi, null);
});

test("resolveDisplayOctaveMidi eliminates +/-12 and +/-24 st teleporting while stepping smoothly on sustained shifts", () => {
  const state = createOctaveDisplayState();
  // Exact Alligatoah octave-doubled note sequence from prod audit (#114/#115) with median 59.
  const rapidTargets = [58, 71, 54, 68, 56];
  let wall = 10.0;
  for (const target of rapidTargets) {
    // 6 frames (~100 ms) per note while singer holds steady C4 (60.0).
    for (let f = 0; f < 6; f += 1) {
      wall += 0.016;
      const displayed = resolveDisplayOctaveMidi(state, 60.0, target, 59, wall, true);
      assert.equal(
        displayed,
        60.0,
        `Steady C4 must not teleport on target ${target}; got ${displayed}`,
      );
    }
  }

  // Sustained singing 12 semitones above target (> 8.5 st outside band for >= 12 frames)
  // smoothly steps shift by -12 once hysteresis threshold is reached.
  let stepped: number | null = null;
  for (let f = 0; f < 12; f += 1) {
    wall += 0.016;
    stepped = resolveDisplayOctaveMidi(state, 72.0, 60, 59, wall, true);
  }
  assert.equal(stepped, 60.0, "Expected smooth -12 st step after 12 consecutive out-of-band frames");

  // After > 2.0s silence, octave shift re-initializes cleanly against activeTargetMidi
  // (NOT global songMedianMidi, preventing +12 st init jumps when Verse 2 skews the song median).
  wall += 2.5;
  const reanchored = resolveDisplayOctaveMidi(state, 48.0, 60, 59, wall, true);
  assert.equal(reanchored, 60.0, "Expected baritone C3 (48) to re-anchor +12 st to C4 (60) after silence");

  // Frieden Verse 1 repro: global songMedian=59, Verse 1 target=51, singer=50.5 -> shift must be 0 (not +12!).
  const friedenState = createOctaveDisplayState();
  const friedenDisplay = resolveDisplayOctaveMidi(friedenState, 50.5, 51, 59, 1.0, true);
  assert.equal(friedenDisplay, 50.5, "Expected shift=0 against activeTargetMidi=51 despite songMedian=59");
  assert.equal(friedenState.shift, 0);

  // When activeTargetMidi is null, falls back cleanly to songMedianMidi.
  const fallbackState = createOctaveDisplayState();
  const fallbackDisplay = resolveDisplayOctaveMidi(fallbackState, 48.0, null, 60, 1.0, true);
  assert.equal(fallbackDisplay, 60.0);
});

test("classifyRapNotes and resolveNoteRapFlags separate rap verses from melodic choruses and respect explicit flags", () => {
  // 8 rapid percussive rap notes (0.14s each) followed by 4 sustained melodic chorus notes (0.9s each).
  const rapVerse: KaraokePitchNote[] = Array.from({ length: 8 }, (_, idx) =>
    makeNote(idx * 0.22, idx * 0.22 + 0.14, 51, false, `r${idx}`),
  );
  const melodicChorus: KaraokePitchNote[] = Array.from({ length: 4 }, (_, idx) =>
    makeNote(6.0 + idx * 1.1, 6.0 + idx * 1.1 + 0.9, 60 + idx, idx === 1, `m${idx}`),
  );
  const combined = [...rapVerse, ...melodicChorus];

  const classified = classifyRapNotes(combined);
  assert.deepEqual(
    classified.slice(0, 8),
    Array(8).fill(true),
    "Expected all 8 rapid verse notes to be classified as rap",
  );
  assert.deepEqual(
    classified.slice(8),
    Array(4).fill(false),
    "Expected all 4 sustained melodic chorus notes to stay strictly melodic",
  );

  // Cached v2 notes with `rap: null` trigger fallback classifier; explicit boolean overrides it.
  const cachedNull = combined.map((n) => ({ ...n, rap: null }));
  assert.deepEqual(resolveNoteRapFlags(cachedNull), classified);

  const explicitOverride = combined.map((n, i) => ({ ...n, rap: i === 0 }));
  assert.deepEqual(
    resolveNoteRapFlags(explicitOverride),
    combined.map((_, i) => i === 0),
  );
});

test("KaraokeScorer scores rap notes on timing/presence while keeping melodic notes strictly pitched", () => {
  const notes: KaraokePitchNote[] = [
    { ...makeNote(0.0, 0.5, 51, false, "rap1"), rap: true },
    { ...makeNote(0.6, 1.1, 51, false, "rap2"), rap: true },
    { ...makeNote(1.5, 2.5, 62, true, "chorus"), rap: false },
  ];
  const scorer = new KaraokeScorer(notes, { octaveTolerant: true });

  // 1. Rap note 0: voiced speech 4 semitones off target (MIDI 47 vs 51) -> still 100% perfect hit!
  const dt = 0.05;
  for (let step = 0; step < 10; step += 1) {
    const res = scorer.evaluateFrame(step * dt + 0.01, 47.0, dt, 0.06, 0.002);
    assert.equal(res.rapNow, true);
    assert.equal(res.hitNow, true);
    assert.equal(res.comparison?.quality, "perfect");
  }

  // 2. Rap note 1: unvoiced percussive consonants (midi=null, rms=0.025 >= 0.012) -> 0.80 good hit,
  //    while quiet room bleed (rms=0.004) or below adaptive noise gate misses!
  const bleedRes = scorer.evaluateFrame(0.62, null, dt, 0.004, 0.002);
  assert.equal(bleedRes.hitNow, false);
  const noiseGatedRes = scorer.evaluateFrame(0.67, null, dt, 0.018, 0.01); // gate = 0.025
  assert.equal(noiseGatedRes.hitNow, false);
  for (let step = 0; step < 8; step += 1) {
    const percRes = scorer.evaluateFrame(0.72 + step * dt, null, dt, 0.03, 0.002);
    assert.equal(percRes.rapNow, true);
    assert.equal(percRes.hitNow, true);
    assert.equal(percRes.comparison?.quality, "good");
  }

  // 3. Melodic Golden chorus note 2: singing 4 semitones off (58 vs 62) MUST still miss strictly!
  for (let step = 0; step < 16; step += 1) {
    const melRes = scorer.evaluateFrame(1.55 + step * dt, 58.0, dt, 0.1, 0.002);
    assert.equal(melRes.rapNow, false);
    assert.equal(melRes.goldenNow, true);
    assert.equal(melRes.hitNow, false);
  }

  scorer.finalizeSong();
  const snap = scorer.getSnapshot();
  assert.equal(snap.totalRapNotes, 2);
  assert.equal(snap.rapNotesHit, 2);
  assert.equal(snap.totalMelodicNotes, 1);
  assert.equal(snap.melodicNotesHit, 0);
  assert.equal(snap.goldenHits, 0);
  assert.ok(snap.rapAccuracy > 0.75);
  assert.equal(snap.melodicAccuracy, 0);
});
