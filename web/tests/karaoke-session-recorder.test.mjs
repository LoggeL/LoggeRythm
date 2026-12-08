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
  buildSessionDiagnosticsExport,
  detectAudioGateCliffs,
  encodeMonoWav,
  encodeMonoWavBytes,
  encodeStereoWav,
  encodeStereoWavBytes,
  renderMixChannels,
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
    { t: 0.7, rawMidi: 60.2, sungMidi: 60.2, targetMidi: 60, clarity: 0.9, rms: 0.2, hit: true, delta: 0.2 },
    { t: 0.72, rawMidi: 60.4, sungMidi: 60.4, targetMidi: 60, clarity: 0.9, rms: 0.2, hit: true, delta: 0.4 },
    { t: 0.74, rawMidi: 72.4, sungMidi: 72.4, targetMidi: 60, clarity: 0.7, rms: 0.2, hit: false, delta: 0.4 },
    { t: 0.76, rawMidi: 60.3, sungMidi: 60.3, targetMidi: 60, clarity: 0.9, rms: 0.2, hit: true, delta: 0.3 },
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

test("encodeStereoWav writes canonical 2-channel interleaved 16-bit RIFF/WAVE header and samples", () => {
  const sampleRate = 44_100;
  const left = new Float32Array([0.5, -0.25, 1.0]);
  const right = new Float32Array([-0.5, 0.75, -1.0]);
  const bytes = encodeStereoWavBytes(left, right, sampleRate);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  assert.equal(bytes.byteLength, 44 + 3 * 4);
  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), "RIFF");
  assert.equal(view.getUint32(4, true), 36 + 12);
  assert.equal(String.fromCharCode(...bytes.subarray(8, 12)), "WAVE");
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 2); // stereo
  assert.equal(view.getUint32(24, true), sampleRate);
  assert.equal(view.getUint32(28, true), sampleRate * 4);
  assert.equal(view.getUint16(32, true), 4);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 12);

  // Interleaved L0, R0, L1, R1, L2, R2
  assert.equal(view.getInt16(44, true), Math.round(0.5 * 0x7fff));
  assert.equal(view.getInt16(46, true), Math.round(-0.5 * 0x8000));
  assert.equal(view.getInt16(48, true), Math.round(-0.25 * 0x8000));
  assert.equal(view.getInt16(50, true), Math.round(0.75 * 0x7fff));
  assert.equal(view.getInt16(52, true), 0x7fff);
  assert.equal(view.getInt16(54, true), -0x8000);

  const blob = encodeStereoWav(left, right, sampleRate);
  assert.equal(blob.type, "audio/wav");
  assert.equal(blob.size, 44 + 12);
});

