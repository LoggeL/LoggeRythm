"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Track } from "@/types";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { formatTime } from "@/lib/format";
import { trackArtistLabel } from "@/lib/trackArtists";
import type { KaraokeScoreSnapshot } from "@/lib/karaoke/scoring";
import {
  buildSessionDiagnosticsExport,
  encodeMonoWav,
  renderMixWav,
  reviewMixGains,
  type MicHealthStatus,
  type ReviewMixMode,
  type SessionAudioRecording,
  type SessionDiagnostics,
  type SessionTelemetryFrame,
} from "@/lib/karaoke/sessionRecorder";
import {
  CheckIcon,
  CloseIcon,
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  QualityHighIcon,
  StatusIcon,
  VolumeIcon,
} from "@/components/icons";
import styles from "./karaoke.module.css";

export type ReviewPlaybackMode = ReviewMixMode;

export interface SessionReviewModalProps {
  track: Track;
  recording: SessionAudioRecording;
  telemetry: readonly SessionTelemetryFrame[];
  exportSamples: { samples: Float32Array; sampleRate: number } | null;
  buffers: { instrumental: AudioBuffer; vocals: AudioBuffer } | null;
  diagnostics: SessionDiagnostics;
  scoreSnapshot: KaraokeScoreSnapshot;
  latencyOffsetMs: number;
  headphoneMode: boolean;
  octaveTolerant: boolean;
  onApplyLatencyOffset: (offsetMs: number) => void;
  onEnableHeadphoneMode?: () => Promise<void> | void;
  onAudioExport: () => void;
  onClose: () => void;
}

type WebkitWindow = Window & { webkitAudioContext?: typeof AudioContext };

const REVIEW_MODES: readonly {
  id: ReviewPlaybackMode;
  label: string;
  hint: string;
}[] = [
  {
    id: "mic_only",
    label: "Nur dein Mikro",
    hint: "Trockene Rohaufnahme direkt vom Mikrofon – entlarvt Rauschen, Brummen, AEC-Artefakte & Übersprechen.",
  },
  {
    id: "mic_inst",
    label: "Du + Instrumental",
    hint: "Dein Live-Gesang gemischt mit dem BS-RoFormer-Instrumental.",
  },
  {
    id: "mic_orig",
    label: "Du + Original-Vocals",
    hint: "Direkter A/B-Vergleich von Timing und Tonhöhe gegen die Original-Gesangsspur.",
  },
  {
    id: "orig_only",
    label: "Nur Original-Vocals",
    hint: "Isolierte BS-RoFormer-Gesangsspur zur direkten Qualitätskontrolle.",
  },
];

const GAIN_TC_SEC = 0.015;
const START_LOOKAHEAD_SEC = 0.02;

function healthBadgeMeta(health: MicHealthStatus): { label: string; tone: "good" | "warn" | "bad" } {
  switch (health) {
    case "gut":
      return { label: "Gut", tone: "good" };
    case "leise":
      return { label: "Zu leise", tone: "warn" };
    case "verrauscht":
      return { label: "Verrauscht", tone: "bad" };
    case "uebersteuert":
      return { label: "Übersteuert", tone: "bad" };
  }
}

