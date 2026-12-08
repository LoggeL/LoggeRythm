/**
 * Sample-accurate dual-stem Web Audio playback engine for Karaoke Mode.
 *
 * Fetches and decodes `instrumental.m4a` and `vocals.m4a` into AudioBuffers on
 * a single AudioContext, starts both AudioBufferSourceNodes at the exact same
 * hardware frame (`when = ctx.currentTime + 0.02`), and ramps all gain changes
 * with `setTargetAtTime` to eliminate zipper noise.
 */

export type StemEngineStatus = "idle" | "loading" | "ready" | "error";

export interface StemEngineState {
  status: StemEngineStatus;
  playing: boolean;
  duration: number;
  vocalsGain: number;
  instrumentalGain: number;
  masterVolume: number;
  error: string | null;
}

type StateListener = (state: StemEngineState) => void;
type EndedListener = () => void;

type WebkitWindow = Window & { webkitAudioContext?: typeof AudioContext };

const START_LOOKAHEAD_SEC = 0.02;
const GAIN_TIME_CONSTANT_SEC = 0.015;
const VOLUME_CURVE_EXPONENT = 2;
const MAX_OUTPUT_LATENCY_SEC = 0.5;

function perceptualGain(position: number): number {
  const clamped = Math.max(0, Math.min(1, position));
  return clamped ** VOLUME_CURVE_EXPONENT;
}

function getAudioContextCtor(): typeof AudioContext {
  if (typeof window === "undefined") {
    throw new Error("Web Audio API ist nur im Browser verfügbar.");
  }
  const Ctor = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
  if (!Ctor) {
    throw new Error("Dieser Browser unterstützt die Web Audio API nicht.");
  }
  return Ctor;
}

async function fetchStemBuffer(
  url: string,
  label: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(url, {
    credentials: "include",
    signal,
  });
  if (!response.ok) {
    let detail = "";
    try {
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const parsed = (await response.json()) as { detail?: unknown; message?: unknown };
        if (typeof parsed.detail === "string") detail = parsed.detail;
        else if (typeof parsed.message === "string") detail = parsed.message;
      } else {
        detail = (await response.text()).trim().slice(0, 200);
      }
    } catch {
      // Ignore secondary error body parsing failures and surface status code.
    }
    throw new Error(
      `${label}-Stem konnte nicht geladen werden (HTTP ${response.status}${detail ? `: ${detail}` : ""}).`,
    );
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error(`${label}-Stem ist leer.`);
  }
  return buffer;
}