test("renderMixChannels aligns latency-compensated mic take with stereo stems across all 4 modes", () => {
  const stemSr = 48_000;
  const takeSr = 16_000;
  const durSec = 1.0;

  // Recorded take has a sharp vocal pulse at t = 0.62s (delayed +120 ms from target t = 0.50s).
  const take = new Float32Array(Math.round(durSec * takeSr));
  const takePulseIdx = Math.round(0.62 * takeSr);
  for (let i = takePulseIdx - 4; i <= takePulseIdx + 4; i += 1) {
    take[i] = 0.4;
  }

  // Stereo stems with distinct L/R signatures so stereo preservation is verified.
  const instLeft = new Float32Array(Math.round(durSec * stemSr)).fill(0.2);
  const instRight = new Float32Array(Math.round(durSec * stemSr)).fill(-0.2);
  const origLeft = new Float32Array(Math.round(durSec * stemSr)).fill(0.1);
  const origRight = new Float32Array(Math.round(durSec * stemSr)).fill(0.3);
  const stems = {
    instrumental: { left: instLeft, right: instRight, sampleRate: stemSr },
    vocals: { left: origLeft, right: origRight, sampleRate: stemSr },
  };

  // Mode: Du + Instrumental with +120 ms latency compensation -> mic pulse lands at t = 0.50s!
  const mixInst = renderMixChannels("mic_inst", take, takeSr, stems, {
    latencyOffsetMs: 120,
    vocalGain: 1.0,
    startSec: 0,
    endSec: durSec,
  });
  assert.equal(mixInst.sampleRate, stemSr);
  const atHalfSec = Math.round(0.5 * stemSr);
  // Left = 0.4 (mic) + 0.2 * 0.85 (inst L) = 0.57; Right = 0.4 + (-0.2 * 0.85) = 0.23.
  assert.ok(Math.abs(mixInst.left[atHalfSec] - 0.57) < 0.01, `Expected ~0.57, got ${mixInst.left[atHalfSec]}`);
  assert.ok(Math.abs(mixInst.right[atHalfSec] - 0.23) < 0.01, `Expected ~0.23, got ${mixInst.right[atHalfSec]}`);

  // Mode: Nur Original-Vocals -> excludes mic completely, preserves stereo vocals.
  const mixOrigOnly = renderMixChannels("orig_only", take, takeSr, stems, {
    latencyOffsetMs: 120,
    vocalGain: 1.5,
    startSec: 0,
    endSec: durSec,
  });
  assert.ok(Math.abs(mixOrigOnly.left[atHalfSec] - 0.1) < 1e-4);
  assert.ok(Math.abs(mixOrigOnly.right[atHalfSec] - 0.3) < 1e-4);

  // Mode: Du + Original-Vocals -> mic + 0.72 * orig vocals.
  const mixMicOrig = renderMixChannels("mic_orig", take, takeSr, stems, {
    latencyOffsetMs: 120,
    vocalGain: 0.5,
    startSec: 0,
    endSec: durSec,
  });
  assert.ok(Math.abs(mixMicOrig.left[atHalfSec] - (0.4 * 0.5 + 0.1 * 0.72)) < 0.01);
  assert.ok(Math.abs(mixMicOrig.right[atHalfSec] - (0.4 * 0.5 + 0.3 * 0.72)) < 0.01);

  // Mode: Nur dein Mikro -> mono take centered in stereo, zero stem bleed.
  const mixMicOnly = renderMixChannels("mic_only", take, takeSr, stems, {
    latencyOffsetMs: 120,
    vocalGain: 1.0,
    startSec: 0,
    endSec: durSec,
  });
  assert.ok(Math.abs(mixMicOnly.left[atHalfSec] - 0.4) < 0.01);
  assert.ok(Math.abs(mixMicOnly.right[atHalfSec] - 0.4) < 0.01);
  assert.equal(mixMicOnly.left[Math.round(0.1 * stemSr)], 0);
});

test("buildSessionDiagnosticsExport includes full offline-recalculation metadata and rawMidi telemetry", () => {
  const sampleRate = 48_000;
  const samples = new Float32Array(sampleRate * 2);
  const telemetry = [
    { t: 0.5, rawMidi: 72.1, sungMidi: 60.0, targetMidi: 60, clarity: 0.88, rms: 0.14, hit: true, delta: 0 },
    { t: 0.52, rawMidi: null, sungMidi: 60.0, targetMidi: 60, clarity: 0.12, rms: 0.01, hit: true, delta: 0 },
  ];
  const pitch = makePitchData([makeNote(0.4, 1.2, 60)]);
  const diagnostics = analyzeSessionRecording(samples, sampleRate, telemetry, pitch, 65);
  const scoreSnapshot = {
    score: 8420,
    accuracy: 0.84,
    combo: 5,
    multiplier: 2,
    maxCombo: 9,
    notesHit: 18,
    notesPassed: 20,
    totalNotes: 20,
    goldenHits: 2,
    totalGolden: 2,
    rapNotesHit: 8,
    rapNotesPassed: 10,
    totalRapNotes: 10,
    melodicNotesHit: 10,
    melodicNotesPassed: 10,
    totalMelodicNotes: 10,
    rapAccuracy: 0.82,
    melodicAccuracy: 0.86,
    rating: "A",
  };

  const exported = buildSessionDiagnosticsExport({
    trackId: "4323778432",
    title: "Cry Baby Cry",
    artist: "Provinz",
    recording: {
      samples,
      sampleRate,
      durationSec: 188,
      recordedSec: 2.0,
      firstRecordedSec: 0.2,
      lastRecordedSec: 2.2,
    },
    totalDurationSec: 188,
    headphoneMode: true,
    latencyOffsetMs: 65,
    octaveTolerant: true,
    scoreSnapshot,
    diagnostics,
    telemetry,
  });

  assert.equal(exported.track_id, "4323778432");
  assert.equal(exported.title, "Cry Baby Cry");
  assert.equal(exported.artist, "Provinz");
  assert.equal(exported.sample_rate, 48_000);
  assert.equal(exported.headphone_mode, true);
  assert.equal(exported.echo_cancellation, false);
  assert.equal(exported.latency_offset_ms, 65);
  assert.equal(exported.octave_tolerant, true);
  assert.equal(exported.score, 8420);
  assert.equal(exported.accuracy, 0.84);
  assert.equal(exported.telemetry_count, 2);
  assert.equal(exported.telemetry[0].rawMidi, 72.1);
  assert.equal(exported.telemetry[0].sungMidi, 60.0);
  assert.equal(exported.telemetry[1].rawMidi, null);
  assert.equal(exported.telemetry[1].sungMidi, 60.0);
  assert.equal(exported.gate_cliff_count, diagnostics.gateCliffCount);
  assert.deepEqual(exported.gate_cliff_timestamps_sec, diagnostics.gateCliffTimestampsSec);
});

