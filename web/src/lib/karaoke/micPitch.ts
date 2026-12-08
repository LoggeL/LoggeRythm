/**
 * Real-time vocal microphone pitch tracker using the McLeod Pitch Method (MPM)
 * inside an inline AudioWorkletProcessor (2048-sample ring buffer, 512-sample hop
 * -> ~10.7 ms latency at 48 kHz).
 *
 * Also exports the pure `detectPitchMpm` function for deterministic unit tests
 * and calibration self-checks.
 */

export interface MicPitchSample {
  /** Detected fundamental frequency in Hz, or null when unvoiced/silent. */
  hz: number | null;
  /** Continuous MIDI note number (A4 = 69.0), or null when unvoiced/silent. */
  midi: number | null;
  /** NSDF peak clarity in [0, 1]. */
  clarity: number;
  /** Frame root-mean-square amplitude in [0, 1]. */
  rms: number;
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

export interface CalibrationSelfCheckResult {
  targetHz: number;
  detectedHz: number;
  detectedMidi: number;
  centsError: number;
  clarity: number;
}

const DEFAULT_MIN_HZ = 65;
const DEFAULT_MAX_HZ = 1050;
const DEFAULT_MIN_RMS = 0.008;
const DEFAULT_MIN_CLARITY = 0.55;
const DEFAULT_CUTOFF_RATIO = 0.88;

type WebkitWindow = Window & { webkitAudioContext?: typeof AudioContext };

/**
 * Pure McLeod Pitch Method (NSDF + key maxima + parabolic peak interpolation).
 * Decimates 2x when sampleRate >= 40 kHz so 2048-sample buffers run in < 0.3 ms
 * inside the audio render thread while gently suppressing high-frequency sibilance.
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
    return { hz: null, midi: null, clarity: 0, rms: 0, timestampMs };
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
    return { hz: null, midi: null, clarity: 0, rms, timestampMs };
  }

  // Optional 2x decimation for >= 40 kHz streams keeps lag search tight and fast.
  let buf: Float32Array;
  let sr: number;
  if (sampleRate >= 40_000 && samples.length >= 1024) {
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
    return { hz: null, midi: null, clarity: 0, rms, timestampMs };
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
    return { hz: null, midi: null, clarity: Math.max(0, nMax), rms, timestampMs };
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
    return { hz: null, midi: null, clarity: chosenVal, rms, timestampMs };
  }

  // Parabolic interpolation around chosenTau for sub-sample frequency precision.
  const y0 = nsdf[chosenTau - 1];
  const y1 = nsdf[chosenTau];
  const y2 = nsdf[chosenTau + 1];
  const denom = y0 - 2 * y1 + y2;
  const shift = Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
  const refinedTau = chosenTau + shift;
  const hz = sr / refinedTau;

  if (!Number.isFinite(hz) || hz < minHz || hz > maxHz) {
    return { hz: null, midi: null, clarity: chosenVal, rms, timestampMs };
  }

  const midi = 69 + 12 * Math.log2(hz / 440);
  return {
    hz,
    midi,
    clarity: Math.max(0, Math.min(1, chosenVal)),
    rms,
    timestampMs,
  };
}

/**
 * Deterministic 440 Hz A4 self-test of the MPM detector (verifies accuracy in cents).
 */
export function runPitchDetectorSelfCheck(
  targetHz = 440,
  sampleRate = 48_000,
): CalibrationSelfCheckResult {
  const frame = new Float32Array(2048);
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

const WORKLET_PROCESSOR_NAME = "loggerythm-mpm-pitch";

const WORKLET_SOURCE = `
class MpmPitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.windowSize = 2048;
    this.hopSize = 512;
    this.ring = new Float32Array(this.windowSize);
    this.linear = new Float32Array(this.windowSize);
    this.writeIndex = 0;
    this.filled = 0;
    this.sinceEmit = 0;
    this.minHz = 65;
    this.maxHz = 1050;
    this.minRms = 0.008;
    this.minClarity = 0.55;
    this.cutoffRatio = 0.88;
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
    if (rms < this.minRms) {
      return { hz: null, midi: null, clarity: 0, rms };
    }

    let buf;
    let sr;
    if (srIn >= 40000 && len >= 1024) {
      const half = len >> 1;
      buf = new Float32Array(half);
      for (let i = 0; i < half; i += 1) {
        buf[i] = 0.5 * (samples[i * 2] + samples[i * 2 + 1]) - mean;
      }
      sr = srIn * 0.5;
    } else {
      buf = new Float32Array(len);
      for (let i = 0; i < len; i += 1) buf[i] = samples[i] - mean;
      sr = srIn;
    }

    const n = buf.length;
    const minLag = Math.max(2, Math.floor(sr / this.maxHz));
    const maxLag = Math.min(Math.floor(n * 0.5), Math.ceil(sr / this.minHz));
    const limitLag = Math.min(maxLag + 1, n - 2);
    if (maxLag <= minLag + 2) return { hz: null, midi: null, clarity: 0, rms };

    let totalSq = 0;
    for (let i = 0; i < n; i += 1) totalSq += buf[i] * buf[i];

    const nsdf = new Float32Array(maxLag + 2);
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
      return { hz: null, midi: null, clarity: chosenVal, rms };
    }

    const y0 = nsdf[chosenTau - 1];
    const y1 = nsdf[chosenTau];
    const y2 = nsdf[chosenTau + 1];
    const denom = y0 - 2 * y1 + y2;
    const shift = Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
    const hz = sr / (chosenTau + shift);
    if (!Number.isFinite(hz) || hz < this.minHz || hz > this.maxHz) {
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
      this.port.postMessage(res);
    }
    return true;
  }
}

registerProcessor("${WORKLET_PROCESSOR_NAME}", MpmPitchProcessor);
`;

function describeMicError(error: unknown): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case "NotAllowedError":
      case "PermissionDeniedError":
        return "Mikrofonzugriff wurde verweigert. Bitte erlaube das Mikrofon in den Browser-Einstellungen.";
      case "NotFoundError":
      case "DevicesNotFoundError":
        return "Kein Mikrofon gefunden. Bitte schließe ein Mikrofon an oder prüfe die Systemeinstellungen.";
      case "NotReadableError":
      case "TrackStartError":
        return "Das Mikrofon ist belegt oder konnte nicht geöffnet werden (evtl. von einer anderen App genutzt).";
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

export class MicPitchTracker {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentSink: GainNode | null = null;
  private active = false;
  private latest: MicPitchSample = {
    hz: null,
    midi: null,
    clarity: 0,
    rms: 0,
    timestampMs: 0,
  };
  private listeners = new Set<SampleListener>();

  isActive(): boolean {
    return this.active;
  }

  getLatestSample(): MicPitchSample {
    return this.latest;
  }

  subscribe(listener: SampleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async start(): Promise<void> {
    if (this.active) return;

    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "Mikrofonzugriff ist in diesem Browser nicht verfügbar (erfordert HTTPS oder localhost).",
      );
    }
    const Ctor = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
    if (!Ctor) {
      throw new Error("Web Audio API ist in diesem Browser nicht verfügbar.");
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });
    } catch (cause) {
      throw new Error(describeMicError(cause), { cause });
    }