export class KaraokeStemEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private instGain: GainNode | null = null;
  private vocalsGainNode: GainNode | null = null;

  private instBuffer: AudioBuffer | null = null;
  private vocalsBuffer: AudioBuffer | null = null;

  private instSource: AudioBufferSourceNode | null = null;
  private vocalsSource: AudioBufferSourceNode | null = null;

  private status: StemEngineStatus = "idle";
  private playing = false;
  private duration = 0;
  private vocalsLevel = 0.25;
  private instrumentalLevel = 1.0;
  private masterVolume = 0.85;
  private error: string | null = null;

  private startedAtCtxTime = 0;
  private offsetAtStart = 0;
  private pausedOffset = 0;
  private playGeneration = 0;
  private loadAbort: AbortController | null = null;
  private disposed = false;

  private stateListeners = new Set<StateListener>();
  private endedListeners = new Set<EndedListener>();

  private ensureGraph(): AudioContext {
    if (this.disposed) {
      throw new Error("KaraokeStemEngine wurde bereits beendet.");
    }
    if (!this.ctx) {
      const Ctor = getAudioContextCtor();
      this.ctx = new Ctor();
    }
    if (!this.masterGain || !this.instGain || !this.vocalsGainNode) {
      this.masterGain = this.ctx.createGain();
      this.instGain = this.ctx.createGain();
      this.vocalsGainNode = this.ctx.createGain();

      this.masterGain.gain.value = perceptualGain(this.masterVolume);
      this.instGain.gain.value = this.instrumentalLevel;
      this.vocalsGainNode.gain.value = this.vocalsLevel;

      this.instGain.connect(this.masterGain);
      this.vocalsGainNode.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private emitState(): void {
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      listener(snapshot);
    }
  }

  private emitEnded(): void {
    for (const listener of this.endedListeners) {
      listener();
    }
  }

  private teardownSources(): void {
    this.playGeneration += 1;
    const sources = [this.instSource, this.vocalsSource];
    this.instSource = null;
    this.vocalsSource = null;
    for (const src of sources) {
      if (!src) continue;
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Source may have already stopped naturally.
      }
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect errors on finished nodes.
      }
    }
  }

  subscribe(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  onEnded(listener: EndedListener): () => void {
    this.endedListeners.add(listener);
    return () => {
      this.endedListeners.delete(listener);
    };
  }

  getState(): StemEngineState {
    return {
      status: this.status,
      playing: this.playing,
      duration: this.duration,
      vocalsGain: this.vocalsLevel,
      instrumentalGain: this.instrumentalLevel,
      masterVolume: this.masterVolume,
      error: this.error,
    };
  }

  /**
   * Expose decoded Web Audio buffers once stems are loaded (used by the
   * synchronized SessionReviewModal A/B player without re-fetching stems).
   */
  getBuffers(): { instrumental: AudioBuffer; vocals: AudioBuffer } | null {
    if (!this.instBuffer || !this.vocalsBuffer) return null;
    return {
      instrumental: this.instBuffer,
      vocals: this.vocalsBuffer,
    };
  }

  /**
   * Zero-allocation hardware-accurate playhead read for 60fps requestAnimationFrame loops.
   * Compensates for `AudioContext.outputLatency` when exposed by the browser.
   */
  getCurrentTime(): number {
    if (!this.playing || !this.ctx) {
      return this.pausedOffset;
    }
    const rawLatency =
      "outputLatency" in this.ctx && typeof this.ctx.outputLatency === "number"
        ? this.ctx.outputLatency
        : 0;
    const outputLatency =
      Number.isFinite(rawLatency) && rawLatency > 0
        ? Math.min(MAX_OUTPUT_LATENCY_SEC, rawLatency)
        : 0;
    const elapsed = this.ctx.currentTime - this.startedAtCtxTime - outputLatency;
    const pos = this.offsetAtStart + Math.max(0, elapsed);
    if (this.duration > 0) {
      return Math.max(0, Math.min(this.duration, pos));
    }
    return Math.max(0, pos);
  }

  async load(instrumentalUrl: string, vocalsUrl: string): Promise<void> {
    if (this.disposed) return;
    this.loadAbort?.abort();
    const controller = new AbortController();
    this.loadAbort = controller;

    this.teardownSources();
    this.playing = false;
    this.pausedOffset = 0;
    this.offsetAtStart = 0;
    this.duration = 0;
    this.instBuffer = null;
    this.vocalsBuffer = null;
    this.status = "loading";
    this.error = null;
    this.emitState();

    try {
      const ctx = this.ensureGraph();
      const [instRaw, vocalsRaw] = await Promise.all([
        fetchStemBuffer(instrumentalUrl, "Instrumental", controller.signal),
        fetchStemBuffer(vocalsUrl, "Gesang", controller.signal),
      ]);
      if (controller.signal.aborted || this.disposed) return;

      const [instBuf, vocalsBuf] = await Promise.all([
        ctx.decodeAudioData(instRaw.slice(0)),
        ctx.decodeAudioData(vocalsRaw.slice(0)),
      ]);
      if (controller.signal.aborted || this.disposed) return;

      if (instBuf.duration <= 0 || vocalsBuf.duration <= 0) {
        throw new Error("Dekodierte Karaoke-Stems enthalten keine Audiodaten.");
      }

      this.instBuffer = instBuf;
      this.vocalsBuffer = vocalsBuf;
      this.duration = Math.min(instBuf.duration, vocalsBuf.duration);
      this.status = "ready";
      this.error = null;
      this.emitState();
    } catch (cause) {
      if (controller.signal.aborted || this.disposed) return;
      const message =
        cause instanceof Error ? cause.message : "Karaoke-Stems konnten nicht geladen werden.";
      this.status = "error";
      this.error = message;
      this.playing = false;
      this.emitState();
      throw new Error(message, { cause });
    }
  }

  private startFromOffset(offsetSec: number): void {
    if (!this.instBuffer || !this.vocalsBuffer || !this.ctx || !this.instGain || !this.vocalsGainNode) {
      throw new Error("Karaoke-Stems sind noch nicht bereit.");
    }
    this.teardownSources();

    const clampedOffset = Math.max(0, Math.min(this.duration, offsetSec));
    if (clampedOffset >= this.duration - 0.01) {
      this.pausedOffset = 0;
      this.startFromOffset(0);
      return;
    }

    const instSrc = this.ctx.createBufferSource();
    const vocalsSrc = this.ctx.createBufferSource();
    instSrc.buffer = this.instBuffer;
    vocalsSrc.buffer = this.vocalsBuffer;
    instSrc.connect(this.instGain);
    vocalsSrc.connect(this.vocalsGainNode);

    const when = this.ctx.currentTime + START_LOOKAHEAD_SEC;
    const generation = this.playGeneration;

    instSrc.onended = () => {
      if (this.playGeneration !== generation || this.disposed) return;
      this.instSource = null;
      this.vocalsSource = null;
      this.playing = false;
      this.pausedOffset = this.duration;
      this.emitState();
      this.emitEnded();
    };

    instSrc.start(when, clampedOffset);
    vocalsSrc.start(when, clampedOffset);

    this.instSource = instSrc;
    this.vocalsSource = vocalsSrc;
    this.startedAtCtxTime = when;
    this.offsetAtStart = clampedOffset;
    this.pausedOffset = clampedOffset;
    this.playing = true;
    this.emitState();
  }

  async play(): Promise<void> {
    if (this.status !== "ready" || !this.instBuffer || !this.vocalsBuffer) {
      throw new Error("Karaoke-Stems sind noch nicht geladen.");
    }
    const ctx = this.ensureGraph();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (this.playing) return;
    const startAt = this.pausedOffset >= this.duration - 0.05 ? 0 : this.pausedOffset;
    this.startFromOffset(startAt);
  }

  pause(): void {
    if (!this.playing) return;
    this.pausedOffset = this.getCurrentTime();
    this.teardownSources();
    this.playing = false;
    this.emitState();
  }

  /**
   * Release decoded stem buffers and return cleanly to `"idle"` (e.g. when
   * switching tracks so the previous song's `"ready"` state never flashes).
   */
  unload(): void {
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.teardownSources();
    const changed =
      this.status !== "idle" ||
      this.playing ||
      this.duration !== 0 ||
      this.pausedOffset !== 0 ||
      this.instBuffer !== null ||
      this.vocalsBuffer !== null ||
      this.error !== null;
    this.playing = false;
    this.pausedOffset = 0;
    this.offsetAtStart = 0;
    this.duration = 0;
    this.instBuffer = null;
    this.vocalsBuffer = null;
    this.status = "idle";
    this.error = null;
    if (changed) {
      this.emitState();
    }
  }

  async toggle(): Promise<void> {
    if (this.playing) {
      this.pause();
    } else {
      await this.play();
    }
  }

  seek(seconds: number): void {
    if (!Number.isFinite(seconds)) {
      throw new RangeError(`Ungültige Seek-Position: ${seconds}`);
    }
    const clamped = Math.max(0, this.duration > 0 ? Math.min(this.duration, seconds) : seconds);
    if (this.playing && this.status === "ready") {
      if (this.ctx && this.ctx.state === "suspended") {
        void this.ctx
          .resume()
          .then(() => {
            if (!this.disposed && this.playing && this.status === "ready") {
              this.startFromOffset(clamped);
            }
          })
          .catch(() => undefined);
        return;
      }
      this.startFromOffset(clamped);
    } else {
      this.pausedOffset = clamped;
      this.offsetAtStart = clamped;
      this.emitState();
    }
  }

  setVocalsGain(level: number): void {
    if (!Number.isFinite(level)) {
      throw new RangeError(`Ungültiger Gesang-Pegel: ${level}`);
    }
    const clamped = Math.max(0, Math.min(1, level));
    this.vocalsLevel = clamped;
    if (this.ctx && this.vocalsGainNode) {
      this.vocalsGainNode.gain.setTargetAtTime(clamped, this.ctx.currentTime, GAIN_TIME_CONSTANT_SEC);
    }
    this.emitState();
  }

  setInstrumentalGain(level: number): void {
    if (!Number.isFinite(level)) {
      throw new RangeError(`Ungültiger Instrumental-Pegel: ${level}`);
    }
    const clamped = Math.max(0, Math.min(1, level));
    this.instrumentalLevel = clamped;
    if (this.ctx && this.instGain) {
      this.instGain.gain.setTargetAtTime(clamped, this.ctx.currentTime, GAIN_TIME_CONSTANT_SEC);
    }
    this.emitState();
  }

  /** Alias for `setInstrumentalGain` with click-free `setTargetAtTime` ramping. */
  setInstrumentalVolume(level: number): void {
    this.setInstrumentalGain(level);
  }

  setMasterVolume(level: number): void {
    if (!Number.isFinite(level)) {
      throw new RangeError(`Ungültige Lautstärke: ${level}`);
    }
    const clamped = Math.max(0, Math.min(1, level));
    this.masterVolume = clamped;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        perceptualGain(clamped),
        this.ctx.currentTime,
        GAIN_TIME_CONSTANT_SEC,
      );
    }
    this.emitState();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.teardownSources();
    this.playing = false;
    this.instBuffer = null;
    this.vocalsBuffer = null;
    this.stateListeners.clear();
    this.endedListeners.clear();

    this.instGain?.disconnect();
    this.vocalsGainNode?.disconnect();
    this.masterGain?.disconnect();
    this.instGain = null;
    this.vocalsGainNode = null;
    this.masterGain = null;

    const closing = this.ctx;
    this.ctx = null;
    if (closing && closing.state !== "closed") {
      closing.close().catch(() => undefined);
    }
  }
}
