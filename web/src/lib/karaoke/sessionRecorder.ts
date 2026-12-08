/**
 * Pure, unit-testable client-side Karaoke session recorder, WAV encoder, and
 * acoustic/pitch/latency diagnostics engine.
 *
 * Captures bright raw mono microphone PCM chunks onto a song-aligned Float32
 * timeline (phase-locked across continuous playback and cleanly re-anchored on
 * pauses/seeks), plus compact per-frame pitch telemetry.
 */

import type { KaraokePitchData } from "@/types";
import type { KaraokeScoreSnapshot } from "./scoring";

export interface SessionTelemetryFrame {
  t: number;
  /** Pre-smoother raw MPM MIDI reading for offline analysis/recalculation. */
  rawMidi: number | null;
  sungMidi: number | null;
  targetMidi: number | null;
  clarity: number;
  rms: number;
  hit: boolean;
  delta: number | null;
}

export type ReviewMixMode = "mic_only" | "mic_inst" | "mic_orig" | "orig_only";

export interface StemChannelData {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

export interface RenderMixOptions {
  latencyOffsetMs: number;
  vocalGain: number;
  startSec?: number;
  endSec?: number;
}

export interface StereoMixBuffer {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

export interface SessionDiagnosticsExportInput {
  trackId: string;
  title: string;
  artist: string;
  recording: SessionAudioRecording;
  totalDurationSec: number;
  headphoneMode: boolean;
  latencyOffsetMs: number;
  octaveTolerant: boolean;
  scoreSnapshot: KaraokeScoreSnapshot;
  diagnostics: SessionDiagnostics;
  telemetry: readonly SessionTelemetryFrame[];
}

export interface SessionDiagnosticsExport {
  exported_at: string;
  track_id: string;
  title: string;
  artist: string;
  sample_rate: number;
  headphone_mode: boolean;
  echo_cancellation: boolean;
  latency_offset_ms: number;
  octave_tolerant: boolean;
  score: number;
  accuracy: number;
  score_snapshot: KaraokeScoreSnapshot;
  recording: {
    recorded_sec: number;
    first_recorded_sec: number;
    last_recorded_sec: number;
    duration_sec: number;
  };
  diagnostics: SessionDiagnostics;
  gate_cliff_count: number;
  gate_cliff_timestamps_sec: number[];
  telemetry_count: number;
  telemetry: readonly SessionTelemetryFrame[];
}

export interface SessionAudioRecording {
  samples: Float32Array;
  sampleRate: number;
  durationSec: number;
  recordedSec: number;
  firstRecordedSec: number;
  lastRecordedSec: number;
}

export type MicHealthStatus = "gut" | "leise" | "verrauscht" | "uebersteuert";

export interface AudioGateCliffResult {
  cliffCount: number;
  cliffsPerMinute: number;
  activeDurationSec: number;
  cliffTimestampsSec: number[];
  warning: boolean;
}

export interface SessionDiagnostics {
  peakDbfs: number;
  rmsDbfs: number;
  noiseFloorDbfs: number;
  snrDb: number;
  clippingPercent: number;
  micHealth: MicHealthStatus;
  micSummary: string;
  voicedFrames: number;
  medianJumpSt: number;
  largeJumpCount: number;
  meanSignedErrorSt: number;
  octaveSpread: number;
  estimatedOffsetMs: number;
  offsetConfidence: number;
  currentLatencyMs: number;
  gateCliffCount: number;
  gateCliffsPerMinute: number;
  gateCliffWarning: boolean;
  gateCliffTimestampsSec: number[];
  recommendations: string[];
}

const MAX_TIMELINE_SEC = 900; // 15 min hard cap
const MAX_TELEMETRY_FRAMES = 45_000; // ~12.5 min at 60fps
const BUCKET_SEC = 0.1; // 100 ms buckets for unique recorded-duration tracking
const CONTINUOUS_DRIFT_TOLERANCE_SEC = 0.08;
const ANALYSIS_BIN_SEC = 0.02; // 20 ms envelope bins
const MAX_LAG_MS = 300;
const MAX_LAG_BINS = Math.round(MAX_LAG_MS / (ANALYSIS_BIN_SEC * 1000)); // 15 bins

// Exact verified WebRTC AEC / OS Voice Isolation cliff detector constants (#140).
const GATE_CLIFF_HOP_SEC = 0.02;
const GATE_CLIFF_LOOKBACK_FRAMES = 4; // 80 ms
const GATE_CLIFF_HOLD_FRAMES = 2; // 40 ms consecutive floor
const GATE_CLIFF_MIN_ACTIVE_DB = -38.0;
const GATE_CLIFF_FLOOR_DB = -64.0;
const GATE_CLIFF_ZERO_GUARD_DB = -110.0;
const GATE_CLIFF_MIN_DROP_DB = 30.0;
const GATE_CLIFF_MIN_STEP_DROP_DB = 18.0;
const GATE_CLIFF_COOLDOWN_FRAMES = 10; // 200 ms
const GATE_CLIFF_RECOVERY_WINDOW_FRAMES = 150; // 3.0 s
const GATE_CLIFF_RECOVERY_MIN_DB = -42.0;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function toDbfs(amplitude: number): number {
  if (!Number.isFinite(amplitude) || amplitude <= 1e-5) return -100;
  return 20 * Math.log10(amplitude);
}

function percentileSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = clamp(p, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function linearResample(
  input: Float32Array,
  fromRate: number,
  toRate: number,
  targetLength: number,
): Float32Array {
  const out = new Float32Array(targetLength);
  const ratio = fromRate / toRate;
  const maxSrc = input.length - 1;
  if (maxSrc <= 0) return out;
  for (let i = 0; i < targetLength; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    if (idx0 >= maxSrc) break;
    const frac = srcPos - idx0;
    out[i] = input[idx0] * (1 - frac) + input[idx0 + 1] * frac;
  }
  return out;
}

export class KaraokeSessionRecorder {
  private readonly durationSec: number;
  private sampleRate = 0;
  private timeline: Float32Array | null = null;
  private recordedBuckets: Uint8Array;
  private recordedBucketCount = 0;
  private firstBucket = -1;
  private lastBucket = -1;
  private cursorSample: number | null = null;
  private telemetry: SessionTelemetryFrame[] = [];

  constructor(durationSec: number) {
    const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 60;
    this.durationSec = clamp(Math.ceil(safeDur + 2), 10, MAX_TIMELINE_SEC);
    this.recordedBuckets = new Uint8Array(Math.ceil(this.durationSec / BUCKET_SEC) + 1);
  }

  private ensureTimeline(sampleRate: number): Float32Array {
    const targetLen = Math.max(1, Math.round(this.durationSec * sampleRate));
    if (!this.timeline) {
      this.sampleRate = sampleRate;
      this.timeline = new Float32Array(targetLen);
      return this.timeline;
    }
    if (this.sampleRate !== sampleRate) {
      const oldRate = this.sampleRate;
      this.timeline = linearResample(this.timeline, oldRate, sampleRate, targetLen);
      this.sampleRate = sampleRate;
      this.cursorSample = null;
    }
    return this.timeline;
  }

  /**
   * Append a raw mono PCM chunk ending at `songTimeSec` on the song timeline.
   * Continuous uninterrupted playback stays phase-locked sample-for-sample
   * (zero clicks); pauses or seeks > 80 ms re-anchor cleanly.
   */
  appendAudioChunk(samples: Float32Array, sampleRate: number, songTimeSec: number): void {
    if (
      samples.length === 0 ||
      !Number.isFinite(sampleRate) ||
      sampleRate <= 0 ||
      !Number.isFinite(songTimeSec)
    ) {
      return;
    }

    const timeline = this.ensureTimeline(sampleRate);
    const chunkDurSec = samples.length / sampleRate;
    const nominalStartSample = Math.round((songTimeSec - chunkDurSec) * sampleRate);
    const driftSamples = Math.round(CONTINUOUS_DRIFT_TOLERANCE_SEC * sampleRate);

    let startIdx: number;
    if (
      this.cursorSample !== null &&
      Math.abs(nominalStartSample - this.cursorSample) <= driftSamples
    ) {
      startIdx = this.cursorSample;
    } else {
      startIdx = nominalStartSample;
    }

    const writeStart = Math.max(0, startIdx);
    const writeEnd = Math.min(timeline.length, startIdx + samples.length);
    if (writeEnd > writeStart) {
      const srcOffset = writeStart - startIdx;
      const copyLen = writeEnd - writeStart;
      timeline.set(samples.subarray(srcOffset, srcOffset + copyLen), writeStart);

      const bStart = clamp(
        Math.floor(writeStart / sampleRate / BUCKET_SEC),
        0,
        this.recordedBuckets.length - 1,
      );
      const bEnd = clamp(
        Math.floor((writeEnd - 1) / sampleRate / BUCKET_SEC),
        0,
        this.recordedBuckets.length - 1,
      );
      for (let b = bStart; b <= bEnd; b += 1) {
        if (this.recordedBuckets[b] === 0) {
          this.recordedBuckets[b] = 1;
          this.recordedBucketCount += 1;
        }
      }
      if (this.firstBucket < 0 || bStart < this.firstBucket) this.firstBucket = bStart;
      if (bEnd > this.lastBucket) this.lastBucket = bEnd;
    }

    this.cursorSample = startIdx + samples.length;
  }

  /** Call on playback pause or seek so the next chunk re-anchors cleanly. */
  notifyPauseOrSeek(): void {
    this.cursorSample = null;
  }

  recordTelemetryFrame(frame: SessionTelemetryFrame): void {
    if (this.telemetry.length >= MAX_TELEMETRY_FRAMES) return;
    this.telemetry.push(frame);
  }

  getRecordedDurationSec(): number {
    return this.recordedBucketCount * BUCKET_SEC;
  }

  getTelemetry(): readonly SessionTelemetryFrame[] {
    return this.telemetry;
  }

  getAudioData(): SessionAudioRecording | null {
    if (!this.timeline || this.sampleRate <= 0 || this.recordedBucketCount === 0) {
      return null;
    }
    const firstRecordedSec = Math.max(0, this.firstBucket * BUCKET_SEC);
    const lastRecordedSec = Math.min(this.durationSec, (this.lastBucket + 1) * BUCKET_SEC);
    return {
      samples: this.timeline,
      sampleRate: this.sampleRate,
      durationSec: this.durationSec,
      recordedSec: this.getRecordedDurationSec(),
      firstRecordedSec,
      lastRecordedSec,
    };
  }

  /** Return a slice from t=0 through `lastRecordedSec + 0.5s` for compact aligned WAV exports. */
  getExportSamples(): { samples: Float32Array; sampleRate: number } | null {
    const audio = this.getAudioData();
    if (!audio) return null;
    const endSample = Math.min(
      audio.samples.length,
      Math.max(1, Math.ceil((audio.lastRecordedSec + 0.5) * audio.sampleRate)),
    );
    return {
      samples: audio.samples.subarray(0, endSample),
      sampleRate: audio.sampleRate,
    };
  }

  clear(): void {
    this.timeline = null;
    this.sampleRate = 0;
    this.recordedBuckets.fill(0);
    this.recordedBucketCount = 0;
    this.firstBucket = -1;
    this.lastBucket = -1;
    this.cursorSample = null;
    this.telemetry = [];
  }
}

/**
 * Encode mono Float32 PCM samples into canonical 16-bit PCM RIFF/WAVE bytes.
 */
export function encodeMonoWavBytes(
  samples: Float32Array,
  sampleRate: number,
): Uint8Array<ArrayBuffer> {
  const safeRate = Math.max(8000, Math.round(Number.isFinite(sampleRate) ? sampleRate : 48_000));
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true); // NumChannels = 1 (mono)
  view.setUint32(24, safeRate, true); // SampleRate
  view.setUint32(28, safeRate * 2, true); // ByteRate = SampleRate * NumChannels * Bits/8
  view.setUint16(32, 2, true); // BlockAlign = NumChannels * Bits/8
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const raw = samples[i];
    const s = Number.isFinite(raw) ? clamp(raw, -1, 1) : 0;
    const pcm = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    view.setInt16(offset, pcm, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Encode mono Float32 PCM samples into a downloadable 16-bit PCM WAV Blob.
 */
export function encodeMonoWav(samples: Float32Array, sampleRate: number): Blob {
  const bytes = encodeMonoWavBytes(samples, sampleRate);
  return new Blob([bytes], { type: "audio/wav" });
}

/**
 * Encode stereo Float32 PCM channels into canonical 16-bit PCM interleaved RIFF/WAVE bytes.
 */
export function encodeStereoWavBytes(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): Uint8Array<ArrayBuffer> {
  const safeRate = Math.max(8000, Math.round(Number.isFinite(sampleRate) ? sampleRate : 48_000));
  const frameCount = Math.min(left.length, right.length);
  const dataBytes = frameCount * 4; // 2 channels * 2 bytes/sample
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, 2, true); // NumChannels = 2 (stereo)
  view.setUint32(24, safeRate, true); // SampleRate
  view.setUint32(28, safeRate * 4, true); // ByteRate = SampleRate * 2 * 2
  view.setUint16(32, 4, true); // BlockAlign = 2 * 2
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < frameCount; i += 1) {
    const lRaw = left[i];
    const rRaw = right[i];
    const l = Number.isFinite(lRaw) ? clamp(lRaw, -1, 1) : 0;
    const r = Number.isFinite(rRaw) ? clamp(rRaw, -1, 1) : 0;
    view.setInt16(offset, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
    view.setInt16(offset + 2, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
    offset += 4;
  }

  return new Uint8Array(buffer);
}

/**
 * Encode stereo Float32 PCM channels into a downloadable 16-bit PCM WAV Blob.
 */
export function encodeStereoWav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): Blob {
  const bytes = encodeStereoWavBytes(left, right, sampleRate);
  return new Blob([bytes], { type: "audio/wav" });
}

export function reviewMixGains(
  mode: ReviewMixMode,
  vocalGain: number,
): { mic: number; inst: number; orig: number } {
  const safeVocal = Number.isFinite(vocalGain) ? clamp(vocalGain, 0, 2) : 1;
  switch (mode) {
    case "mic_only":
      return { mic: safeVocal, inst: 0, orig: 0 };
    case "mic_inst":
      return { mic: safeVocal, inst: 0.85, orig: 0 };
    case "mic_orig":
      return { mic: safeVocal, inst: 0, orig: 0.72 };
    case "orig_only":
      return { mic: 0, inst: 0, orig: 1 };
  }
}

function sampleLinear(buf: Float32Array, pos: number): number {
  if (pos < 0 || pos >= buf.length) return 0;
  const i0 = Math.floor(pos);
  const i1 = i0 + 1;
  if (i1 >= buf.length) return buf[i0];
  const frac = pos - i0;
  return buf[i0] * (1 - frac) + buf[i1] * frac;
}

/**
 * Pure Float32 stereo mixer matching SessionReviewModal's exact 4-mode playback
 * gains and latency compensation. Supports arbitrary sample-rate differences
 * between the recorded microphone buffer and decoded stereo stem buffers.
 */
export function renderMixChannels(
  mode: ReviewMixMode,
  takeSamples: Float32Array,
  takeSampleRate: number,
  stems: { instrumental: StemChannelData; vocals: StemChannelData } | null,
  options: RenderMixOptions,
): StereoMixBuffer {
  const safeTakeSr = Number.isFinite(takeSampleRate) && takeSampleRate > 0 ? takeSampleRate : 48_000;
  const outSr = stems?.instrumental.sampleRate ?? safeTakeSr;
  const gains = reviewMixGains(mode, options.vocalGain);

  const takeDur = takeSamples.length / safeTakeSr;
  const stemDur = stems
    ? Math.min(
        stems.instrumental.left.length / stems.instrumental.sampleRate,
        stems.vocals.left.length / stems.vocals.sampleRate,
      )
    : takeDur;
  const maxDur = Math.max(takeDur, stemDur, 0.1);

  const startSec = clamp(options.startSec ?? 0, 0, maxDur);
  const endSec = clamp(options.endSec ?? maxDur, startSec + 0.02, maxDur);
  const frameCount = Math.max(1, Math.round((endSec - startSec) * outSr));

  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);

  const offsetSec = (Number.isFinite(options.latencyOffsetMs) ? options.latencyOffsetMs : 0) / 1000;
  const inst = gains.inst > 0 && stems ? stems.instrumental : null;
  const orig = gains.orig > 0 && stems ? stems.vocals : null;
  const useMic = gains.mic > 0 && takeSamples.length > 0;

  let peak = 0;
  for (let i = 0; i < frameCount; i += 1) {
    const t = startSec + i / outSr;
    let l = 0;
    let r = 0;

    if (useMic) {
      const micPos = (t + offsetSec) * safeTakeSr;
      if (micPos >= 0 && micPos < takeSamples.length) {
        const m = sampleLinear(takeSamples, micPos) * gains.mic;
        l += m;
        r += m;
      }
    }

    if (inst) {
      const instPos = t * inst.sampleRate;
      if (instPos >= 0 && instPos < inst.left.length) {
        l += sampleLinear(inst.left, instPos) * gains.inst;
        r += sampleLinear(inst.right, instPos) * gains.inst;
      }
    }

    if (orig) {
      const origPos = t * orig.sampleRate;
      if (origPos >= 0 && origPos < orig.left.length) {
        l += sampleLinear(orig.left, origPos) * gains.orig;
        r += sampleLinear(orig.right, origPos) * gains.orig;
      }
    }

    left[i] = l;
    right[i] = r;
    const absMax = Math.max(Math.abs(l), Math.abs(r));
    if (absMax > peak) peak = absMax;
  }

  // Prevent digital clipping if mixed sum exceeds full scale.
  if (peak > 0.99) {
    const scale = 0.99 / peak;
    for (let i = 0; i < frameCount; i += 1) {
      left[i] *= scale;
      right[i] *= scale;
    }
  }

  return { left, right, sampleRate: outSr };
}

function extractAudioBufferChannels(buffer: AudioBuffer): StemChannelData {
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  return { left, right, sampleRate: buffer.sampleRate };
}

/**
 * Render the exact synchronized 4-mode Karaoke A/B review mix as a downloadable
 * stereo 16-bit PCM WAV Blob.
 */
export function renderMixWav(
  mode: ReviewMixMode,
  takeSamples: Float32Array,
  takeSampleRate: number,
  buffers: { instrumental: AudioBuffer; vocals: AudioBuffer } | null,
  options: RenderMixOptions,
): Blob {
  const stems = buffers
    ? {
        instrumental: extractAudioBufferChannels(buffers.instrumental),
        vocals: extractAudioBufferChannels(buffers.vocals),
      }
    : null;
  const mixed = renderMixChannels(mode, takeSamples, takeSampleRate, stems, options);
  return encodeStereoWav(mixed.left, mixed.right, mixed.sampleRate);
}

/**
 * Build the structured JSON diagnostics payload with full session metadata and
 * per-frame `rawMidi` + smoothed `sungMidi` telemetry for offline recalculation.
 */
export function buildSessionDiagnosticsExport(
  input: SessionDiagnosticsExportInput,
): SessionDiagnosticsExport {
  return {
    exported_at: new Date().toISOString(),
    track_id: input.trackId,
    title: input.title,
    artist: input.artist,
    sample_rate: input.recording.sampleRate,
    headphone_mode: input.headphoneMode,
    echo_cancellation: !input.headphoneMode,
    latency_offset_ms: input.latencyOffsetMs,
    octave_tolerant: input.octaveTolerant,
    score: input.scoreSnapshot.score,
    accuracy: input.scoreSnapshot.accuracy,
    score_snapshot: input.scoreSnapshot,
    recording: {
      recorded_sec: Math.round(input.recording.recordedSec * 10) / 10,
      first_recorded_sec: Math.round(input.recording.firstRecordedSec * 10) / 10,
      last_recorded_sec: Math.round(input.recording.lastRecordedSec * 10) / 10,
      duration_sec: Math.round(input.totalDurationSec * 10) / 10,
    },
    diagnostics: input.diagnostics,
    gate_cliff_count: input.diagnostics.gateCliffCount,
    gate_cliff_timestamps_sec: input.diagnostics.gateCliffTimestampsSec,
    telemetry_count: input.telemetry.length,
    telemetry: input.telemetry,
  };
}

/**
 * Detect abrupt WebRTC AEC / macOS Voice Isolation / headset AI noise-gate
 * mute cliffs (`>= 30 dB` collapse into `<= -64 dBFS` within 80 ms with a
 * single-step drop `>= 18 dB` and subsequent vocal recovery within 3 s).
 *
 * Skips exact digital `0.0` pause/seek gaps (`<= -110 dBFS`) and end-of-take
 * stops so natural singing pauses never trigger false positives.
 */
export function detectAudioGateCliffs(
  samples: Float32Array,
  sampleRate: number,
): AudioGateCliffResult {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48_000;
  const hop = Math.max(1, Math.round(safeRate * GATE_CLIFF_HOP_SEC));
  const nf = Math.floor(samples.length / hop);
  if (nf < GATE_CLIFF_LOOKBACK_FRAMES + GATE_CLIFF_HOLD_FRAMES + 1) {
    return {
      cliffCount: 0,
      cliffsPerMinute: 0,
      activeDurationSec: 0,
      cliffTimestampsSec: [],
      warning: false,
    };
  }

  const db = new Float32Array(nf);
  let activeFrames = 0;
  for (let f = 0; f < nf; f += 1) {
    const start = f * hop;
    const end = start + hop;
    let sumSq = 0;
    for (let i = start; i < end; i += 1) {
      const s = samples[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / hop);
    const frameDb = rms > 1e-6 ? 20 * Math.log10(rms) : -120.0;
    db[f] = frameDb;
    if (frameDb > GATE_CLIFF_ZERO_GUARD_DB) {
      activeFrames += 1;
    }
  }

  const activeDurationSec = activeFrames * GATE_CLIFF_HOP_SEC;
  const cliffTimestampsSec: number[] = [];

  let i = GATE_CLIFF_LOOKBACK_FRAMES;
  const maxStart = nf - GATE_CLIFF_HOLD_FRAMES;
  while (i <= maxStart) {
    // 1. Both hold frames must sit in the digital comfort-noise floor (<= -64 dBFS)
    //    while staying strictly above exact-zero pause/seek gaps (> -110 dBFS).
    let curMin = Infinity;
    let validFloor = true;
    for (let h = 0; h < GATE_CLIFF_HOLD_FRAMES; h += 1) {
      const v = db[i + h];
      if (v > GATE_CLIFF_FLOOR_DB || v <= GATE_CLIFF_ZERO_GUARD_DB) {
        validFloor = false;
        break;
      }
      if (v < curMin) curMin = v;
    }
    if (!validFloor) {
      i += 1;
      continue;
    }

    // 2. Lookback 80 ms must contain active singing (>= -38 dBFS), total drop >= 30 dB,
    //    and a sharp single 20 ms step drop >= 18 dB (rules out natural decay).
    let prevMax = -Infinity;
    let maxStepDrop = -Infinity;
    for (let k = i - GATE_CLIFF_LOOKBACK_FRAMES; k < i; k += 1) {
      const cur = db[k];
      const next = db[k + 1];
      if (cur > prevMax) prevMax = cur;
      if (cur > GATE_CLIFF_ZERO_GUARD_DB && next > GATE_CLIFF_ZERO_GUARD_DB) {
        const drop = cur - next;
        if (drop > maxStepDrop) maxStepDrop = drop;
      }
    }

    if (
      prevMax < GATE_CLIFF_MIN_ACTIVE_DB ||
      prevMax - curMin < GATE_CLIFF_MIN_DROP_DB ||
      maxStepDrop < GATE_CLIFF_MIN_STEP_DROP_DB
    ) {
      i += 1;
      continue;
    }

    // 3. Require recovery >= -42 dBFS within 3.0 s to rule out end-of-take stops.
    const recStart = i + GATE_CLIFF_HOLD_FRAMES;
    const recEnd = Math.min(nf, recStart + GATE_CLIFF_RECOVERY_WINDOW_FRAMES);
    let recovered = false;
    for (let r = recStart; r < recEnd; r += 1) {
      if (db[r] >= GATE_CLIFF_RECOVERY_MIN_DB) {
        recovered = true;
        break;
      }
    }
    if (!recovered) {
      i += 1;
      continue;
    }

    cliffTimestampsSec.push(Math.round(i * GATE_CLIFF_HOP_SEC * 100) / 100);
    i += GATE_CLIFF_COOLDOWN_FRAMES;
  }

  const cliffCount = cliffTimestampsSec.length;
  const cliffsPerMinute =
    activeDurationSec >= 5 ? (cliffCount / activeDurationSec) * 60 : 0;
  const warning = cliffCount >= 4 || (cliffCount >= 3 && cliffsPerMinute >= 8);

  return {
    cliffCount,
    cliffsPerMinute: Math.round(cliffsPerMinute * 10) / 10,
    activeDurationSec: Math.round(activeDurationSec * 10) / 10,
    cliffTimestampsSec,
    warning,
  };
}

/**
 * Analyze a recorded Karaoke session for microphone acoustic health (peak, RMS,
 * noise floor, SNR, clipping), pitch stability (median jump, large jumps, signed
 * pitch bias, octave spread), and estimated round-trip timing/latency offset via
 * 20 ms envelope cross-correlation against `pitchData.notes` over `[-300, +300] ms`.
 */
export function analyzeSessionRecording(
  samples: Float32Array,
  sampleRate: number,
  telemetry: readonly SessionTelemetryFrame[],
  pitchData: KaraokePitchData,
  currentLatencyMs: number,
): SessionDiagnostics {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48_000;
  const binSamples = Math.max(1, Math.round(safeRate * ANALYSIS_BIN_SEC));
  const numBins = Math.floor(samples.length / binSamples);

  const binRms = new Float32Array(numBins);
  const activeBinRms: number[] = [];
  let firstActiveBin = -1;
  let lastActiveBin = -1;
  let peakAbs = 0;
  let clippedSamples = 0;
  let activeSampleCount = 0;

  for (let b = 0; b < numBins; b += 1) {
    const start = b * binSamples;
    const end = start + binSamples;
    let sumSq = 0;
    let binMax = 0;
    let binClip = 0;
    for (let i = start; i < end; i += 1) {
      const s = samples[i];
      const abs = Math.abs(s);
      if (abs > binMax) binMax = abs;
      if (abs >= 0.99) binClip += 1;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / binSamples);
    binRms[b] = rms;
    if (binMax > 0) {
      if (firstActiveBin < 0) firstActiveBin = b;
      lastActiveBin = b;
      activeBinRms.push(rms);
      if (binMax > peakAbs) peakAbs = binMax;
      clippedSamples += binClip;
      activeSampleCount += binSamples;
    }
  }

  // ---- Pitch stability telemetry -----------------------------------------
  let voicedFrames = 0;
  const voicedMidis: number[] = [];
  const jumps: number[] = [];
  const signedDeltas: number[] = [];
  const unvoicedTelemetryRms: number[] = [];

  for (let i = 0; i < telemetry.length; i += 1) {
    const cur = telemetry[i];
    if (cur.sungMidi !== null && Number.isFinite(cur.sungMidi)) {
      voicedFrames += 1;
      voicedMidis.push(cur.sungMidi);
      if (cur.targetMidi !== null && cur.delta !== null && Number.isFinite(cur.delta)) {
        signedDeltas.push(cur.delta);
      }
      if (i > 0) {
        const prev = telemetry[i - 1];
        if (
          prev.sungMidi !== null &&
          Number.isFinite(prev.sungMidi) &&
          cur.t >= prev.t &&
          cur.t - prev.t <= 0.15
        ) {
          jumps.push(Math.abs(cur.sungMidi - prev.sungMidi));
        }
      }
    } else if (cur.rms > 0 && Number.isFinite(cur.rms)) {
      unvoicedTelemetryRms.push(cur.rms);
    }
  }

  const sortedJumps = jumps.slice().sort((a, b) => a - b);
  const medianJumpSt = percentileSorted(sortedJumps, 0.5);
  let largeJumpCount = 0;
  for (let i = 0; i < jumps.length; i += 1) {
    if (jumps[i] > 7) largeJumpCount += 1;
  }

  let meanSignedErrorSt = 0;
  if (signedDeltas.length > 0) {
    let sum = 0;
    for (let i = 0; i < signedDeltas.length; i += 1) sum += signedDeltas[i];
    meanSignedErrorSt = sum / signedDeltas.length;
  }

  const sortedMidis = voicedMidis.slice().sort((a, b) => a - b);
  const octaveSpread =
    sortedMidis.length >= 2
      ? (percentileSorted(sortedMidis, 0.95) - percentileSorted(sortedMidis, 0.05)) / 12
      : 0;

  // ---- Microphone acoustic health ----------------------------------------
  let peakDbfs = -100;
  let rmsDbfs = -100;
  let noiseFloorDbfs = -100;
  let snrDb = 0;
  let clippingPercent = 0;
  let micHealth: MicHealthStatus = "leise";
  let p15Rms = 0;
  let p85Rms = 0;

  if (activeBinRms.length > 0 && activeSampleCount > 0) {
    const sortedRms = activeBinRms.slice().sort((a, b) => a - b);
    p15Rms = percentileSorted(sortedRms, 0.15);
    p85Rms = percentileSorted(sortedRms, 0.85);

    // Top 30% loudest frames represent active vocal signal energy.
    const topStart = Math.floor(sortedRms.length * 0.7);
    let topSqSum = 0;
    const topCount = Math.max(1, sortedRms.length - topStart);
    for (let i = topStart; i < sortedRms.length; i += 1) {
      topSqSum += sortedRms[i] * sortedRms[i];
    }
    const signalRms = Math.sqrt(topSqSum / topCount);

    let noiseRms = p15Rms;
    const continuousWithoutPauses =
      voicedFrames > 0 && p85Rms > 0 && p15Rms / p85Rms > 0.82 && unvoicedTelemetryRms.length === 0;
    if (p85Rms > 0 && p15Rms / p85Rms > 0.72 && unvoicedTelemetryRms.length >= 5) {
      const sortedUnvoiced = unvoicedTelemetryRms.slice().sort((a, b) => a - b);
      noiseRms = Math.min(noiseRms, percentileSorted(sortedUnvoiced, 0.5));
    }

    peakDbfs = toDbfs(peakAbs);
    rmsDbfs = toDbfs(signalRms);
    noiseFloorDbfs = continuousWithoutPauses ? Math.min(-48, rmsDbfs - 24) : toDbfs(noiseRms);
    snrDb = Math.max(0, rmsDbfs - noiseFloorDbfs);
    clippingPercent = (clippedSamples / activeSampleCount) * 100;

    if (clippingPercent >= 0.25 || (peakDbfs >= -0.15 && clippingPercent >= 0.05)) {
      micHealth = "uebersteuert";
    } else if (peakDbfs < -26 || rmsDbfs < -36) {
      micHealth = "leise";
    } else if (
      !continuousWithoutPauses &&
      ((snrDb < 11 && noiseFloorDbfs > -42) || noiseFloorDbfs > -26)
    ) {
      micHealth = "verrauscht";
    } else {
      micHealth = "gut";
    }
  }

  // ---- Latency / Timing Cross-Correlation over [-300 ms, +300 ms] --------
  let estimatedOffsetMs = 0;
  let offsetConfidence = 0;

  if (firstActiveBin >= 0 && lastActiveBin > firstActiveBin + 10 && pitchData.notes.length > 0) {
    const evalStart = Math.max(0, firstActiveBin - MAX_LAG_BINS);
    const evalEnd = Math.min(numBins - 1, lastActiveBin + MAX_LAG_BINS);
    const evalLen = evalEnd - evalStart + 1;

    if (evalLen > MAX_LAG_BINS * 2) {
      // Build 20 ms binary reference voiced mask from pitchData.notes.
      const refMask = new Float32Array(numBins);
      for (let n = 0; n < pitchData.notes.length; n += 1) {
        const note = pitchData.notes[n];
        const b0 = clamp(Math.floor(note.start / ANALYSIS_BIN_SEC), 0, numBins - 1);
        const b1 = clamp(Math.ceil(note.end / ANALYSIS_BIN_SEC) - 1, 0, numBins - 1);
        for (let b = b0; b <= b1; b += 1) {
          refMask[b] = 1;
        }
      }

      // Soft-threshold recorded RMS envelope into [0, 1] voice activity.
      const envNorm = new Float32Array(numBins);
      const floor = Math.max(0.004, p15Rms * 1.35);
      const span = Math.max(0.01, p85Rms - floor);
      for (let b = 0; b < numBins; b += 1) {
        envNorm[b] = clamp((binRms[b] - floor) / span, 0, 1);
      }

      let refSum = 0;
      let refActiveBins = 0;
      for (let b = evalStart; b <= evalEnd; b += 1) {
        refSum += refMask[b];
        if (refMask[b] > 0.5) refActiveBins += 1;
      }
      const refMean = refSum / evalLen;
      let refVar = 0;
      for (let b = evalStart; b <= evalEnd; b += 1) {
        const d = refMask[b] - refMean;
        refVar += d * d;
      }

      if (refActiveBins >= 15 && refVar > 1e-6) {
        const lagCount = MAX_LAG_BINS * 2 + 1;
        const corrs = new Float64Array(lagCount);
        let bestIdx = MAX_LAG_BINS;
        let bestR = -Infinity;

        for (let lagIdx = 0; lagIdx < lagCount; lagIdx += 1) {
          const lag = lagIdx - MAX_LAG_BINS;
          let envSum = 0;
          for (let b = evalStart; b <= evalEnd; b += 1) {
            const j = b + lag;
            envSum += j >= 0 && j < numBins ? envNorm[j] : 0;
          }
          const envMean = envSum / evalLen;

          let cov = 0;
          let envVar = 0;
          for (let b = evalStart; b <= evalEnd; b += 1) {
            const j = b + lag;
            const e = (j >= 0 && j < numBins ? envNorm[j] : 0) - envMean;
            const r = refMask[b] - refMean;
            cov += r * e;
            envVar += e * e;
          }
          const denom = Math.sqrt(refVar * envVar);
          const corr = denom > 1e-9 ? cov / denom : 0;
          corrs[lagIdx] = corr;
          if (corr > bestR) {
            bestR = corr;
            bestIdx = lagIdx;
          }
        }

        const sortedCorrs = Array.from(corrs).sort((a, b) => a - b);
        const medianR = percentileSorted(sortedCorrs, 0.5);

        if (bestR > 0.18) {
          let subShift = 0;
          if (bestIdx > 0 && bestIdx < lagCount - 1) {
            const y0 = corrs[bestIdx - 1];
            const y1 = corrs[bestIdx];
            const y2 = corrs[bestIdx + 1];
            const denom = y0 - 2 * y1 + y2;
            if (denom < -1e-9) {
              subShift = clamp((0.5 * (y0 - y2)) / denom, -0.5, 0.5);
            }
          }
          const refinedLagBins = bestIdx - MAX_LAG_BINS + subShift;
          estimatedOffsetMs = clamp(Math.round(refinedLagBins * ANALYSIS_BIN_SEC * 1000), -MAX_LAG_MS, MAX_LAG_MS);
          const prominence = Math.max(0, bestR - Math.max(0, medianR));
          offsetConfidence = clamp(bestR * 0.65 + Math.min(1, prominence * 2.2) * 0.35, 0, 1);
        }
      }
    }
  }

  // ---- AEC / OS Voice Isolation Gate-Cliff Detection ---------------------
  const gateCliffs = detectAudioGateCliffs(samples, safeRate);

  // ---- German human-readable summary & actionable recommendations --------
  let micSummary: string;
  const recommendations: string[] = [];

  if (gateCliffs.warning) {
    recommendations.push(
      `${gateCliffs.cliffCount} plötzliche Stummschaltungen (Audio-Gate / AEC) erkannt: Aktiviere den Kopfhörer-Modus und stelle unter macOS in der Menüleiste das Mikrofon auf „Standard“ statt „Stimmisolation“.`,
    );
  }

  switch (micHealth) {
    case "uebersteuert":
      micSummary = "Mikrofon übersteuert (Clipping erkannt).";
      recommendations.push(
        "Senke den Mikrofon-Eingangspegel im System oder singe etwas weiter vom Mikrofon entfernt.",
      );
      break;
    case "leise":
      micSummary = "Eingangssignal ist sehr leise.";
      recommendations.push(
        "Erhöhe den Mikrofon-Pegel im Betriebssystem oder gehe näher ans Mikrofon.",
      );
      break;
    case "verrauscht":
      micSummary = "Starke Hintergrundgeräusche oder Lautsprecher-Übersprechen erkannt.";
      recommendations.push(
        "Nutze Kopfhörer und aktiviere den Kopfhörer-Modus in der Kalibrierung für deutlich sauberere Tonhöhen.",
      );
      break;
    default:
      micSummary = "Sauberer Mikrofon-Pegel mit gutem Rauschabstand.";
      break;
  }

  if (largeJumpCount >= 8) {
    recommendations.push(
      `Es gab ${largeJumpCount} größere Tonhöhensprünge (>7 Halbtöne) – mit Kopfhörern & aktiviertem Kopfhörer-Modus stabilisiert sich die Erkennung spürbar.`,
    );
  }
  if (offsetConfidence >= 0.35 && Math.abs(estimatedOffsetMs - currentLatencyMs) >= 25) {
    const sign = estimatedOffsetMs > 0 ? "+" : "";
    recommendations.push(
      `Geschätzter Latenz-Offset liegt bei ${sign}${estimatedOffsetMs} ms (aktuell ${currentLatencyMs > 0 ? "+" : ""}${currentLatencyMs} ms) – direkt per Klick übernehmbar.`,
    );
  }
  if (Math.abs(meanSignedErrorSt) >= 0.7 && signedDeltas.length >= 20) {
    recommendations.push(
      meanSignedErrorSt > 0
        ? `Deine Stimme lag im Schnitt ${meanSignedErrorSt.toFixed(1)} Halbtöne über der Referenz.`
        : `Deine Stimme lag im Schnitt ${Math.abs(meanSignedErrorSt).toFixed(1)} Halbtöne unter der Referenz.`,
    );
  }

  return {
    peakDbfs: Math.round(peakDbfs * 10) / 10,
    rmsDbfs: Math.round(rmsDbfs * 10) / 10,
    noiseFloorDbfs: Math.round(noiseFloorDbfs * 10) / 10,
    snrDb: Math.round(snrDb * 10) / 10,
    clippingPercent: Math.round(clippingPercent * 100) / 100,
    micHealth,
    micSummary,
    voicedFrames,
    medianJumpSt: Math.round(medianJumpSt * 100) / 100,
    largeJumpCount,
    meanSignedErrorSt: Math.round(meanSignedErrorSt * 100) / 100,
    octaveSpread: Math.round(octaveSpread * 100) / 100,
    estimatedOffsetMs,
    offsetConfidence: Math.round(offsetConfidence * 100) / 100,
    currentLatencyMs,
    gateCliffCount: gateCliffs.cliffCount,
    gateCliffsPerMinute: gateCliffs.cliffsPerMinute,
    gateCliffWarning: gateCliffs.warning,
    gateCliffTimestampsSec: gateCliffs.cliffTimestampsSec,
    recommendations,
  };
}
