/**
 * Real-time vocal microphone pitch tracker using the McLeod Pitch Method (MPM)
 * inside an inline AudioWorkletProcessor with sample-rate-aware windowing,
 * 4th-order 85 Hz high-pass + 3.8 kHz anti-alias low-pass pre-filtering,
 * unvoiced-only adaptive noise gating, and a causal median+EMA pitch smoother.
 *
 * Keeps a separate bright raw microphone branch (`loggerythm-raw-tap`) for
 * natural-sounding client-side session recording and acoustic diagnostics.
 *
 * Also exports pure `detectPitchMpm`, `CausalPitchSmoother`, and
 * `runPitchDetectorSelfCheck` for deterministic unit tests and calibration.
 */

export interface MicPitchSample {
  /** Detected fundamental frequency in Hz, or null when unvoiced/silent. */
  hz: number | null;
  /** Continuous MIDI note number (A4 = 69.0), or null when unvoiced/silent. */
  midi: number | null;
  /** Pre-smoother raw MPM MIDI note number for offline diagnostics & recalculation. */
  rawMidi?: number | null;
  /** NSDF peak clarity in [0, 1]. */
  clarity: number;
  /** Frame root-mean-square amplitude in [0, 1]. */
  rms: number;
  /** Adaptive unvoiced room noise floor RMS tracked inside the worklet. */
  noiseRms?: number;
  /** Monotonic timestamp in ms (performance.now()). */
  timestampMs: number;
}

export interface MpmOptions {
  minHz?: number;
  maxHz?: number;
  minRms?: number;
  minClarity?: number;
  cutoffRatio?: number;
}

export interface CausalPitchSmootherOptions {
  /** Consecutive voiced frames required on onset before emitting MIDI. Default: 2 (~22 ms). */
  onsetFrames?: number;
  /** Rolling median buffer size over recent voiced frames. Default: 5. */
  medianWindow?: number;
  /** EMA weight toward rolling median when within `leapSnapSemitones`. Default: 0.60. */
  emaAlpha?: number;
  /** Semitone jump threshold above which EMA snaps straight to median. Default: 3.5. */
  leapSnapSemitones?: number;
  /** Unvoiced frames to hold previous pitch over brief plosive dips. Default: 2 (~22 ms). */
  hangFrames?: number;
}

export type AudioChunkListener = (samples: Float32Array, sampleRate: number) => void;

export interface MicStartOptions {
  /** Enable browser WebRTC AEC (default: true). Set false in Kopfhörer-Modus. */
  echoCancellation?: boolean;
  /** Optional listener receiving bright raw mono PCM chunks directly from the mic source. */
  onAudioChunk?: AudioChunkListener;
}

export interface CalibrationSelfCheckResult {
  targetHz: number;
  detectedHz: number;
  detectedMidi: number;
  centsError: number;
  clarity: number;
}

export const DEFAULT_MIN_HZ = 75;
export const DEFAULT_MAX_HZ = 1050;
export const DEFAULT_MIN_RMS = 0.006;
export const DEFAULT_MIN_CLARITY = 0.62;
export const DEFAULT_CUTOFF_RATIO = 0.80;

const HPF_CUTOFF_HZ = 85;
const LPF_CUTOFF_HZ = 3800;
const BUTTERWORTH_Q = Math.SQRT1_2; // 0.7071
const ADAPTIVE_NOISE_CAP = 0.015;
const ADAPTIVE_NOISE_MULT = 1.6;
const ADAPTIVE_NOISE_MAX_INPUT_MULT = 2.5;

type WebkitWindow = Window & { webkitAudioContext?: typeof AudioContext };