function slugifyFilename(input: string): string {
  const cleaned = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "aufnahme";
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function formatSignedMs(ms: number): string {
  return `${ms > 0 ? "+" : ""}${Math.round(ms)} ms`;
}

function formatSignedBias(st: number): string {
  if (Math.abs(st) < 0.15) return "Zentriert";
  return `${st > 0 ? "+" : ""}${st.toFixed(1)} st (${st > 0 ? "zu hoch" : "zu tief"})`;
}

function modeFileSuffix(mode: ReviewPlaybackMode): string {
  switch (mode) {
    case "mic_only":
      return "mikro";
    case "mic_inst":
      return "du-instrumental";
    case "mic_orig":
      return "du-original";
    case "orig_only":
      return "original-vocals";
  }
}

export default function SessionReviewModal({
  track,
  recording,
  telemetry,
  exportSamples,
  buffers,
  diagnostics,
  scoreSnapshot,
  latencyOffsetMs,
  headphoneMode,
  octaveTolerant,
  onApplyLatencyOffset,
  onEnableHeadphoneMode,
  onAudioExport,
  onClose,
}: SessionReviewModalProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, cardRef, onClose);

  const totalDuration = Math.max(
    buffers ? Math.min(buffers.instrumental.duration, buffers.vocals.duration) : 0,
    recording.lastRecordedSec,
    1,
  );
  const initialStartPos = Math.max(
    0,
    Math.min(totalDuration - 0.5, Math.floor((recording.firstRecordedSec - 0.35) * 10) / 10),
  );

  const [mode, setMode] = useState<ReviewPlaybackMode>("mic_inst");
  const [vocalVol, setVocalVol] = useState(1.0);
  const [playing, setPlaying] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);

  // Dedicated review Web Audio engine refs
  const ctxRef = useRef<AudioContext | null>(null);
  const micBufRef = useRef<AudioBuffer | null>(null);
  const micGainRef = useRef<GainNode | null>(null);
  const instGainRef = useRef<GainNode | null>(null);
  const origGainRef = useRef<GainNode | null>(null);
  const sourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const playGenRef = useRef(0);
  const playingRef = useRef(false);
  const startedAtCtxRef = useRef(0);
  const offsetAtStartRef = useRef(initialStartPos);
  const pausedOffsetRef = useRef(initialStartPos);
  const modeRef = useRef(mode);
  const vocalVolRef = useRef(vocalVol);
  const latencyRef = useRef(latencyOffsetMs);

  // Imperative scrubber DOM refs (zero 60fps React re-renders)
  const elapsedRef = useRef<HTMLSpanElement>(null);
  const scrubberFillRef = useRef<HTMLDivElement>(null);
  const scrubberInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    vocalVolRef.current = vocalVol;
  }, [vocalVol]);
  useEffect(() => {
    latencyRef.current = latencyOffsetMs;
  }, [latencyOffsetMs]);

  const stopSources = useCallback(() => {
    playGenRef.current += 1;
    const active = sourcesRef.current;
    sourcesRef.current = [];
    for (const src of active) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Ignore already-stopped source.
      }
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }
  }, []);

  const getCurrentPos = useCallback((): number => {
    if (!playingRef.current || !ctxRef.current) {
      return pausedOffsetRef.current;
    }
    const elapsed = Math.max(0, ctxRef.current.currentTime - startedAtCtxRef.current);
    return Math.max(0, Math.min(totalDuration, offsetAtStartRef.current + elapsed));
  }, [totalDuration]);

  const ensureReviewGraph = useCallback((): AudioContext => {
    if (!ctxRef.current) {
      const Ctor = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
      if (!Ctor) {
        throw new Error("Web Audio API ist in diesem Browser nicht verfügbar.");
      }
      const ctx = new Ctor();
      const micGain = ctx.createGain();
      const instGain = ctx.createGain();
      const origGain = ctx.createGain();
      const gains = reviewMixGains(modeRef.current, vocalVolRef.current);
      micGain.gain.value = gains.mic;
      instGain.gain.value = gains.inst;
      origGain.gain.value = gains.orig;
      micGain.connect(ctx.destination);
      instGain.connect(ctx.destination);
      origGain.connect(ctx.destination);

      const micBuffer = ctx.createBuffer(1, recording.samples.length, recording.sampleRate);
      const copy = new Float32Array(recording.samples.length);
      copy.set(recording.samples);
      micBuffer.copyToChannel(copy, 0);

      ctxRef.current = ctx;
      micGainRef.current = micGain;
      instGainRef.current = instGain;
      origGainRef.current = origGain;
      micBufRef.current = micBuffer;
    }
    return ctxRef.current;
  }, [recording]);

  const startAtOffset = useCallback(
    (posSec: number, offsetMsOverride?: number) => {
      const ctx = ensureReviewGraph();
      const micGain = micGainRef.current;
      const instGain = instGainRef.current;
      const origGain = origGainRef.current;
      const micBuf = micBufRef.current;
      if (!micGain || !instGain || !origGain || !micBuf) return;

      stopSources();

      const clampedPos =
        posSec >= totalDuration - 0.05 ? initialStartPos : Math.max(0, posSec);
      const when = ctx.currentTime + START_LOOKAHEAD_SEC;
      const gen = playGenRef.current;
      const spawned: AudioBufferSourceNode[] = [];

      // Synchronized mic track shifted by latencyOffsetMs so sung take aligns to stems.
      const offsetSec = (offsetMsOverride ?? latencyRef.current) / 1000;
      const micOffset = clampedPos + offsetSec;
      if (micOffset < micBuf.duration - 0.01) {
        const micSrc = ctx.createBufferSource();
        micSrc.buffer = micBuf;
        micSrc.connect(micGain);
        if (micOffset >= 0) {
          micSrc.start(when, micOffset);
        } else {
          micSrc.start(when - micOffset, 0);
        }
        spawned.push(micSrc);
      }

      if (buffers) {
        if (clampedPos < buffers.instrumental.duration - 0.01) {
          const instSrc = ctx.createBufferSource();
          instSrc.buffer = buffers.instrumental;
          instSrc.connect(instGain);
          instSrc.start(when, clampedPos);
          spawned.push(instSrc);
        }
        if (clampedPos < buffers.vocals.duration - 0.01) {
          const origSrc = ctx.createBufferSource();
          origSrc.buffer = buffers.vocals;
          origSrc.connect(origGain);
          origSrc.start(when, clampedPos);
          spawned.push(origSrc);
        }
      }

      const endAnchor = spawned[spawned.length - 1];
      if (endAnchor) {
        endAnchor.onended = () => {
          if (playGenRef.current !== gen) return;
          sourcesRef.current = [];
          playingRef.current = false;
          pausedOffsetRef.current = initialStartPos;
          setPlaying(false);
        };
      }

      sourcesRef.current = spawned;
      startedAtCtxRef.current = when;
      offsetAtStartRef.current = clampedPos;
      pausedOffsetRef.current = clampedPos;
      playingRef.current = true;
      setPlaying(true);
    },
    [buffers, ensureReviewGraph, initialStartPos, stopSources, totalDuration],
  );

  // Smoothly ramp A/B mix gains whenever mode or vocal volume changes.
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx || !micGainRef.current || !instGainRef.current || !origGainRef.current) return;
    const gains = reviewMixGains(mode, vocalVol);
    const now = ctx.currentTime;
    micGainRef.current.gain.setTargetAtTime(gains.mic, now, GAIN_TC_SEC);
    instGainRef.current.gain.setTargetAtTime(gains.inst, now, GAIN_TC_SEC);
    origGainRef.current.gain.setTargetAtTime(gains.orig, now, GAIN_TC_SEC);
  }, [mode, vocalVol]);

  // Update scrubber imperatively while playing (and once on mount for initialStartPos).
  useEffect(() => {
    const paintPos = (pos: number) => {
      const ratio = totalDuration > 0 ? Math.max(0, Math.min(1, pos / totalDuration)) : 0;
      if (scrubberFillRef.current) {
        scrubberFillRef.current.style.transform = `scaleX(${ratio.toFixed(5)})`;
      }
      if (scrubberInputRef.current && document.activeElement !== scrubberInputRef.current) {
        scrubberInputRef.current.value = String(pos);
      }
      if (elapsedRef.current) {
        elapsedRef.current.textContent = formatTime(pos);
      }
    };

    paintPos(getCurrentPos());
    if (!playing) return;

    let rafId = 0;
    const loop = () => {
      paintPos(getCurrentPos());
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, getCurrentPos, totalDuration]);

  // Clean up dedicated AudioContext on close/unmount.
  useEffect(() => {
    return () => {
      stopSources();
      playingRef.current = false;
      micGainRef.current?.disconnect();
      instGainRef.current?.disconnect();
      origGainRef.current?.disconnect();
      micGainRef.current = null;
      instGainRef.current = null;
      origGainRef.current = null;
      micBufRef.current = null;
      const closing = ctxRef.current;
      ctxRef.current = null;
      if (closing && closing.state !== "closed") {
        closing.close().catch(() => undefined);
      }
    };
  }, [stopSources]);

  const handleTogglePlay = useCallback(async () => {
    setAudioError(null);
    if (playingRef.current) {
      pausedOffsetRef.current = getCurrentPos();
      stopSources();
      playingRef.current = false;
      setPlaying(false);
      return;
    }
    try {
      const ctx = ensureReviewGraph();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      startAtOffset(pausedOffsetRef.current);
    } catch (cause) {
      playingRef.current = false;
      setPlaying(false);
      setAudioError(
        cause instanceof Error ? cause.message : "Wiedergabe der Aufnahme fehlgeschlagen.",
      );
    }
  }, [ensureReviewGraph, getCurrentPos, startAtOffset, stopSources]);

  const handleSeek = useCallback(
    (seconds: number) => {
      const clamped = Math.max(0, Math.min(totalDuration, seconds));
      pausedOffsetRef.current = clamped;
      offsetAtStartRef.current = clamped;
      if (scrubberFillRef.current) {
        const ratio = totalDuration > 0 ? clamped / totalDuration : 0;
        scrubberFillRef.current.style.transform = `scaleX(${ratio.toFixed(5)})`;
      }
      if (elapsedRef.current) {
        elapsedRef.current.textContent = formatTime(clamped);
      }
      if (playingRef.current) {
        startAtOffset(clamped);
      }
    },
    [startAtOffset, totalDuration],
  );

  const recommendedOffsetMs = Math.max(-300, Math.min(300, Math.round(diagnostics.estimatedOffsetMs / 5) * 5));
  const canApplyOffset = diagnostics.offsetConfidence >= 0.35;
  const offsetAlreadyApplied = canApplyOffset && Math.abs(latencyOffsetMs - recommendedOffsetMs) <= 2;

  const handleApplyOffset = useCallback(() => {
    if (!canApplyOffset) return;
    onApplyLatencyOffset(recommendedOffsetMs);
    if (playingRef.current) {
      startAtOffset(getCurrentPos(), recommendedOffsetMs);
    }
  }, [canApplyOffset, getCurrentPos, onApplyLatencyOffset, recommendedOffsetMs, startAtOffset]);

  const handleDownloadWav = useCallback(() => {
    const source = exportSamples ?? {
      samples: recording.samples,
      sampleRate: recording.sampleRate,
    };
    const wav = encodeMonoWav(source.samples, source.sampleRate);
    triggerDownload(wav, `karaoke-${slugifyFilename(track.title)}-mikrofon.wav`);
    onAudioExport();
  }, [exportSamples, recording, track.title, onAudioExport]);

  const handleDownloadMixWav = useCallback(() => {
    const endSec = Math.min(totalDuration, recording.lastRecordedSec + 0.5);
    const wav = renderMixWav(mode, recording.samples, recording.sampleRate, buffers, {
      latencyOffsetMs,
      vocalGain: vocalVol,
      startSec: 0,
      endSec,
    });
    triggerDownload(
      wav,
      `karaoke-${slugifyFilename(track.title)}-mix-${modeFileSuffix(mode)}.wav`,
    );
    if (mode !== "orig_only") onAudioExport();
  }, [buffers, latencyOffsetMs, mode, recording, totalDuration, track.title, vocalVol, onAudioExport]);

  const handleDownloadJson = useCallback(() => {
    const report = buildSessionDiagnosticsExport({
      trackId: String(track.id),
      title: track.title,
      artist: trackArtistLabel(track),
      recording,
      totalDurationSec: totalDuration,
      headphoneMode,
      latencyOffsetMs,
      octaveTolerant,
      scoreSnapshot,
      diagnostics,
      telemetry,
    });
    const blob = new Blob([JSON.stringify(report, null, 2)], {
      type: "application/json",
    });
    triggerDownload(blob, `karaoke-${slugifyFilename(track.title)}-diagnose.json`);
  }, [
    diagnostics,
    headphoneMode,
    latencyOffsetMs,
    octaveTolerant,
    recording,
    scoreSnapshot,
    telemetry,
    totalDuration,
    track,
  ]);

  const healthMeta = healthBadgeMeta(diagnostics.micHealth);
  const activeModeMeta = REVIEW_MODES.find((m) => m.id === mode) ?? REVIEW_MODES[0];
  const recordedStartPct = Math.max(0, Math.min(100, (recording.firstRecordedSec / totalDuration) * 100));
  const recordedWidthPct = Math.max(
    1,
    Math.min(100 - recordedStartPct, ((recording.lastRecordedSec - recording.firstRecordedSec) / totalDuration) * 100),
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Aufnahme & Akustik-Diagnose"
      className={styles.reviewOverlay}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={cardRef} className={styles.reviewCard}>
        {/* Header */}
        <div className={styles.reviewHeader}>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className={styles.betaBadge}>
                <StatusIcon width={12} height={12} />
                Aufnahme &amp; Diagnose
              </span>
              <span className={styles.metaPill}>
                {recording.recordedSec.toFixed(1)} s aufgenommen · {Math.round(recording.sampleRate / 100) / 10} kHz
              </span>
              <span className={styles.metaPill}>
                <QualityHighIcon width={11} height={11} aria-hidden="true" />
                {headphoneMode ? "Kopfhörer-Modus (AEC aus)" : "Lautsprecher-Modus (AEC an)"}
              </span>
            </div>
            <h2 className="font-display mt-1.5 truncate text-lg font-extrabold tracking-tight text-foreground">
              {track.title} <span className="font-normal text-muted">· {trackArtistLabel(track)}</span>
            </h2>
          </div>

          <button
            data-dialog-autofocus
            type="button"
            onClick={onClose}
            aria-label="Diagnose schließen"
            className={styles.drawerIconBtn}
          >
            <CloseIcon width={16} height={16} />
          </button>
        </div>

        {/* Synchronized 4-Mode A/B Player */}
        <section className={styles.reviewPlayerBox} aria-label="Synchronisierter A/B-Wiedergabe-Player">
          <div className={styles.reviewModeGrid} role="radiogroup" aria-label="Abhörmodus">
            {REVIEW_MODES.map((item) => {
              const disabled = !buffers && item.id !== "mic_only";
              const active = mode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={disabled}
                  onClick={() => setMode(item.id)}
                  className={styles.reviewModeBtn}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <p className="text-xs leading-relaxed text-muted">{activeModeMeta.hint}</p>

          {audioError && (
            <div role="alert" className={styles.inlineAlert}>
              <span>{audioError}</span>
            </div>
          )}

          <div className={styles.reviewTransportRow}>
            <button
              type="button"
              onClick={() => void handleTogglePlay()}
              aria-label={playing ? "Aufnahme pausieren" : "Aufnahme abspielen"}
              className={styles.playBtn}
            >
              {playing ? <PauseIcon width={19} height={19} /> : <PlayIcon width={19} height={19} />}
            </button>

            <div className="min-w-0 flex-1">
              <div className={styles.timelineRow}>
                <span ref={elapsedRef} className={styles.timeReadout}>
                  {formatTime(initialStartPos)}
                </span>
                <div className={styles.scrubberWrap}>
                  <div className={styles.scrubberTrack}>
                    <div
                      className={styles.reviewRecordedRange}
                      style={{ left: `${recordedStartPct}%`, width: `${recordedWidthPct}%` }}
                      title="Aufgenommener Bereich"
                    />
                    <div ref={scrubberFillRef} className={styles.scrubberFill} />
                  </div>
                  <input
                    ref={scrubberInputRef}
                    type="range"
                    min={0}
                    max={totalDuration}
                    step={0.05}
                    defaultValue={initialStartPos}
                    aria-label="Aufnahme-Position"
                    onChange={(e) => handleSeek(Number(e.target.value))}
                    className={styles.scrubberInput}
                  />
                </div>
                <span className={`${styles.timeReadout} ${styles.timeReadoutRight}`}>
                  {formatTime(totalDuration)}
                </span>
              </div>
            </div>

            <div className={styles.sliderBlock}>
              <VolumeIcon width={15} height={15} className="text-muted" aria-hidden="true" />
              <label htmlFor="review-vocal-vol" className={styles.sliderLabel}>
                Deine Stimme
              </label>
              <input
                id="review-vocal-vol"
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={vocalVol}
                onChange={(e) => setVocalVol(Number(e.target.value))}
                className="w-20 sm:w-24"
              />
              <span className={styles.sliderPct}>{Math.round(vocalVol * 100)}%</span>
            </div>
          </div>
        </section>

        {/* Prominent AEC / OS Voice-Isolation Gate-Cliff Warning */}
        {diagnostics.gateCliffWarning && (
          <div role="alert" className={styles.gateCliffBanner}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="font-mono text-xs font-extrabold uppercase tracking-[0.1em] text-danger">
                  Audio-Gate / AEC-Aussetzer erkannt ({diagnostics.gateCliffCount} Abbrüche ·{" "}
                  {diagnostics.gateCliffsPerMinute.toFixed(1)}/Min)
                </p>
                <p className="mt-1 text-xs leading-relaxed text-foreground/90">
                  Plötzliche digitale Stummschaltungen schneiden gehaltene Töne mitten im Gesang ab
                  und erzeugen falsche Oktavsprünge (+12/+19 Halbtöne).
                </p>
              </div>
              {!headphoneMode && onEnableHeadphoneMode ? (
                <button
                  type="button"
                  onClick={() => void onEnableHeadphoneMode()}
                  className={styles.gateCliffActionBtn}
                >
                  <QualityHighIcon width={14} height={14} aria-hidden="true" />
                  Kopfhörer-Modus aktivieren
                </button>
              ) : headphoneMode ? (
                <span className={styles.diagBadge} data-tone="good">
                  <CheckIcon width={12} height={12} className="mr-1" />
                  Kopfhörer-Modus aktiv
                </span>
              ) : null}
            </div>
            <ul className="mt-2 flex flex-col gap-1 text-[11.5px] leading-relaxed text-muted">
              <li>
                <strong className="text-foreground">macOS Menüleiste:</strong> Oranges Mikrofon-Symbol
                oben rechts öffnen und Mikrofonmodus auf{" "}
                <strong className="text-foreground">„Standard“</strong> (nicht{" "}
                <em>„Stimmisolation“</em>) stellen.
              </li>
              <li>
                <strong className="text-foreground">Headset / System:</strong> KI-Rauschunterdrückung
                oder automatisches Noise-Gate in der Headset-Software bzw. im Betriebssystem
                deaktivieren.
              </li>
            </ul>
          </div>
        )}

        {/* 3 Diagnostic Cards */}
        <div className={styles.diagGrid}>
          {/* Card 1: Microphone Quality */}
          <article className={styles.diagCard}>
            <div className="flex items-center justify-between gap-2">
              <h3 className={styles.popoverTitle}>Mikrofon-Qualität</h3>
              <span className={styles.diagBadge} data-tone={healthMeta.tone}>
                {healthMeta.label}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-foreground/90">{diagnostics.micSummary}</p>
            <dl className={styles.diagMetrics}>
              <div>
                <dt>Peak</dt>
                <dd>{diagnostics.peakDbfs.toFixed(1)} dBFS</dd>
              </div>
              <div>
                <dt>Stimm-Pegel</dt>
                <dd>{diagnostics.rmsDbfs.toFixed(1)} dBFS</dd>
              </div>
              <div>
                <dt>Rauschabstand</dt>
                <dd>{diagnostics.snrDb.toFixed(1)} dB</dd>
              </div>
              <div>
                <dt>Clipping</dt>
                <dd style={diagnostics.clippingPercent >= 0.25 ? { color: "#ff7a6b" } : undefined}>
                  {diagnostics.clippingPercent.toFixed(2)}%
                </dd>
              </div>
            </dl>
          </article>

          {/* Card 2: Pitch Stability */}
          <article className={styles.diagCard}>
            <div className="flex items-center justify-between gap-2">
              <h3 className={styles.popoverTitle}>Pitch-Stabilität</h3>
              <span className={styles.diagBadge} data-tone={diagnostics.largeJumpCount <= 4 ? "good" : diagnostics.largeJumpCount <= 10 ? "warn" : "bad"}>
                {scoreSnapshot.score.toLocaleString("de-DE")} Pkt · {Math.round(scoreSnapshot.accuracy * 100)}%
              </span>
            </div>
            <dl className={styles.diagMetrics}>
              <div>
                <dt>Median-Drift</dt>
                <dd>{diagnostics.medianJumpSt.toFixed(2)} st</dd>
              </div>
              <div>
                <dt>Sprünge &gt;7 st</dt>
                <dd style={diagnostics.largeJumpCount >= 8 ? { color: "#ff7a6b" } : undefined}>
                  {diagnostics.largeJumpCount}
                </dd>
              </div>
              <div>
                <dt>Tonhöhen-Versatz</dt>
                <dd>{formatSignedBias(diagnostics.meanSignedErrorSt)}</dd>
              </div>
              <div>
                <dt>Oktav-Spanne</dt>
                <dd>{diagnostics.octaveSpread.toFixed(2)} Okt.</dd>
              </div>
              {scoreSnapshot.totalRapNotes > 0 && (
                <>
                  <div>
                    <dt>Gesang (Melodie)</dt>
                    <dd>
                      {scoreSnapshot.melodicNotesHit}/{scoreSnapshot.totalMelodicNotes} (
                      {Math.round(scoreSnapshot.melodicAccuracy * 100)}%)
                    </dd>
                  </div>
                  <div>
                    <dt>Rap (Rhythmus)</dt>
                    <dd style={{ color: "#7dd3fc" }}>
                      {scoreSnapshot.rapNotesHit}/{scoreSnapshot.totalRapNotes} (
                      {Math.round(scoreSnapshot.rapAccuracy * 100)}%)
                    </dd>
                  </div>
                </>
              )}
            </dl>
          </article>

          {/* Card 3: Latency / Timing Offset */}
          <article className={styles.diagCard}>
            <div className="flex items-center justify-between gap-2">
              <h3 className={styles.popoverTitle}>Geschätzte Latenz</h3>
              <span
                className={styles.diagBadge}
                data-tone={diagnostics.offsetConfidence >= 0.5 ? "good" : diagnostics.offsetConfidence >= 0.35 ? "warn" : "bad"}
              >
                Konfidenz {Math.round(diagnostics.offsetConfidence * 100)}%
              </span>
            </div>
            <dl className={styles.diagMetrics}>
              <div>
                <dt>Aktuell</dt>
                <dd>{formatSignedMs(latencyOffsetMs)}</dd>
              </div>
              <div>
                <dt>Geschätzt</dt>
                <dd className="text-accent">
                  {canApplyOffset ? formatSignedMs(recommendedOffsetMs) : "—"}
                </dd>
              </div>
            </dl>

            {canApplyOffset ? (
              <button
                type="button"
                onClick={handleApplyOffset}
                disabled={offsetAlreadyApplied}
                className={offsetAlreadyApplied ? styles.diagAppliedBtn : styles.diagApplyBtn}
              >
                {offsetAlreadyApplied ? (
                  <>
                    <CheckIcon width={14} height={14} />
                    Offset ({formatSignedMs(recommendedOffsetMs)}) aktiv
                  </>
                ) : (
                  <>Latenz-Offset ({formatSignedMs(recommendedOffsetMs)}) übernehmen</>
                )}
              </button>
            ) : (
              <p className="text-[11px] leading-relaxed text-muted">
                Für eine verlässliche Latenz-Schätzung bitte mindestens 1–2 Zeilen hörbar im Takt singen.
              </p>
            )}
          </article>
        </div>

        {/* Recommendations */}
        {diagnostics.recommendations.length > 0 && (
          <div className={styles.diagTips}>
            <span className={styles.popoverTitle}>Empfehlungen</span>
            <ul className="mt-1.5 flex flex-col gap-1 text-xs leading-relaxed text-foreground/90">
              {diagnostics.recommendations.map((tip) => (
                <li key={tip} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  <span>{tip}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Footer Actions: WAV + Mix WAV + JSON Downloads & Close */}
        <div className={styles.reviewFooter}>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadWav}
              className="action-secondary min-h-9 gap-1.5 px-3.5 text-xs"
            >
              <DownloadIcon width={14} height={14} />
              Mikrofon (.wav)
            </button>
            <button
              type="button"
              onClick={handleDownloadMixWav}
              disabled={!buffers && mode !== "mic_only"}
              title={`Exportiert den aktuellen A/B-Mix (${activeModeMeta.label}) mit Latenz-Ausgleich als Stereo-WAV`}
              className="action-secondary min-h-9 gap-1.5 px-3.5 text-xs"
            >
              <DownloadIcon width={14} height={14} />
              Mix (.wav)
            </button>
            <button
              type="button"
              onClick={handleDownloadJson}
              className="action-secondary min-h-9 gap-1.5 px-3.5 text-xs"
            >
              <DownloadIcon width={14} height={14} />
              Diagnose (.json)
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="action-secondary min-h-9 px-4 text-xs"
          >
            Schließen
          </button>
        </div>
      </div>
    </div>
  );
}
