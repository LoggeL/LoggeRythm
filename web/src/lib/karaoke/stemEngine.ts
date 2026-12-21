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
type PlaybackRange = { start: number; end: number };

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

/** The `detail` a JSON error response names, or null when there is none to show. */
function serverDetail(body: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null; // Not JSON, e.g. a proxy page: the caller has logged the full body.
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { detail, message } = parsed as { detail?: unknown; message?: unknown };
  return [detail, message].find((value): value is string => typeof value === "string" && value.trim() !== "") ?? null;
}

/** Downloads one track. Messages name `track` for the listener; status and body go to the log. */
async function fetchTrack(url: string, track: string, signal: AbortSignal): Promise<ArrayBuffer> {
  let response: Response;
  let body: string;
  try {
    response = await fetch(url, { credentials: "include", signal });
    if (response.ok) {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > 0) return buffer;
      throw new Error("Die Datei ist leer.");
    }
    body = await response.text();
  } catch (cause) {
    if (signal.aborted) throw cause;
    const reason = cause instanceof TypeError ? "Die Verbindung zum Server ist abgebrochen." : cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Die ${track} konnte nicht geladen werden: ${reason}`, { cause });
  }
  console.error(`[karaoke] ${track}: HTTP ${response.status} ${url}`, body.slice(0, 500));
  throw new Error(`Die ${track} konnte nicht geladen werden: ${serverDetail(body) ?? `Der Server meldet Fehler ${response.status}.`}`);
}

async function decodeTrack(ctx: AudioContext, data: ArrayBuffer, track: string): Promise<AudioBuffer> {
  let buffer: AudioBuffer;
  try {
    buffer = await ctx.decodeAudioData(data);
  } catch (cause) {
    throw new Error(`Die ${track} ist beschädigt oder dieser Browser kann sie nicht abspielen.`, { cause });
  }
  if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) throw new Error(`Die ${track} enthält keinen Ton.`);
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
  private playbackRange: PlaybackRange | null = null;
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

  private teardownSources(stop = true): void {
    this.playGeneration += 1;
    const sources = [this.instSource, this.vocalsSource];
    this.instSource = null;
    this.vocalsSource = null;
    for (const src of sources) {
      if (!src) continue;
      src.onended = null;
      // Only successfully started sources are retained. stop() is valid after start().
      if (stop) src.stop();
      src.disconnect();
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

  /** Select a practice phrase while paused. All positions remain in absolute song seconds. */
  setPlaybackRange(range: PlaybackRange | null): void {
    if (this.disposed || this.status !== "ready" || this.playing) {
      throw new Error("Der Übungsabschnitt kann nur geändert werden, wenn der Song geladen und pausiert ist.");
    }
    if (range !== null) {
      const { start, end } = range;
      if (
        !Number.isFinite(start) || !Number.isFinite(end) ||
        start < 0 || start >= end || end > this.duration
      ) {
        throw new RangeError(`Ungültiger Übungsabschnitt ${start} bis ${end} s bei ${this.duration} s Titellänge.`);
      }
      this.playbackRange = { start, end };
      this.pausedOffset = start;
    } else {
      this.playbackRange = null;
    }
    this.playGeneration += 1;
    this.emitState();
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
      return Math.min(this.playbackRange?.end ?? this.duration, pos);
    }
    return Math.max(0, pos);
  }

  async load(instrumentalUrl: string, vocalsUrl: string): Promise<void> {
    if (this.disposed) throw new Error("KaraokeStemEngine wurde bereits beendet.");
    this.loadAbort?.abort();
    const controller = new AbortController();
    this.loadAbort = controller;

    this.teardownSources();
    this.playbackRange = null;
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
        fetchTrack(instrumentalUrl, "Instrumentalspur", controller.signal),
        fetchTrack(vocalsUrl, "Gesangsspur", controller.signal),
      ]);
      if (controller.signal.aborted || this.disposed) return;

      const [instBuf, vocalsBuf] = await Promise.all([
        decodeTrack(ctx, instRaw, "Instrumentalspur"),
        decodeTrack(ctx, vocalsRaw, "Gesangsspur"),
      ]);
      if (controller.signal.aborted || this.disposed) return;

      this.instBuffer = instBuf;
      this.vocalsBuffer = vocalsBuf;
      this.duration = Math.min(instBuf.duration, vocalsBuf.duration);
      this.status = "ready";
      this.error = null;
      this.emitState();
    } catch (cause) {
      if (controller.signal.aborted || this.disposed) return;
      console.error("[karaoke] loading the instrumental and vocal tracks failed", cause);
      const message = cause instanceof Error ? cause.message : String(cause);
      this.status = "error";
      this.error = message;
      this.playing = false;
      this.emitState();
      throw new Error(message, { cause });
    }
  }

  private finishPlayback(endSec: number): void {
    this.teardownSources(false);
    this.playing = false;
    this.pausedOffset = endSec;
    this.emitState();
    this.emitEnded();
  }

  private startFromOffset(offsetSec: number): void {
    if (!this.instBuffer || !this.vocalsBuffer || !this.ctx || !this.instGain || !this.vocalsGainNode) {
      throw new Error("Instrumental- und Gesangsspur sind noch nicht bereit.");
    }
    this.teardownSources();

    const end = this.playbackRange?.end ?? this.duration;
    if (this.playbackRange && offsetSec >= end) {
      this.finishPlayback(end);
      return;
    }
    const offset = !this.playbackRange && offsetSec >= end - 0.01 ? 0 : offsetSec;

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
      this.finishPlayback(end);
    };

    // Both endpoints are scheduled on the audio clock. A throttled animation frame
    // or a late onended event must never let the next phrase bleed into this one.
    const duration = end - offset;
    try {
      instSrc.start(when, offset, duration);
      this.instSource = instSrc;
      vocalsSrc.start(when, offset, duration);
      this.vocalsSource = vocalsSrc;
    } catch (cause) {
      if (!this.instSource) instSrc.disconnect();
      vocalsSrc.disconnect();
      this.teardownSources();
      this.playing = false;
      this.pausedOffset = offset;
      this.emitState();
      throw new Error("Instrumental- und Gesangsspur konnten nicht gemeinsam gestartet werden.", { cause });
    }

    this.startedAtCtxTime = when;
    this.offsetAtStart = offset;
    this.pausedOffset = offset;
    this.playing = true;
    this.emitState();
  }

  async play(): Promise<void> {
    if (this.status !== "ready" || !this.instBuffer || !this.vocalsBuffer) {
      throw new Error("Instrumental- und Gesangsspur sind noch nicht geladen.");
    }
    const ctx = this.ensureGraph();
    if (ctx.state === "suspended") {
      const generation = this.playGeneration;
      try {
        await ctx.resume();
      } catch (cause) {
        if (generation !== this.playGeneration) return;
        throw new Error("Die Karaoke-Audioausgabe konnte nicht fortgesetzt werden.", { cause });
      }
      if (generation !== this.playGeneration) return;
    }
    if (this.playing) return;
    // Keep the full-song replay tolerance out of short practice phrases.
    const replayAt = this.playbackRange?.end ?? this.duration - 0.05;
    const beginning = this.playbackRange?.start ?? 0;
    this.startFromOffset(this.pausedOffset >= replayAt ? beginning : this.pausedOffset);
  }

  pause(): void {
    if (!this.playing) {
      // An in-flight AudioContext.resume() has not created sources yet.
      this.playGeneration += 1;
      return;
    }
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
    this.playbackRange = null;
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
    const range = this.playbackRange;
    const clamped = range
      ? Math.max(range.start, Math.min(range.end, seconds))
      : Math.max(0, this.duration > 0 ? Math.min(this.duration, seconds) : seconds);
    if (this.playing && this.status === "ready") {
      this.startFromOffset(clamped);
      if (this.playing && this.ctx?.state === "suspended") {
        const generation = this.playGeneration;
        void this.ctx.resume().catch((cause: unknown) => {
          if (generation !== this.playGeneration) return;
          this.teardownSources();
          this.playing = false;
          this.status = "error";
          this.error = `Karaoke-Audioausgabe nach dem Spulen fehlgeschlagen: ${cause instanceof Error ? cause.message : String(cause)}`;
          this.emitState();
        });
      }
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
      closing.close().catch((error) => {
        console.error("[karaoke] failed to close AudioContext", error);
      });
    }
  }
}