function midiFromHz(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

function hzFromMidi(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

function computeMedian(values: readonly number[]): number {
  const len = values.length;
  if (len === 0) return 0;
  if (len === 1) return values[0];
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = len >> 1;
  return len % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Pure McLeod Pitch Method (NSDF + key maxima + parabolic peak interpolation).
 * Uses sample-rate-aware decimation (`>=80 kHz -> 4x`, `>=40 kHz -> 2x`,
 * `<40 kHz -> 1x`) and `cutoffRatio = 0.80` to avoid subharmonic long-lag lock-on.
 */
export function detectPitchMpm(
  samples: Float32Array,
  sampleRate: number,
  options: MpmOptions = {},
): MicPitchSample {
  const minHz = options.minHz ?? DEFAULT_MIN_HZ;
  const maxHz = options.maxHz ?? DEFAULT_MAX_HZ;
  const minRms = options.minRms ?? DEFAULT_MIN_RMS;
  const minClarity = options.minClarity ?? DEFAULT_MIN_CLARITY;
  const cutoffRatio = options.cutoffRatio ?? DEFAULT_CUTOFF_RATIO;
  const timestampMs = typeof performance !== "undefined" ? performance.now() : Date.now();

  if (samples.length < 64 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { hz: null, midi: null, rawMidi: null, clarity: 0, rms: 0, timestampMs };
  }

  let mean = 0;
  for (let i = 0; i < samples.length; i += 1) {
    mean += samples[i];
  }
  mean /= samples.length;

  let energy = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] - mean;
    energy += v * v;
  }
  const rms = Math.sqrt(energy / samples.length);
  if (rms < minRms) {
    return { hz: null, midi: null, rawMidi: null, clarity: 0, rms, timestampMs };
  }

  // Sample-rate-aware decimation keeps effective sample rate around 16–24 kHz
  // and lag search tight across 16 kHz HFP, 44.1/48 kHz standard, and 96 kHz studio interfaces.
  let buf: Float32Array;
  let sr: number;
  if (sampleRate >= 80_000 && samples.length >= 2048) {
    const quarter = samples.length >> 2;
    buf = new Float32Array(quarter);
    for (let i = 0; i < quarter; i += 1) {
      const base = i * 4;
      buf[i] =
        0.25 * (samples[base] + samples[base + 1] + samples[base + 2] + samples[base + 3]) - mean;
    }
    sr = sampleRate * 0.25;
  } else if (sampleRate >= 40_000 && samples.length >= 1024) {
    const half = samples.length >> 1;
    buf = new Float32Array(half);
    for (let i = 0; i < half; i += 1) {
      buf[i] = 0.5 * (samples[i * 2] + samples[i * 2 + 1]) - mean;
    }
    sr = sampleRate * 0.5;
  } else {
    buf = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
      buf[i] = samples[i] - mean;
    }
    sr = sampleRate;
  }

  const n = buf.length;
  const minLag = Math.max(2, Math.floor(sr / maxHz));
  const maxLag = Math.min(Math.floor(n * 0.5), Math.ceil(sr / minHz));
  if (maxLag <= minLag + 2) {
    return { hz: null, midi: null, rawMidi: null, clarity: 0, rms, timestampMs };
  }

  let totalSq = 0;
  for (let i = 0; i < n; i += 1) {
    totalSq += buf[i] * buf[i];
  }

  const nsdf = new Float32Array(maxLag + 2);
  let m = 2 * totalSq;
  // Advance m(tau) via exact recurrence from tau = 1 so the zero-lag positive
  // lobe skip works accurately even for soprano notes near maxHz.
  const limitLag = Math.min(maxLag + 1, n - 2);
  for (let tau = 1; tau <= limitLag; tau += 1) {
    const dropRight = buf[n - tau];
    const dropLeft = buf[tau - 1];
    m -= dropRight * dropRight + dropLeft * dropLeft;
    let acf = 0;
    const end = n - tau;
    for (let j = 0; j < end; j += 1) {
      acf += buf[j] * buf[j + tau];
    }
    nsdf[tau] = m > 1e-12 ? (2 * acf) / m : 0;
  }

  // Walk past the initial zero-lag positive lobe before collecting key maxima.
  let idx = 1;
  while (idx < limitLag && nsdf[idx] > 0) {
    idx += 1;
  }

  const keyLags: number[] = [];
  const keyVals: number[] = [];
  let nMax = -Infinity;

  while (idx < limitLag) {
    while (idx < limitLag && nsdf[idx] <= 0) {
      idx += 1;
    }
    if (idx >= limitLag) break;
    let bestTau = idx;
    let bestVal = nsdf[idx];
    while (idx < limitLag && nsdf[idx] > 0) {
      if (nsdf[idx] > bestVal) {
        bestVal = nsdf[idx];
        bestTau = idx;
      }
      idx += 1;
    }
    if (bestTau >= minLag && bestTau <= maxLag) {
      keyLags.push(bestTau);
      keyVals.push(bestVal);
      if (bestVal > nMax) nMax = bestVal;
    }
  }

  if (keyLags.length === 0 || nMax < minClarity) {
    return { hz: null, midi: null, rawMidi: null, clarity: Math.max(0, nMax), rms, timestampMs };
  }

  const threshold = nMax * cutoffRatio;
  let chosenTau = -1;
  let chosenVal = 0;
  for (let i = 0; i < keyLags.length; i += 1) {
    if (keyVals[i] >= threshold) {
      chosenTau = keyLags[i];
      chosenVal = keyVals[i];
      break;
    }
  }

  if (chosenTau < minLag || chosenVal < minClarity) {
    return { hz: null, midi: null, rawMidi: null, clarity: chosenVal, rms, timestampMs };
  }

  // Parabolic interpolation around chosenTau for sub-sample frequency precision.
  const y0 = nsdf[chosenTau - 1];
  const y1 = nsdf[chosenTau];
  const y2 = nsdf[chosenTau + 1];
  const denom = y0 - 2 * y1 + y2;
  const shift =
    Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
  const refinedTau = chosenTau + shift;
  const hz = sr / refinedTau;

  if (!Number.isFinite(hz) || hz < minHz || hz > maxHz) {
    return { hz: null, midi: null, rawMidi: null, clarity: chosenVal, rms, timestampMs };
  }

  const midi = midiFromHz(hz);
  return {
    hz,
    midi,
    rawMidi: midi,
    clarity: Math.max(0, Math.min(1, chosenVal)),
    rms,
    timestampMs,
  };
}

