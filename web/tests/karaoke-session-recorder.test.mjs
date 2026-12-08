import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

const resolver = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      if (!/\.(?:[cm]?js|ts|tsx|json)$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  KaraokeSessionRecorder,
  analyzeSessionRecording,
  encodeMonoWav,
  encodeMonoWavBytes,
} = await import("../src/lib/karaoke/sessionRecorder.ts");

resolver.deregister();

function makePitchData(notes) {
  return {
    version: 2,
    hop_ms: 40,
    min_midi: 55,
    max_midi: 72,
    median_midi: 62,
    notes,
    contour_midi: [],
  };
}

function makeNote(start, end, midi = 62) {
  return {
    start,
    end,
    midi,
    midi_float: midi,
    confidence: 0.95,
    golden: false,
    text: "la",
  };
}

function deterministicNoise(length, amplitude, seedInit = 42) {
  const buf = new Float32Array(length);
  let seed = seedInit >>> 0;
  for (let i = 0; i < length; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    buf[i] = ((seed / 0xffffffff) * 2 - 1) * amplitude;
  }
  return buf;
}

test("encodeMonoWav produces a valid 16-bit PCM RIFF/WAVE header and exact sample payload", async () => {
  const sampleRate = 48_000;
  const samples = new Float32Array([0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5]);
  const bytes = encodeMonoWavBytes(samples, sampleRate);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  assert.equal(bytes.byteLength, 44 + samples.length * 2);
  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), "RIFF");
  assert.equal(view.getUint32(4, true), 36 + samples.length * 2);
  assert.equal(String.fromCharCode(...bytes.subarray(8, 12)), "WAVE");
  assert.equal(String.fromCharCode(...bytes.subarray(12, 16)), "fmt ");
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), sampleRate);
  assert.equal(view.getUint32(28, true), sampleRate * 2);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(String.fromCharCode(...bytes.subarray(36, 40)), "data");
  assert.equal(view.getUint32(40, true), samples.length * 2);

  // Verify PCM sample encoding & clamping
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(46, true), Math.round(0.5 * 0x7fff));
  assert.equal(view.getInt16(48, true), Math.round(-0.5 * 0x8000));
  assert.equal(view.getInt16(50, true), 0x7fff);
  assert.equal(view.getInt16(52, true), -0x8000);
  assert.equal(view.getInt16(54, true), 0x7fff); // clamped +1.5
  assert.equal(view.getInt16(56, true), -0x8000); // clamped -1.5

  const blob = encodeMonoWav(samples, sampleRate);
  assert.equal(blob.type, "audio/wav");
  assert.equal(blob.size, 44 + samples.length * 2);
});

test("KaraokeSessionRecorder places chunks phase-locked on song timeline and re-anchors on seek", () => {
  const sampleRate = 10_000;
  const recorder = new KaraokeSessionRecorder(12);
  const chunk = new Float32Array(1000).fill(0.25); // 0.1s chunk

  // Simulate continuous playback with ±10 ms JS timer jitter (within 80 ms tolerance -> gapless).
  for (let i = 0; i < 20; i += 1) {
    const jitter = (i % 2 === 0 ? 0.008 : -0.007);
    recorder.appendAudioChunk(chunk, sampleRate, (i + 1) * 0.1 + jitter);
  }
  assert.ok(
    Math.abs(recorder.getRecordedDurationSec() - 2.0) <= 0.15,
    `Expected ~2.0s recorded, got ${recorder.getRecordedDurationSec()}`,
  );

  // Pause & seek to t = 5.0s, append 1.0s of 0.5 amplitude chunks.
  recorder.notifyPauseOrSeek();
  const chunk2 = new Float32Array(1000).fill(0.5);
  for (let i = 0; i < 10; i += 1) {
    recorder.appendAudioChunk(chunk2, sampleRate, 5.0 + (i + 1) * 0.1);
  }

  const audio = recorder.getAudioData();
  assert.notEqual(audio, null);
  assert.ok(Math.abs(audio.recordedSec - 3.0) <= 0.2);
  // Check exact audio placement at 0.5s (0.25), 3.0s (unrecorded 0), and 5.5s (0.5).
  assert.equal(audio.samples[5_000], 0.25);
  assert.equal(audio.samples[30_000], 0);
  assert.equal(audio.samples[55_000], 0.5);

  recorder.clear();
  assert.equal(recorder.getAudioData(), null);
  assert.equal(recorder.getRecordedDurationSec(), 0);
});