    const ctx = new Ctor({ latencyHint: "interactive" });
    let blobUrl: string | null = null;
    try {
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      if (!ctx.audioWorklet) {
        throw new Error(
          "Dieser Browser unterstützt AudioWorklet nicht (erforderlich für Live-Tonhöhenerkennung).",
        );
      }

      const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });
      blobUrl = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(blobUrl);

      const sourceNode = ctx.createMediaStreamSource(stream);
      const workletNode = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      // Keep the graph pulling audio without ever playing mic audio to speakers (prevents feedback).
      const silentSink = ctx.createGain();
      silentSink.gain.value = 0;

      sourceNode.connect(workletNode);
      workletNode.connect(silentSink);
      silentSink.connect(ctx.destination);

      workletNode.port.onmessage = (event: MessageEvent<{ hz: number | null; midi: number | null; clarity: number; rms: number }>) => {
        const data = event.data;
        if (!data || typeof data !== "object") return;
        const sample: MicPitchSample = {
          hz: typeof data.hz === "number" && Number.isFinite(data.hz) ? data.hz : null,
          midi: typeof data.midi === "number" && Number.isFinite(data.midi) ? data.midi : null,
          clarity: typeof data.clarity === "number" && Number.isFinite(data.clarity) ? data.clarity : 0,
          rms: typeof data.rms === "number" && Number.isFinite(data.rms) ? data.rms : 0,
          timestampMs: performance.now(),
        };
        this.latest = sample;
        for (const listener of this.listeners) {
          listener(sample);
        }
      };

      this.ctx = ctx;
      this.stream = stream;
      this.sourceNode = sourceNode;
      this.workletNode = workletNode;
      this.silentSink = silentSink;
      this.active = true;
    } catch (cause) {
      for (const track of stream.getTracks()) track.stop();
      ctx.close().catch(() => undefined);
      throw new Error(describeMicError(cause), { cause });
    } finally {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
  }

  /**
   * Plays a gentle 440 Hz (A4) calibration tone for the user to verify acoustic
   * pitch detection and returns the pure detector self-check result.
   */
  async playCalibrationTone(durationMs = 1100): Promise<CalibrationSelfCheckResult> {
    const selfCheck = runPitchDetectorSelfCheck(440, this.ctx?.sampleRate ?? 48_000);
    if (typeof window === "undefined") return selfCheck;

    const Ctor = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
    if (!Ctor) return selfCheck;

    const ownCtx = !this.ctx;
    const toneCtx = this.ctx ?? new Ctor();
    if (toneCtx.state === "suspended") {
      await toneCtx.resume();
    }

    const osc = toneCtx.createOscillator();
    const gain = toneCtx.createGain();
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
    osc.start(now);
    osc.stop(now + durSec + 0.02);

    await new Promise<void>((resolve) => {
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
        if (ownCtx) {
          toneCtx.close().catch(() => undefined);
        }
        resolve();
      };
    });

    return selfCheck;
  }

  stop(): void {
    this.active = false;
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
        // Ignore teardown errors.
      }
      this.workletNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore teardown errors.
      }
      this.sourceNode = null;
    }
    if (this.silentSink) {
      try {
        this.silentSink.disconnect();
      } catch {
        // Ignore teardown errors.
      }
      this.silentSink = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    const closing = this.ctx;
    this.ctx = null;
    if (closing && closing.state !== "closed") {
      closing.close().catch(() => undefined);
    }
    this.latest = {
      hz: null,
      midi: null,
      clarity: 0,
      rms: 0,
      timestampMs: 0,
    };
  }
}