/**
 * Stateful causal pitch smoother without sticky octave-lock penalty:
 *  - Onset debounce: requires `onsetFrames` (default 2) consecutive voiced frames.
 *  - 5-frame rolling median over recent voiced frames (rejects 1–2 frame spikes).
 *  - EMA (`0.60 * med + 0.40 * prev`) within 3.5 semitones, snapping cleanly to
 *    `med` on true melodic leaps `> 3.5` semitones.
 *  - Plosive hang (`hangFrames = 2`): holds previous pitch across brief consonant
 *    dips before resetting cleanly to unvoiced.
 */
export class CausalPitchSmoother {
  private readonly onsetFrames: number;
  private readonly medianWindow: number;
  private readonly emaAlpha: number;
  private readonly leapSnapSemitones: number;
  private readonly hangFrames: number;

  private readonly recentMidis: number[] = [];
  private voicedStreak = 0;
  private unvoicedStreak = 0;
  private prevSmoothed: number | null = null;

  constructor(options: CausalPitchSmootherOptions = {}) {
    this.onsetFrames = Math.max(1, options.onsetFrames ?? 2);
    this.medianWindow = Math.max(1, options.medianWindow ?? 5);
    this.emaAlpha = Math.max(0.05, Math.min(1, options.emaAlpha ?? 0.6));
    this.leapSnapSemitones = Math.max(0.5, options.leapSnapSemitones ?? 3.5);
    this.hangFrames = Math.max(0, options.hangFrames ?? 2);
  }

  reset(): void {
    this.recentMidis.length = 0;
    this.voicedStreak = 0;
    this.unvoicedStreak = 0;
    this.prevSmoothed = null;
  }

  push(sample: MicPitchSample): MicPitchSample {
    const rawMidi =
      sample.rawMidi !== undefined
        ? sample.rawMidi
        : sample.midi !== null && Number.isFinite(sample.midi)
          ? sample.midi
          : null;

    if (sample.midi !== null && Number.isFinite(sample.midi)) {
      this.unvoicedStreak = 0;
      this.voicedStreak += 1;
      this.recentMidis.push(sample.midi);
      if (this.recentMidis.length > this.medianWindow) {
        this.recentMidis.shift();
      }

      if (this.prevSmoothed === null && this.voicedStreak < this.onsetFrames) {
        return {
          ...sample,
          hz: null,
          midi: null,
          rawMidi,
        };
      }

      const med = computeMedian(this.recentMidis);
      let smoothed: number;
      if (
        this.prevSmoothed === null ||
        Math.abs(med - this.prevSmoothed) > this.leapSnapSemitones
      ) {
        smoothed = med;
      } else {
        smoothed = this.emaAlpha * med + (1 - this.emaAlpha) * this.prevSmoothed;
      }
      this.prevSmoothed = smoothed;

      return {
        ...sample,
        midi: smoothed,
        rawMidi,
        hz: hzFromMidi(smoothed),
      };
    }

    // Unvoiced frame: hang briefly over plosive/consonant dips when already voiced.
    if (this.prevSmoothed !== null) {
      this.unvoicedStreak += 1;
      if (this.unvoicedStreak <= this.hangFrames) {
        return {
          ...sample,
          midi: this.prevSmoothed,
          rawMidi: null,
          hz: hzFromMidi(this.prevSmoothed),
        };
      }
    }

    this.reset();
    return {
      ...sample,
      hz: null,
      midi: null,
      rawMidi: null,
    };
  }
}