test("analyzeSessionRecording detects SNR, clipping, quiet mic, and noisy mic accurately", () => {
  const sampleRate = 16_000;
  const pitch = makePitchData([makeNote(0.5, 1.5), makeNote(2.0, 3.0)]);
  const len = sampleRate * 4;

  // 1. Clean studio take: -48 dBFS noise floor + -12 dBFS vocal bursts -> "gut"
  const clean = deterministicNoise(len, 0.005, 101);
  for (let i = Math.round(0.5 * sampleRate); i < Math.round(1.5 * sampleRate); i += 1) {
    clean[i] += 0.35 * Math.sin((2 * Math.PI * 261.63 * i) / sampleRate);
  }
  for (let i = Math.round(2.0 * sampleRate); i < Math.round(3.0 * sampleRate); i += 1) {
    clean[i] += 0.35 * Math.sin((2 * Math.PI * 329.63 * i) / sampleRate);
  }
  const cleanDiag = analyzeSessionRecording(clean, sampleRate, [], pitch, 40);
  assert.equal(cleanDiag.micHealth, "gut");
  assert.ok(cleanDiag.snrDb > 20, `Expected SNR > 20 dB, got ${cleanDiag.snrDb}`);
  assert.equal(cleanDiag.clippingPercent, 0);

  // 2. Clipped take -> "uebersteuert"
  const clipped = clean.slice();
  for (let i = Math.round(0.5 * sampleRate); i < Math.round(1.5 * sampleRate); i += 1) {
    clipped[i] = Math.max(-1, Math.min(1, clipped[i] * 5));
  }
  const clipDiag = analyzeSessionRecording(clipped, sampleRate, [], pitch, 40);
  assert.equal(clipDiag.micHealth, "uebersteuert");
  assert.ok(clipDiag.clippingPercent > 1, `Expected clipping > 1%, got ${clipDiag.clippingPercent}`);

  // 3. Noisy take (low SNR) -> "verrauscht"
  const noisy = deterministicNoise(len, 0.16, 202);
  for (let i = Math.round(0.5 * sampleRate); i < Math.round(1.5 * sampleRate); i += 1) {
    noisy[i] += 0.14 * Math.sin((2 * Math.PI * 261.63 * i) / sampleRate);
  }
  const noisyDiag = analyzeSessionRecording(noisy, sampleRate, [], pitch, 40);
  assert.equal(noisyDiag.micHealth, "verrauscht");
  assert.ok(noisyDiag.snrDb < 11, `Expected low SNR < 11 dB, got ${noisyDiag.snrDb}`);

  // 4. Very quiet take -> "leise"
  const quiet = deterministicNoise(len, 0.0005, 303);
  for (let i = Math.round(0.5 * sampleRate); i < Math.round(1.5 * sampleRate); i += 1) {
    quiet[i] += 0.015 * Math.sin((2 * Math.PI * 261.63 * i) / sampleRate);
  }
  const quietDiag = analyzeSessionRecording(quiet, sampleRate, [], pitch, 40);
  assert.equal(quietDiag.micHealth, "leise");
});

test("analyzeSessionRecording estimates synthetic +120 ms delayed vocal latency within +/-25 ms", () => {
  const sampleRate = 16_000;
  const notes = [
    makeNote(0.6, 1.4, 60),
    makeNote(2.0, 2.9, 64),
    makeNote(3.5, 4.3, 67),
    makeNote(5.0, 5.8, 65),
  ];
  const pitch = makePitchData(notes);
  const len = sampleRate * 7;

  // Synthesize vocal bursts delayed by exactly +120 ms relative to reference notes.
  const trueDelaySec = 0.12;
  const delayed = deterministicNoise(len, 0.004, 777);
  for (const note of notes) {
    const startIdx = Math.round((note.start + trueDelaySec) * sampleRate);
    const endIdx = Math.round((note.end + trueDelaySec) * sampleRate);
    for (let i = startIdx; i < endIdx && i < len; i += 1) {
      delayed[i] += 0.3 * Math.sin((2 * Math.PI * 330 * i) / sampleRate);
    }
  }

  const telemetry = [
    { t: 0.7, sungMidi: 60.2, targetMidi: 60, clarity: 0.9, rms: 0.2, hit: true, delta: 0.2 },
    { t: 0.72, sungMidi: 60.4, targetMidi: 60, clarity: 0.9, rms: 0.2, hit: true, delta: 0.4 },
    { t: 0.74, sungMidi: 72.4, targetMidi: 60, clarity: 0.7, rms: 0.2, hit: false, delta: 0.4 },
    { t: 0.76, sungMidi: 60.3, targetMidi: 60, clarity: 0.9, rms: 0.2, hit: true, delta: 0.3 },
  ];

  const diag = analyzeSessionRecording(delayed, sampleRate, telemetry, pitch, 40);
  assert.ok(
    Math.abs(diag.estimatedOffsetMs - 120) <= 25,
    `Expected estimatedOffsetMs within +/-25 ms of +120 ms, got ${diag.estimatedOffsetMs} ms (conf=${diag.offsetConfidence})`,
  );
  assert.ok(
    diag.offsetConfidence >= 0.65,
    `Expected high offsetConfidence >= 0.65, got ${diag.offsetConfidence}`,
  );
  assert.equal(diag.voicedFrames, 4);
  assert.equal(diag.largeJumpCount, 2); // 60.4 -> 72.4 -> 60.3
  assert.ok(Math.abs(diag.meanSignedErrorSt - 0.325) < 0.02);
});