test("detectAudioGateCliffs catches abrupt AEC/Voice-Isolation cutouts while ignoring natural pauses and digital zeros", () => {
  const sampleRate = 16_000;
  const durSec = 10;
  const len = sampleRate * durSec;

  // 1. Synthetic AEC take: active voice (-22 dBFS) with 5 sudden drops into -73 dBFS comfort noise
  //    followed by voice recovery -> must detect all 5 cliffs with warning=true.
  const aec = new Float32Array(len);
  const comfort = deterministicNoise(len, 0.00038, 909); // ~ -73 dBFS RMS
  for (let i = 0; i < len; i += 1) {
    aec[i] = 0.11 * Math.sin((2 * Math.PI * 220 * i) / sampleRate) + comfort[i];
  }
  const cliffStartsSec = [1.0, 2.5, 4.0, 5.5, 7.0];
  for (const t0 of cliffStartsSec) {
    const s0 = Math.round(t0 * sampleRate);
    const s1 = Math.round((t0 + 0.35) * sampleRate);
    for (let i = s0; i < s1; i += 1) {
      aec[i] = comfort[i];
    }
  }
  const aecRes = detectAudioGateCliffs(aec, sampleRate);
  assert.equal(aecRes.cliffCount, 5, `Expected 5 AEC cliffs, got ${aecRes.cliffCount}`);
  assert.equal(aecRes.warning, true);
  assert.equal(aecRes.cliffTimestampsSec.length, 5);

  // 2. Clean singing with exact digital 0.0 pause gap (2s) + smooth natural 140 ms fade-out + trailing stop -> 0 cliffs!
  const clean = new Float32Array(len);
  const room = deterministicNoise(len, 0.0006, 808); // ~ -69 dBFS
  for (let i = 0; i < len; i += 1) {
    const t = i / sampleRate;
    if (t >= 2.0 && t < 4.0) {
      clean[i] = 0; // Exact digital zero pause/seek gap (must be ignored via ZERO_GUARD_DB)
      continue;
    }
    let env = 0;
    if (t < 1.5) env = 1;
    else if (t < 1.66) env = Math.pow(10, (-2.5 * (t - 1.5)) / 0.16); // smooth natural exponential decay
    else if (t >= 4.5 && t < 6.0) env = 1;
    // Trailing silence 6.0..10.0s (no recovery -> end-of-take stop, must be ignored)
    clean[i] = env * 0.11 * Math.sin((2 * Math.PI * 220 * i) / sampleRate) + room[i];
  }
  const cleanRes = detectAudioGateCliffs(clean, sampleRate);
  assert.equal(cleanRes.cliffCount, 0, `Expected 0 false cliffs on clean take, got ${cleanRes.cliffCount}`);
  assert.equal(cleanRes.warning, false);
});