/**
 * Deterministic 440 Hz A4 self-test of the MPM detector (verifies accuracy in cents).
 */
export function runPitchDetectorSelfCheck(
  targetHz = 440,
  sampleRate = 48_000,
): CalibrationSelfCheckResult {
  const frameLen = sampleRate >= 80_000 ? 4096 : sampleRate >= 40_000 ? 2048 : 1024;
  const frame = new Float32Array(frameLen);
  for (let i = 0; i < frame.length; i += 1) {
    frame[i] = 0.5 * Math.sin((2 * Math.PI * targetHz * i) / sampleRate);
  }
  const result = detectPitchMpm(frame, sampleRate);
  if (result.hz === null || result.midi === null) {
    throw new Error(`Tonhöhen-Selbsttest bei ${targetHz} Hz hat keinen Grundton erkannt.`);
  }
  const centsError = 1200 * Math.log2(result.hz / targetHz);
  return {
    targetHz,
    detectedHz: result.hz,
    detectedMidi: result.midi,
    centsError,
    clarity: result.clarity,
  };
}

const PITCH_WORKLET_NAME = "loggerythm-mpm-pitch";
const RAW_TAP_WORKLET_NAME = "loggerythm-raw-tap";

const WORKLET_SOURCE = `
class MpmPitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    if (sampleRate >= 80000) {
      this.windowSize = 4096;
      this.hopSize = 1024;
      this.decimate = 4;
    } else if (sampleRate >= 40000) {
      this.windowSize = 2048;
      this.hopSize = 512;
      this.decimate = 2;
    } else {
      this.windowSize = 1024;
      this.hopSize = 256;
      this.decimate = 1;
    }
    this.ring = new Float32Array(this.windowSize);
    this.linear = new Float32Array(this.windowSize);
    this.buf = new Float32Array(this.windowSize / this.decimate);
    this.writeIndex = 0;
    this.filled = 0;
    this.sinceEmit = 0;

    this.minHz = ${DEFAULT_MIN_HZ};
    this.maxHz = ${DEFAULT_MAX_HZ};
    this.minRms = ${DEFAULT_MIN_RMS};
    this.minClarity = ${DEFAULT_MIN_CLARITY};
    this.cutoffRatio = ${DEFAULT_CUTOFF_RATIO};
    this.noiseRms = 0;
    this.noiseCap = ${ADAPTIVE_NOISE_CAP};
    this.noiseMult = ${ADAPTIVE_NOISE_MULT};
    this.noiseMaxInput = this.minRms * ${ADAPTIVE_NOISE_MAX_INPUT_MULT};

    const effectiveSr = sampleRate / this.decimate;
    const maxPossibleLag = Math.min(Math.floor(this.buf.length * 0.5), Math.ceil(effectiveSr / this.minHz));
    this.nsdf = new Float32Array(Math.max(8, maxPossibleLag + 4));
  }

  updateNoiseFloor(rms) {
    // Never let loud unvoiced breaths/plosives poison the quiet room noise floor.
    if (rms >= this.noiseMaxInput) return;
    const clamped = Math.min(this.noiseCap, rms);
    if (this.noiseRms === 0) {
      this.noiseRms = clamped;
    } else if (clamped < this.noiseRms) {
      this.noiseRms = this.noiseRms * 0.92 + clamped * 0.08;
    } else {
      this.noiseRms = this.noiseRms * 0.97 + clamped * 0.03;
    }
    if (this.noiseRms > this.noiseCap) this.noiseRms = this.noiseCap;
  }

  detect(samples, srIn) {
    const len = samples.length;
    let mean = 0;
    for (let i = 0; i < len; i += 1) mean += samples[i];
    mean /= len;

    let energy = 0;
    for (let i = 0; i < len; i += 1) {
      const v = samples[i] - mean;
      energy += v * v;
    }
    const rms = Math.sqrt(energy / len);
    const gateRms = Math.max(this.minRms, this.noiseRms * this.noiseMult);
    if (rms < gateRms) {
      this.updateNoiseFloor(rms);
      return { hz: null, midi: null, clarity: 0, rms };
    }

    const buf = this.buf;
    const dec = this.decimate;
    const n = buf.length;
    if (dec === 4) {
      for (let i = 0; i < n; i += 1) {
        const b = i * 4;
        buf[i] = 0.25 * (samples[b] + samples[b + 1] + samples[b + 2] + samples[b + 3]) - mean;
      }
    } else if (dec === 2) {
      for (let i = 0; i < n; i += 1) {
        buf[i] = 0.5 * (samples[i * 2] + samples[i * 2 + 1]) - mean;
      }
    } else {
      for (let i = 0; i < n; i += 1) buf[i] = samples[i] - mean;
    }
    const sr = srIn / dec;

    const minLag = Math.max(2, Math.floor(sr / this.maxHz));
    const maxLag = Math.min(Math.floor(n * 0.5), Math.ceil(sr / this.minHz));
    const limitLag = Math.min(maxLag + 1, n - 2);
    if (maxLag <= minLag + 2) {
      this.updateNoiseFloor(rms);
      return { hz: null, midi: null, clarity: 0, rms };
    }

    let totalSq = 0;
    for (let i = 0; i < n; i += 1) totalSq += buf[i] * buf[i];

    const nsdf = this.nsdf;
    let m = 2 * totalSq;
    for (let tau = 1; tau <= limitLag; tau += 1) {
      const dr = buf[n - tau];
      const dl = buf[tau - 1];
      m -= dr * dr + dl * dl;
      let acf = 0;
      const end = n - tau;
      for (let j = 0; j < end; j += 1) {
        acf += buf[j] * buf[j + tau];
      }
      nsdf[tau] = m > 1e-12 ? (2 * acf) / m : 0;
    }

    let idx = 1;
    while (idx < limitLag && nsdf[idx] > 0) idx += 1;

    const keyLags = [];
    const keyVals = [];
    let nMax = -Infinity;
    while (idx < limitLag) {
      while (idx < limitLag && nsdf[idx] <= 0) idx += 1;
      if (idx >= limitLag) break;
      let bestTau = idx;
      let bestVal = nsdf[idx];
      while (idx < limitLag && nsdf[idx] > 0) {
        if (nsdf[idx] > bestVal) {
          bestVal = nsdf[idx];
          bestTau = idx;
        }
        idx += 1;
      }
      if (bestTau >= minLag && bestTau <= maxLag) {
        keyLags.push(bestTau);
        keyVals.push(bestVal);
        if (bestVal > nMax) nMax = bestVal;
      }
    }

    if (keyLags.length === 0 || nMax < this.minClarity) {
      this.updateNoiseFloor(rms);
      return { hz: null, midi: null, clarity: Math.max(0, nMax), rms };
    }

    const threshold = nMax * this.cutoffRatio;
    let chosenTau = -1;
    let chosenVal = 0;
    for (let i = 0; i < keyLags.length; i += 1) {
      if (keyVals[i] >= threshold) {
        chosenTau = keyLags[i];
        chosenVal = keyVals[i];
        break;
      }
    }
    if (chosenTau < minLag || chosenVal < this.minClarity) {
      this.updateNoiseFloor(rms);
      return { hz: null, midi: null, clarity: chosenVal, rms };
    }

    const y0 = nsdf[chosenTau - 1];
    const y1 = nsdf[chosenTau];
    const y2 = nsdf[chosenTau + 1];
    const denom = y0 - 2 * y1 + y2;
    const shift =
      Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
    const hz = sr / (chosenTau + shift);
    if (!Number.isFinite(hz) || hz < this.minHz || hz > this.maxHz) {
      this.updateNoiseFloor(rms);
      return { hz: null, midi: null, clarity: chosenVal, rms };
    }
    const midi = 69 + 12 * Math.log2(hz / 440);
    return { hz, midi, clarity: Math.max(0, Math.min(1, chosenVal)), rms };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const channel = input[0];
    const size = this.windowSize;
    for (let i = 0; i < channel.length; i += 1) {
      this.ring[this.writeIndex] = channel[i];
      this.writeIndex = (this.writeIndex + 1) % size;
    }
    this.filled = Math.min(size, this.filled + channel.length);
    this.sinceEmit += channel.length;

    if (this.filled >= size && this.sinceEmit >= this.hopSize) {
      this.sinceEmit = 0;
      const tailLen = size - this.writeIndex;
      this.linear.set(this.ring.subarray(this.writeIndex), 0);
      this.linear.set(this.ring.subarray(0, this.writeIndex), tailLen);
      const res = this.detect(this.linear, sampleRate);
      res.noiseRms = this.noiseRms;
      this.port.postMessage(res);
    }
    return true;
  }
}

class RawMicTapProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunkSize = 1024;
    this.buffer = new Float32Array(this.chunkSize);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const channel = input[0];
    let i = 0;
    while (i < channel.length) {
      const space = this.chunkSize - this.offset;
      const take = Math.min(space, channel.length - i);
      this.buffer.set(channel.subarray(i, i + take), this.offset);
      this.offset += take;
      i += take;
      if (this.offset >= this.chunkSize) {
        const out = this.buffer;
        this.buffer = new Float32Array(this.chunkSize);
        this.offset = 0;
        this.port.postMessage({ samples: out, sampleRate }, [out.buffer]);
      }
    }
    return true;
  }
}

registerProcessor("${PITCH_WORKLET_NAME}", MpmPitchProcessor);
registerProcessor("${RAW_TAP_WORKLET_NAME}", RawMicTapProcessor);
`;

/** MicPitchTracker wraps browser errors for display and keeps the original cause. */
export function isMicAccessDenied(error: unknown): boolean {
  const reason = error instanceof Error && error.cause instanceof DOMException ? error.cause : error;
  return reason instanceof DOMException &&
    (reason.name === "NotAllowedError" || reason.name === "PermissionDeniedError");
}

function describeMicError(error: unknown): string {
  if (isMicAccessDenied(error)) {
    return "Mikrofonzugriff wurde verweigert. Im Browser freigeben.";
  }
  if (error instanceof DOMException) {
    switch (error.name) {
      case "NotFoundError":
      case "DevicesNotFoundError":
        return "Kein Mikrofon gefunden. Bitte Anschluss und Einstellungen prüfen.";
      case "NotReadableError":
      case "TrackStartError":
        return "Mikrofon nicht verfügbar. Nutzt eine andere App das Mikrofon?";
      case "OverconstrainedError":
        return "Die angeforderten Mikrofon-Einstellungen werden von diesem Gerät nicht unterstützt.";
      default:
        return `Mikrofonfehler (${error.name}): ${error.message || "Unbekannter Fehler"}`;
    }
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

type SampleListener = (sample: MicPitchSample) => void;

// A start owns its resources as soon as the browser hands them out, including
// while resume() or addModule() is still pending. Never tear down a later start.
export class AudioSession {
  readonly cancellation = new AbortController();
  readonly nodes: AudioNode[] = [];
  readonly ports: MessagePort[] = [];
  stream: MediaStream | null = null;
  ctx: AudioContext | null = null;

  own<T extends AudioNode>(node: T): T {
    this.nodes.push(node);
    return node;
  }

  // Closing a suspended context need not resolve resume(). Allow teardown to
  // settle the caller and free the worklet URL even if Web Audio never responds.
  async waitFor(operation: Promise<void>): Promise<void> {
    const { signal } = this.cancellation;
    signal.throwIfAborted();
    let cancel: () => void;
    const stopped = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      await Promise.race([operation, stopped]);
    } finally {
      signal.removeEventListener("abort", cancel!);
    }
  }

  async release(): Promise<void> {
    const failures: unknown[] = [];
    const attempt = (action: () => void) => {
      try {
        action();
      } catch (error) {
        failures.push(error);
      }
    };
    if (this.stream) {
      for (const track of this.stream.getTracks()) attempt(() => track.stop());
      this.stream = null;
    }
    for (const port of this.ports.splice(0)) {
      port.onmessage = null;
      attempt(() => port.close());
    }
    for (const node of this.nodes.splice(0)) attempt(() => node.disconnect());
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== "closed") {
      try {
        await ctx.close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        `Audioressourcen konnten nicht vollständig freigegeben werden: ${failures.map(describeMicError).join(", ")}`,
      );
    }
  }
}

class MicCapture extends AudioSession {
  ready: Promise<void> | null = null;
  readonly echoCancellation: boolean;

  constructor(echoCancellation: boolean) {
    super();
    this.echoCancellation = echoCancellation;
  }
}

export class MicPitchTracker {
  private capture: MicCapture | null = null;
  private tone: AudioSession | null = null;

  private get ctx(): AudioContext | null {
    return this.active && this.capture ? this.capture.ctx : null;
  }

  private active = false;
  private echoCancellation = true;
  private audioChunkListener: AudioChunkListener | null = null;
  private readonly smoother = new CausalPitchSmoother();
  private latest: MicPitchSample = {
    hz: null,
    midi: null,
    rawMidi: null,
    clarity: 0,
    rms: 0,
    timestampMs: 0,
  };
  private listeners = new Set<SampleListener>();

  isActive(): boolean {
    return this.active;
  }

  getEchoCancellation(): boolean {
    return this.echoCancellation;
  }

  getSampleRate(): number | null {
    return this.ctx?.sampleRate ?? null;
  }

  getLatestSample(): MicPitchSample {
    return this.latest;
  }

  setAudioChunkListener(listener: AudioChunkListener | null): void {
    this.audioChunkListener = listener;
  }

  subscribe(listener: SampleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Identical requests share an in-flight start. A stopped or superseded start
   * rejects with AbortError. Pending browser permission must settle first so a
   * late grant can be released before its start promise settles.
   */
  async start(options: MicStartOptions = {}): Promise<void> {
    const desiredEchoCancellation = options.echoCancellation ?? true;
    if (options.onAudioChunk !== undefined) {
      this.audioChunkListener = options.onAudioChunk;
    }

    if (this.capture?.echoCancellation === desiredEchoCancellation && this.capture.ready) {
      return this.capture.ready;
    }

    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "Mikrofonzugriff ist in diesem Browser nicht verfügbar (erfordert HTTPS oder localhost).",
      );
    }
    const Ctor = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
    if (!Ctor) {
      throw new Error("Web Audio API ist in diesem Browser nicht verfügbar.");
    }

    const previous = this.capture ? this.stop() : null;
    const capture = new MicCapture(desiredEchoCancellation);
    this.capture = capture;
    capture.ready = this.open(capture, Ctor, previous);
    return capture.ready;
  }

  private async open(
    capture: MicCapture,
    Ctor: typeof AudioContext,
    previous: Promise<void> | null,
  ): Promise<void> {
    const { signal } = capture.cancellation;
    try {
      if (previous) {
        await previous;
        signal.throwIfAborted();
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: capture.echoCancellation,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });
      // getUserMedia cannot be cancelled. Claim even a late stream so the
      // error path below stops every track before returning to the caller.
      capture.stream = stream;
      signal.throwIfAborted();
      const ctx = new Ctor({ latencyHint: "interactive" });
      capture.ctx = ctx;
      if (ctx.state === "suspended") {
        await capture.waitFor(ctx.resume());
        signal.throwIfAborted();
      }
      if (!ctx.audioWorklet) {
        throw new Error(
          "Dieser Browser unterstützt AudioWorklet nicht (erforderlich für Live-Tonhöhenerkennung).",
        );
      }

      const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });
      const blobUrl = URL.createObjectURL(blob);
      try {
        await capture.waitFor(ctx.audioWorklet.addModule(blobUrl));
        signal.throwIfAborted();
      } finally {
        URL.revokeObjectURL(blobUrl);
      }

      const sourceNode = capture.own(ctx.createMediaStreamSource(stream));

      // Pitch branch: 4th-order Butterworth 85 Hz HPF + 2nd-order 3.8 kHz anti-alias LPF
      // removes 50 Hz mains hum, desk/breath rumble, and >4 kHz sibilance aliasing.
      const hpf1 = capture.own(ctx.createBiquadFilter());
      hpf1.type = "highpass";
      hpf1.frequency.value = HPF_CUTOFF_HZ;
      hpf1.Q.value = BUTTERWORTH_Q;

      const hpf2 = capture.own(ctx.createBiquadFilter());
      hpf2.type = "highpass";
      hpf2.frequency.value = HPF_CUTOFF_HZ;
      hpf2.Q.value = BUTTERWORTH_Q;

      const lpf = capture.own(ctx.createBiquadFilter());
      lpf.type = "lowpass";
      lpf.frequency.value = LPF_CUTOFF_HZ;
      lpf.Q.value = BUTTERWORTH_Q;

      const workletNode = capture.own(new AudioWorkletNode(ctx, PITCH_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      }));
      capture.ports.push(workletNode.port);

      // Raw recording branch: taps bright unfiltered mic audio directly from sourceNode.
      const rawTapNode = capture.own(new AudioWorkletNode(ctx, RAW_TAP_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      }));
      capture.ports.push(rawTapNode.port);

      // Keep both branches pulling audio without ever playing mic audio to speakers (prevents feedback).
      const silentSink = capture.own(ctx.createGain());
      silentSink.gain.value = 0;

      sourceNode.connect(hpf1);
      hpf1.connect(hpf2);
      hpf2.connect(lpf);
      lpf.connect(workletNode);
      workletNode.connect(silentSink);

      sourceNode.connect(rawTapNode);
      rawTapNode.connect(silentSink);

      silentSink.connect(ctx.destination);

      this.smoother.reset();

      workletNode.port.onmessage = (
        event: MessageEvent<{
          hz: number | null;
          midi: number | null;
          clarity: number;
          rms: number;
          noiseRms?: number;
        }>,
      ) => {
        if (signal.aborted) return;
        const data = event.data;
        if (!data || typeof data !== "object") return;
        const parsedMidi = typeof data.midi === "number" && Number.isFinite(data.midi) ? data.midi : null;
        const rawSample: MicPitchSample = {
          hz: typeof data.hz === "number" && Number.isFinite(data.hz) ? data.hz : null,
          midi: parsedMidi,
          rawMidi: parsedMidi,
          clarity:
            typeof data.clarity === "number" && Number.isFinite(data.clarity) ? data.clarity : 0,
          rms: typeof data.rms === "number" && Number.isFinite(data.rms) ? data.rms : 0,
          noiseRms:
            typeof data.noiseRms === "number" && Number.isFinite(data.noiseRms) ? data.noiseRms : 0,
          timestampMs: performance.now(),
        };
        const smoothed = this.smoother.push(rawSample);
        this.latest = smoothed;
        for (const listener of this.listeners) {
          listener(smoothed);
        }
      };

      rawTapNode.port.onmessage = (
        event: MessageEvent<{ samples: Float32Array; sampleRate: number }>,
      ) => {
        if (signal.aborted) return;
        const listener = this.audioChunkListener;
        if (!listener) return;
        const data = event.data;
        if (!data || !(data.samples instanceof Float32Array)) return;
        listener(data.samples, typeof data.sampleRate === "number" ? data.sampleRate : ctx.sampleRate);
      };

      this.echoCancellation = capture.echoCancellation;
      this.active = true;
    } catch (cause) {
      if (this.capture === capture) this.capture = null;
      try {
        await capture.release();
      } catch (cleanup) {
        throw new AggregateError([cause, cleanup], `${describeMicError(cause)} ${describeMicError(cleanup)}`);
      }
      signal.throwIfAborted();
      throw new Error(describeMicError(cause), { cause });
    }
  }

  /**
   * Plays a gentle 440 Hz (A4) calibration tone for the user to verify acoustic
   * pitch detection and returns the pure detector self-check result.
   */
  async playCalibrationTone(durationMs = 1100): Promise<CalibrationSelfCheckResult> {
    if (this.tone) throw new Error("Ein Testton läuft bereits.");
    if (typeof window === "undefined") throw new Error("Ein Testton erfordert einen Browser mit Web Audio.");
    const Ctor = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
    if (!Ctor) throw new Error("Web Audio API ist in diesem Browser nicht verfügbar.");

    const tone = new AudioSession();
    this.tone = tone;
    try {
      // Borrow the active mic context when possible. A standalone calibration
      // must close its own context even when startup fails or the studio exits.
      const shared = this.ctx;
      const toneCtx = shared ?? new Ctor();
      if (!shared) tone.ctx = toneCtx;
      const selfCheck = runPitchDetectorSelfCheck(440, toneCtx.sampleRate);
      if (toneCtx.state === "suspended") {
        await tone.waitFor(toneCtx.resume());
        tone.cancellation.signal.throwIfAborted();
      }

      const osc = tone.own(toneCtx.createOscillator());
      const gain = tone.own(toneCtx.createGain());
      osc.type = "sine";
      osc.frequency.value = 440;

      const now = toneCtx.currentTime;
      const durSec = Math.max(0.25, durationMs / 1000);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.11, now + 0.04);
      gain.gain.setValueAtTime(0.11, now + Math.max(0.05, durSec - 0.08));
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durSec);

      osc.connect(gain);
      gain.connect(toneCtx.destination);
      try {
        const ended = new Promise<void>((resolve) => {
          osc.onended = () => resolve();
        });
        osc.start(now);
        osc.stop(now + durSec + 0.02);
        await tone.waitFor(ended);
        tone.cancellation.signal.throwIfAborted();
        return selfCheck;
      } finally {
        osc.onended = null;
      }
    } finally {
      if (this.tone === tone) this.tone = null;
      await tone.release();
    }
  }

  /** Stops available tracks synchronously. Await to observe context-close errors. */
  async stop(): Promise<void> {
    const capture = this.capture;
    this.capture = null;
    const tone = this.tone;
    this.tone = null;
    this.active = false;
    this.smoother.reset();
    this.latest = {
      hz: null,
      midi: null,
      rawMidi: null,
      clarity: 0,
      rms: 0,
      timestampMs: 0,
    };
    capture?.cancellation.abort(new DOMException("Mikrofonstart wurde abgebrochen.", "AbortError"));
    tone?.cancellation.abort(new DOMException("Testton wurde abgebrochen.", "AbortError"));
    await Promise.all([tone?.release(), capture?.release()]);
  }
}
