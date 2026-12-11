"use client";

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import Modal from "@/components/Modal";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { practiceSelection, timedPhrases, type PracticeRange } from "@/lib/karaoke/practice";
import { PracticeSession, type PracticeView } from "@/lib/karaoke/practiceSession";
import { PracticePicker, PracticeStrip, PracticeCountdown } from "./PracticeTools";
import PhraseFeedback from "./PhraseFeedback";
import type { KaraokeStage as KaraokePipelineStage, Track } from "@/types";
import { api } from "@/lib/api";
import { usePlayerStore } from "@/store/player";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import { toast } from "@/store/toast";
import { useKaraoke } from "@/hooks/useKaraoke";
import { KaraokeStemEngine, type StemEngineState } from "@/lib/karaoke/stemEngine";
import {
  MicPitchTracker,
  type CalibrationSelfCheckResult,
} from "@/lib/karaoke/micPitch";
import {
  KaraokeScorer,
  formatPitchNotePill,
  type KaraokeScoreSnapshot,
} from "@/lib/karaoke/scoring";
import {
  KaraokeSessionRecorder,
  analyzeSessionRecording,
  type SessionAudioRecording,
  type SessionDiagnostics,
  type SessionTelemetryFrame,
} from "@/lib/karaoke/sessionRecorder";
import { formatTime } from "@/lib/format";
import { trackArtistLabel } from "@/lib/trackArtists";
import Cover from "@/components/ui/Cover";
import {
  CheckIcon,
  CloseIcon,
  LyricsIcon,
  RepeatIcon,
  MicrophoneIcon,
  MicrophoneOffIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  QualityHighIcon,
  QueueIcon,
  RefreshIcon,
  SlidersIcon,
  SparklesIcon,
  SpinnerIcon,
  StatusIcon,
  VolumeIcon,
} from "@/components/icons";
import PitchHighway, { type PitchHighwayHandle } from "./PitchHighway";
import KaraokeLyrics, { type KaraokeLyricsHandle } from "./KaraokeLyrics";
import KaraokeQueueDrawer from "./KaraokeQueueDrawer";
import SessionReviewModal from "./SessionReviewModal";
import styles from "./karaoke.module.css";

const PIPELINE_STEPS = [
  { key: "downloading", label: "Audio laden" },
  { key: "separating", label: "Stems trennen" },
  { key: "transcribing", label: "Lyrics ausrichten" },
  { key: "encoding", label: "Tonhöhen & Encoding" },
] as const;

const VOCAL_PRESETS = [
  { label: "Rein 0%", vocals: 0, instrumental: 1, solo: false },
  { label: "Hilfe 25%", vocals: 0.25, instrumental: 1, solo: false },
  { label: "Original 100%", vocals: 1, instrumental: 1, solo: false },
  { label: "Nur Vocals", vocals: 1, instrumental: 0, solo: true },
] as const;

const STORAGE_HEADPHONE_MODE = "loggerythm:karaoke:headphoneMode";
const STORAGE_LATENCY_OFFSET = "loggerythm:karaoke:latencyOffsetMs";
const STORAGE_OCTAVE_TOLERANT = "loggerythm:karaoke:octaveTolerant";
const STORAGE_RECORDING_ENABLED = "loggerythm:karaoke:recordingEnabled";
const MIN_RECORDING_FOR_REVIEW_SEC = 1.0;

function readStoredBool(key: string, initial: boolean): boolean {
  if (typeof window === "undefined") return initial;
  const raw = window.localStorage.getItem(key);
  if (raw === null) return initial;
  if (raw === "true" || raw === "false") return raw === "true";
  throw new Error(`Ungültiger Wert für Karaoke-Einstellung ${key}.`);
}

function readStoredLatency(initial: number): number {
  if (typeof window === "undefined") return initial;
  const raw = window.localStorage.getItem(STORAGE_LATENCY_OFFSET);
  if (raw === null) return initial;
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value) || Math.abs(value) > 300) {
    throw new Error("Ungültige gespeicherte Mikrofonlatenz.");
  }
  return Math.round(value);
}

function writeStoredValue(key: string, value: string): void {
  window.localStorage.setItem(key, value);
}

interface ReviewModalState {
  trackId: string;
  recording: SessionAudioRecording;
  telemetry: readonly SessionTelemetryFrame[];
  exportSamples: { samples: Float32Array; sampleRate: number } | null;
  buffers: { instrumental: AudioBuffer; vocals: AudioBuffer } | null;
  diagnostics: SessionDiagnostics;
  scoreSnapshot: KaraokeScoreSnapshot;
}

function stepIndexForStage(stage: KaraokePipelineStage): number {
  switch (stage) {
    case "downloading":
      return 0;
    case "separating":
      return 1;
    case "transcribing":
      return 2;
    case "extracting_pitch":
    case "encoding":
      return 3;
    case "ready":
      return 4;
    default:
      return -1;
  }
}

function formatEta(etaSec: number | null): string | null {
  if (etaSec === null || !Number.isFinite(etaSec) || etaSec < 0) return null;
  if (etaSec < 1) return "gleich fertig";
  return `ca. ${formatTime(Math.ceil(etaSec))} verbleibend`;
}

function lyricsQualityLabel(
  source: string | null,
  wordAlignment?: { aligned_lines: number; text_lines: number } | null,
): string {
  const base =
    source === "karaoke-ref-aligned" || source?.includes("ref")
      ? "Vocal-Alignment"
      : source
        ? "Vocal-ASR"
        : "Songtext";
  if (wordAlignment && wordAlignment.text_lines > 0) {
    return `${base} · ${wordAlignment.aligned_lines}/${wordAlignment.text_lines} Zeilen`;
  }
  return base;
}

const INITIAL_ENGINE_STATE: StemEngineState = {
  status: "idle",
  playing: false,
  duration: 0,
  vocalsGain: 0.25,
  instrumentalGain: 1,
  masterVolume: 0.85,
  error: null,
};

const MIC_STALE_MS = 180;
const INTERACTIVE_SELECTOR =
  'input, textarea, select, button, a[href], [role="button"], [role="slider"]';

export interface KaraokeStageHandle {
  requestClose: () => void;
}

export default function KaraokeStage({ track, ref }: { track: Track; ref?: Ref<KaraokeStageHandle> }) {
  const karaoke = useKaraoke(track);
  const setKaraokeAudioOwned = usePlayerStore((s) => s.setKaraokeAudioOwned);
  const initialMasterVol = usePlayerStore.getState().volume;

  const queueItems = useKaraokeQueueStore((s) => s.items);
  const queueStatuses = useKaraokeQueueStore((s) => s.statuses);
  const readyIds = useKaraokeQueueStore((s) => s.readyIds);
  const drawerOpen = useKaraokeQueueStore((s) => s.drawerOpen);
  const setDrawerOpen = useKaraokeQueueStore((s) => s.setDrawerOpen);
  const toggleDrawer = useKaraokeQueueStore((s) => s.toggleDrawer);
  const openStage = useKaraokeQueueStore((s) => s.openStage);
  const takeTrack = useKaraokeQueueStore((s) => s.takeTrack);

  const engineRef = useRef<KaraokeStemEngine | null>(null);
  const micRef = useRef<MicPitchTracker | null>(null);
  const scorerRef = useRef<KaraokeScorer | null>(null);
  const recorderRef = useRef<KaraokeSessionRecorder | null>(null);
  const highwayRef = useRef<PitchHighwayHandle>(null);
  const lyricsRef = useRef<KaraokeLyricsHandle>(null);

  // Mic auto-start session refs (default ON unless explicitly turned off by user)
  const micUserDisabledRef = useRef(false);
  const micAttempt = useRef<symbol | null>(null);
  const practiceRef = useRef<PracticeSession | null>(null);
  const [practice, setPractice] = useState<PracticeView | null>(null);
  const [picker, setPicker] = useState<{ from: number; to: number } | null>(null);
  const [lyricsOnly, setLyricsOnly] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ run: () => void } | null>(null);
  const unsavedTake = useRef(false);
  const resultsRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const micRetryOnPlayRef = useRef(false);
  const autoMicAttemptedTrackRef = useRef<string | null>(null);

  // Imperative DOM refs updated inside the 60fps loop (zero React re-renders!)
  const scoreValueRef = useRef<HTMLSpanElement>(null);
  const accuracyValueRef = useRef<HTMLSpanElement>(null);
  const comboPillRef = useRef<HTMLSpanElement>(null);
  const notePillRef = useRef<HTMLDivElement>(null);
  const noteLabelRef = useRef<HTMLSpanElement>(null);
  const rmsFillRef = useRef<HTMLDivElement>(null);
  const recTimeRef = useRef<HTMLSpanElement>(null);
  const elapsedRef = useRef<HTMLSpanElement>(null);
  const scrubberFillRef = useRef<HTMLDivElement>(null);
  const scrubberInputRef = useRef<HTMLInputElement>(null);

  const [engineState, setEngineState] = useState<StemEngineState>({
    ...INITIAL_ENGINE_STATE,
    masterVolume: initialMasterVol,
  });
  const [stemLoadAttempt, setStemLoadAttempt] = useState(0);
  const [micActive, setMicActive] = useState(false);
  const [micStarting, setMicStarting] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [latencyOffsetMs, setLatencyOffsetMs] = useState<number>(() => readStoredLatency(100));
  const [octaveTolerant, setOctaveTolerant] = useState<boolean>(() =>
    readStoredBool(STORAGE_OCTAVE_TOLERANT, true),
  );
  const [headphoneMode, setHeadphoneMode] = useState<boolean>(() =>
    readStoredBool(STORAGE_HEADPHONE_MODE, false),
  );
  const [recordingEnabled, setRecordingEnabled] = useState<boolean>(() =>
    readStoredBool(STORAGE_RECORDING_ENABLED, true),
  );
  const [testingTone, setTestingTone] = useState(false);
  const [toneCheck, setToneCheck] = useState<CalibrationSelfCheckResult | null>(null);
  const [toneError, setToneError] = useState<string | null>(null);
  const [recordedTrackId, setRecordedTrackId] = useState<string | null>(null);
  const [reviewModalState, setReviewModalState] = useState<ReviewModalState | null>(null);
  const [resultsState, setResultsState] = useState<{
    trackId: string;
    snapshot: KaraokeScoreSnapshot;
    scorer: KaraokeScorer;
    evaluated: boolean;
  } | null>(null);
  const trackIdStr = String(track.id);
  const trackIdRef = useRef(trackIdStr);
  useEffect(() => {
    trackIdRef.current = trackIdStr;
  }, [trackIdStr]);
  const results = resultsState?.trackId === trackIdStr ? resultsState.snapshot : null;
  useDialogFocus(!!results && !practice && picker === null, resultsRef, () => setResultsState(null));
  useDialogFocus(calibrationOpen, settingsRef, () => setCalibrationOpen(false));

  const confirmDiscard = useCallback((run: () => void) => {
    if (!unsavedTake.current) {
      run();
      return;
    }
    if (practiceRef.current) practiceRef.current.pause();
    else engineRef.current?.pause();
    setPendingAction({ run });
  }, []);

  useImperativeHandle(ref, () => ({
    requestClose: () => confirmDiscard(() => useKaraokeQueueStore.getState().closeStage()),
  }), [confirmDiscard]);
  useEffect(() => {
    const protectTake = (event: BeforeUnloadEvent) => {
      if (!unsavedTake.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", protectTake);
    return () => window.removeEventListener("beforeunload", protectTake);
  }, []);
  const hasRecording = recordedTrackId === trackIdStr;
  const reviewModal = reviewModalState?.trackId === trackIdStr ? reviewModalState : null;

  // Mirror settings into refs so the 60fps loop & mic callbacks read them with zero re-binds.
  const micActiveRef = useRef(micActive);
  const latencyOffsetMsRef = useRef(latencyOffsetMs);
  const octaveTolerantRef = useRef(octaveTolerant);
  const headphoneModeRef = useRef(headphoneMode);
  const recordingEnabledRef = useRef(recordingEnabled);
  useEffect(() => {
    micActiveRef.current = micActive;
  }, [micActive]);
  useEffect(() => {
    latencyOffsetMsRef.current = latencyOffsetMs;
    writeStoredValue(STORAGE_LATENCY_OFFSET, String(latencyOffsetMs));
  }, [latencyOffsetMs]);
  useEffect(() => {
    octaveTolerantRef.current = octaveTolerant;
    scorerRef.current?.setOctaveTolerant(octaveTolerant);
    practiceRef.current?.scorer.setOctaveTolerant(octaveTolerant);
    writeStoredValue(STORAGE_OCTAVE_TOLERANT, String(octaveTolerant));
  }, [octaveTolerant]);
  useEffect(() => {
    headphoneModeRef.current = headphoneMode;
    writeStoredValue(STORAGE_HEADPHONE_MODE, String(headphoneMode));
  }, [headphoneMode]);
  useEffect(() => {
    recordingEnabledRef.current = recordingEnabled;
    writeStoredValue(STORAGE_RECORDING_ENABLED, String(recordingEnabled));
  }, [recordingEnabled]);

  const handleAudioChunk = useCallback((samples: Float32Array, sampleRate: number) => {
    if (!recordingEnabledRef.current || practiceRef.current) return;
    const engine = engineRef.current;
    const recorder = recorderRef.current;
    if (!engine || !recorder) return;
    if (!engine.getState().playing) return;
    recorder.appendAudioChunk(samples, sampleRate, engine.getCurrentTime());
    unsavedTake.current = true;
  }, []);

  const startMic = useCallback(
    async (opts?: { echoCancellation?: boolean; automatic?: boolean }): Promise<boolean> => {
      const mic = micRef.current;
      if (!mic || micAttempt.current) return false;
      const attempt = Symbol("mic");
      micAttempt.current = attempt;
      const current = () => mic === micRef.current && micAttempt.current === attempt;
      const echoCancellation = opts?.echoCancellation ?? !headphoneModeRef.current;
      setMicError(null);
      setMicStarting(true);
      try {
        await mic.start({
          echoCancellation,
          onAudioChunk: handleAudioChunk,
        });
        if (!current()) return false;
        micRetryOnPlayRef.current = false;
        setMicActive(true);
        setMicError(null);
        return true;
      } catch (cause) {
        if (!current()) return false;
        const message =
          cause instanceof Error ? cause.message : "Mikrofon konnte nicht gestartet werden.";
        setMicActive(false);
        if (opts?.automatic) {
          micRetryOnPlayRef.current = true;
          setMicError(
            `${message} Klicke auf „Mikrofon an“ oder starte die Wiedergabe zum erneuten Versuch.`,
          );
        } else {
          setMicError(message);
        }
        return false;
      } finally {
        if (current()) {
          micAttempt.current = null;
          setMicStarting(false);
        }
      }
    },
    [handleAudioChunk],
  );

  // Claim local audio ownership while KaraokeStage is active (pauses PlaybackEngine cleanly).
  useEffect(() => {
    setKaraokeAudioOwned(true);
    return () => {
      setKaraokeAudioOwned(false);
    };
  }, [setKaraokeAudioOwned]);

  // Instantiate dedicated Web Audio stem engine & mic tracker for component lifetime.
  useEffect(() => {
    const engine = new KaraokeStemEngine();
    engine.setMasterVolume(usePlayerStore.getState().volume);
    engineRef.current = engine;

    const mic = new MicPitchTracker();
    mic.setAudioChunkListener(handleAudioChunk);
    micRef.current = mic;

    const unsubState = engine.subscribe((next) => {
      if (!next.playing) {
        recorderRef.current?.notifyPauseOrSeek();
      }
      setEngineState(next);
    });
    const unsubEnded = engine.onEnded(() => {
      if (practiceRef.current) {
        highwayRef.current?.resetVisualHistory();
        practiceRef.current.completePass();
        return;
      }
      recorderRef.current?.notifyPauseOrSeek();
      const scorer = scorerRef.current;
      if (scorer) {
        setCalibrationOpen(false);
        setDrawerOpen(false);
        scorer.finalizeSong();
        setResultsState({
          trackId: trackIdRef.current,
          snapshot: scorer.getSnapshot(),
          scorer,
          evaluated: scorer.hasEvaluation(),
        });
      }
    });

    return () => {
      unsubState();
      unsubEnded();
      micAttempt.current = null;
      practiceRef.current?.dispose();
      practiceRef.current = null;
      void mic.stop().catch((cause: unknown) => toast.error(`Mikrofon konnte nicht beendet werden. ${String(cause)}`));
      engine.dispose();
      recorderRef.current?.clear();
      recorderRef.current = null;
      engineRef.current = null;
      micRef.current = null;
    };
  }, [handleAudioChunk, setDrawerOpen]);

  // Load stems, initialize scorer & fresh session recorder whenever Karaoke payload is ready.
  const payload = karaoke.payload;
  const phrases = useMemo(() => {
    if (!payload || !engineState.duration) return [];
    if (!payload.lyrics.synced && !payload.lyrics.lines.some(line => line.words?.length)) return [];
    return timedPhrases(payload.lyrics.lines, engineState.duration);
  }, [payload, engineState.duration]);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (!payload) {
      engine.unload();
      scorerRef.current = null;
      recorderRef.current?.clear();
      recorderRef.current = null;
      return;
    }

    const scorer = new KaraokeScorer(payload.pitch.notes, {
      octaveTolerant: octaveTolerantRef.current,
    });
    scorerRef.current = scorer;
    recorderRef.current?.clear();
    unsavedTake.current = false;
    recorderRef.current = new KaraokeSessionRecorder(payload.duration_s);
    highwayRef.current?.resetVisualHistory();

    let cancelled = false;
    engine
      .load(payload.stems.instrumental_url, payload.stems.vocals_url)
      .catch(() => {
        // Engine records the explicit German error in engineState.error; surfaced loudly in UI.
        if (cancelled) return;
      });

    return () => {
      cancelled = true;
      practiceRef.current?.dispose();
      practiceRef.current = null;
      engine.pause();
      recorderRef.current?.clear();
      recorderRef.current = null;
    };
  }, [payload, stemLoadAttempt, track.duration_sec]);

  // Default-on microphone: auto-activate as soon as a ready song finishes loading stems,
  // unless the user explicitly turned the microphone off in this session.
  useEffect(() => {
    if (!payload || engineState.status !== "ready") return;
    if (micUserDisabledRef.current) return;
    if (micRef.current?.isActive()) return;
    const attemptKey = `${payload.track_id}:${payload.prepared_at ?? "live"}`;
    if (autoMicAttemptedTrackRef.current === attemptKey) return;
    autoMicAttemptedTrackRef.current = attemptKey;
    void startMic({ automatic: true });
  }, [payload, engineState.status, startMic]);

  // Unified 60fps requestAnimationFrame loop driving Canvas, Lyrics `--p`, Scrubber & Score HUD.
  useEffect(() => {
    if (!payload) return;

    let rafId = 0;
    let lastHudUpdateMs = 0;
    let lastTimeText = "";
    let lastScoreText = "";
    let lastAccText = "";
    let lastComboText = "";
    let lastNoteText = "";

    const tick = (nowMs: number) => {
      const engine = engineRef.current;
      const mic = micRef.current;
      const loop = practiceRef.current;
      const scorer = loop?.scorer ?? scorerRef.current;
      if (!engine || !scorer) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const state = engine.getState();
      const t = engine.getCurrentTime();
      const dur = state.duration > 0 ? state.duration : payload.duration_s;

      const sample = mic?.getLatestSample();
      const freshMic =
        micActiveRef.current &&
        sample !== undefined &&
        sample.timestampMs > 0 &&
        nowMs - sample.timestampMs <= MIC_STALE_MS;
      const sungMidi = freshMic ? sample.midi : null;
      const sungRms = freshMic ? sample.rms : 0;
      const noiseRms = freshMic ? sample.noiseRms : undefined;

      const compensatedTime = Math.max(0, t - latencyOffsetMsRef.current / 1000);
      let evalResult;
      if (state.playing && freshMic && !loop?.demonstrating && (!loop || loop.includes(compensatedTime))) {
        evalResult = scorer.evaluateFrame(compensatedTime, sungMidi, undefined, sungRms, noiseRms);
        if (!loop && recordingEnabledRef.current) {
          const activeNote =
            evalResult.activeNoteIndex >= 0
              ? payload.pitch.notes[evalResult.activeNoteIndex]
              : null;
          recorderRef.current?.recordTelemetryFrame({
            t: compensatedTime,
            rawMidi: freshMic ? (sample.rawMidi ?? null) : null,
            sungMidi,
            targetMidi: activeNote ? activeNote.midi : null,
            clarity: freshMic ? sample.clarity : 0,
            rms: sungRms,
            hit: evalResult.hitNow,
            delta: evalResult.comparison ? evalResult.comparison.signedError : null,
          });
        }
      } else {
        const activeNoteIndex = scorer.findActiveNoteIndex(t);
        const isRap = activeNoteIndex >= 0 && scorer.isNoteRap(activeNoteIndex);
        evalResult = {
          activeNoteIndex,
          comparison: null,
          hitNow: false,
          goldenNow:
            activeNoteIndex >= 0 && !isRap && Boolean(payload.pitch.notes[activeNoteIndex]?.golden),
          rapNow: isRap,
        };
      }

      // 1. Canvas Pitch Highway (60fps)
      const liveSnap = scorer.getSnapshot();
      highwayRef.current?.renderFrame(
        {
          timeSec: t,
          compensatedTimeSec: compensatedTime,
          playing: state.playing,
          micActive: micActiveRef.current,
          sungMidi,
          activeNoteIndex: evalResult.activeNoteIndex,
          comparison: evalResult.comparison,
          hitNow: evalResult.hitNow,
          goldenNow: evalResult.goldenNow,
          rapNow: evalResult.rapNow,
          octaveTolerant: octaveTolerantRef.current,
          combo: liveSnap.combo,
          multiplier: liveSnap.multiplier,
          notesHit: liveSnap.notesHit,
          goldenHits: liveSnap.goldenHits,
        },
        scorer,
      );

      // 2. Word-synced Lyrics `--p` sweep + 3-dot count-in (60fps DOM mutation, ~0.3Hz line state)
      lyricsRef.current?.syncTime(t);

      // 3. Scrubber bar + live mic RMS bar (60fps GPU transform)
      const ratio = dur > 0 ? Math.max(0, Math.min(1, t / dur)) : 0;
      if (scrubberFillRef.current) {
        scrubberFillRef.current.style.transform = `scaleX(${ratio.toFixed(5)})`;
      }
      if (scrubberInputRef.current && document.activeElement !== scrubberInputRef.current) {
        scrubberInputRef.current.value = String(t);
      }
      if (rmsFillRef.current) {
        const rmsScaled = Math.max(0, Math.min(1, Math.sqrt(sungRms * 10)));
        rmsFillRef.current.style.transform = `scaleX(${rmsScaled.toFixed(3)})`;
      }

      // 4. Discrete text readouts throttled to ~12 Hz to keep DOM text crisp and readable.
      if (nowMs - lastHudUpdateMs >= 80) {
        lastHudUpdateMs = nowMs;

        const timeText = formatTime(t);
        if (timeText !== lastTimeText && elapsedRef.current) {
          elapsedRef.current.textContent = timeText;
          lastTimeText = timeText;
        }

        const snap = scorer.getSnapshot();
        const scoreText = loop ? String(snap.notesHit) : snap.score.toLocaleString("de-DE");
        if (scoreText !== lastScoreText && scoreValueRef.current) {
          scoreValueRef.current.textContent = scoreText;
          lastScoreText = scoreText;
        }
        const accText = !micActiveRef.current || loop?.demonstrating ? "–" : `${Math.round(snap.accuracy * 100)}%`;
        if (accText !== lastAccText && accuracyValueRef.current) {
          accuracyValueRef.current.textContent = accText;
          lastAccText = accText;
        }
        const comboText = `×${snap.multiplier}`;
        if (comboPillRef.current) {
          if (comboText !== lastComboText) {
            comboPillRef.current.textContent = comboText;
            lastComboText = comboText;
          }
          comboPillRef.current.dataset.hot = snap.multiplier >= 2 ? "true" : "false";
        }

        if (notePillRef.current && noteLabelRef.current) {
          let label: string;
          let voiced = false;
          if (!micActiveRef.current) {
            label = "Mikrofon aus";
          } else if (sungMidi !== null) {
            label = formatPitchNotePill(sungMidi).label;
            voiced = true;
          } else {
            label = "Hört zu…";
          }
          notePillRef.current.dataset.voiced = voiced ? "true" : "false";
          if (label !== lastNoteText) {
            noteLabelRef.current.textContent = label;
            lastNoteText = label;
          }
        }

        const recordedSec = recorderRef.current?.getRecordedDurationSec() ?? 0;
        if (recTimeRef.current) {
          const recText =
            loop ? "REC pausiert" : recordingEnabledRef.current && recordedSec >= 0.5
              ? `REC · ${Math.floor(recordedSec)}s`
              : recordingEnabledRef.current
                ? "REC"
                : "Aufnahme aus";
          if (recTimeRef.current.textContent !== recText) {
            recTimeRef.current.textContent = recText;
          }
        }
        if (recordedSec >= MIN_RECORDING_FOR_REVIEW_SEC) {
          setRecordedTrackId((prev) =>
            prev === trackIdRef.current ? prev : trackIdRef.current,
          );
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [payload]);

  const choosePractice = useCallback((lineIndex?: number) => {
    const engine = engineRef.current;
    if (!engine || !phrases.length) {
      setMicError("Für diesen Song gibt es keine zeitlich zugeordneten Zeilen.");
      return;
    }
    if (practiceRef.current) practiceRef.current.pause();
    else engine.pause();
    setCalibrationOpen(false);
    setPicker(practiceSelection(phrases, engine.getCurrentTime(), practice?.range, lineIndex));
  }, [phrases, practice]);

  const exitPractice = useCallback(() => {
    practiceRef.current?.exit();
    practiceRef.current = null;
    setPractice(null);
    highwayRef.current?.resetVisualHistory();
  }, []);

  const beginPractice = useCallback((range: PracticeRange, demonstrate: boolean) => {
    const engine = engineRef.current;
    if (!payload || !engine || engine.getState().status !== "ready") {
      throw new Error("Die Übung benötigt zwei geladene Tonspuren.");
    }
    if (practiceRef.current) exitPractice();
    const session = new PracticeSession(engine, payload.pitch.notes, octaveTolerantRef.current,
      range, demonstrate, setPractice, setMicError);
    practiceRef.current = session;
    setPicker(null);
    highwayRef.current?.resetVisualHistory();
    session.restart();
  }, [exitPractice, payload]);

  const restartSong = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || engine.getState().status !== "ready") return;
    setResultsState(null);
    scorerRef.current?.reset();
    recorderRef.current?.clear();
    unsavedTake.current = false;
    setRecordedTrackId(null);
    highwayRef.current?.resetVisualHistory();
    engine.seek(0);
    if (
      !micUserDisabledRef.current &&
      micRetryOnPlayRef.current &&
      !micRef.current?.isActive()
    ) {
      micRetryOnPlayRef.current = false;
      void startMic({ automatic: false });
    }
    try {
      await engine.play();
    } catch (cause) {
      setMicError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [startMic]);

  const handleRestart = useCallback(() => {
    if (practiceRef.current) {
      highwayRef.current?.resetVisualHistory();
      practiceRef.current.restart();
    } else {
      confirmDiscard(() => void restartSong());
    }
  }, [confirmDiscard, restartSong]);

  const handleTogglePlay = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || engine.getState().status !== "ready") return;
    if (practiceRef.current) {
      practiceRef.current.toggle();
      return;
    }
    if (!engine.getState().playing && engine.getCurrentTime() >= engine.getState().duration - 0.05) {
      handleRestart();
      return;
    }
    setResultsState(null);
    const willPlay = !engine.getState().playing;
    if (
      willPlay &&
      !micUserDisabledRef.current &&
      micRetryOnPlayRef.current &&
      !micRef.current?.isActive()
    ) {
      micRetryOnPlayRef.current = false;
      void startMic({ automatic: false });
    }
    try {
      await engine.toggle();
    } catch (cause) {
      setMicError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [startMic, handleRestart]);

  const handleSeek = useCallback((seconds: number) => {
    const engine = engineRef.current;
    if (!engine || engine.getState().status !== "ready") return;
    if (practiceRef.current) return;
    const seek = () => {
      setResultsState(null);
      scorerRef.current?.handleSeek(seconds);
      recorderRef.current?.notifyPauseOrSeek();
      if (seconds <= 0.15) {
        recorderRef.current?.clear();
        unsavedTake.current = false;
        setRecordedTrackId(null);
      }
      highwayRef.current?.resetVisualHistory();
      engine.seek(seconds);
    };
    if (seconds <= 0.15) confirmDiscard(seek);
    else seek();
  }, [confirmDiscard]);

  const handleToggleMic = useCallback(async () => {
    const mic = micRef.current;
    if (!mic) return;
    setMicError(null);
    if (mic.isActive() || micAttempt.current) {
      micUserDisabledRef.current = true;
      micRetryOnPlayRef.current = false;
      micAttempt.current = null;
      setMicStarting(false);
      setMicActive(false);
      try {
        await mic.stop();
      } catch (cause) {
        setMicError(`Mikrofon konnte nicht beendet werden. ${String(cause)}`);
      }
      return;
    }
    micUserDisabledRef.current = false;
    await startMic({ automatic: false });
  }, [startMic]);

  const handleToggleHeadphoneMode = useCallback(async () => {
    const next = !headphoneModeRef.current;
    headphoneModeRef.current = next;
    setHeadphoneMode(next);
    if (micRef.current?.isActive()) {
      return await startMic({ echoCancellation: !next, automatic: false });
    }
    return true;
  }, [startMic]);

  const handleEnableHeadphoneMode = useCallback(async () => {
    if (headphoneModeRef.current) return;
    if (!await handleToggleHeadphoneMode()) return;
    toast.success("Kopfhörer-Modus aktiviert (Browser-AEC deaktiviert).");
  }, [handleToggleHeadphoneMode]);

  const handleToggleRecordingEnabled = useCallback(() => {
    const next = !recordingEnabledRef.current;
    recordingEnabledRef.current = next;
    setRecordingEnabled(next);
    recorderRef.current?.notifyPauseOrSeek();
  }, []);

  const handleOpenReview = useCallback(() => {
    const engine = engineRef.current;
    const recorder = recorderRef.current;
    if (!payload || !recorder) return;
    engine?.pause();
    const recording = recorder.getAudioData();
    if (!recording || recording.recordedSec < MIN_RECORDING_FOR_REVIEW_SEC) {
      setMicError("Bitte singe mindestens 1,0 Sekunde mit aktivem Mikrofon für Aufnahme & Diagnose.");
      return;
    }
    const telemetry = recorder.getTelemetry().slice();
    const diagnostics = analyzeSessionRecording(
      recording.samples,
      recording.sampleRate,
      telemetry,
      payload.pitch,
      latencyOffsetMsRef.current,
    );
    const scoreSnapshot = scorerRef.current?.getSnapshot();
    if (!scoreSnapshot) throw new Error("Die Bewertung der Aufnahme fehlt.");
    setReviewModalState({
      trackId: trackIdRef.current,
      recording,
      telemetry,
      exportSamples: recorder.getExportSamples(),
      buffers: engine?.getBuffers() ?? null,
      diagnostics,
      scoreSnapshot,
    });
  }, [payload]);

  const handleApplyLatencyOffset = useCallback((offsetMs: number) => {
    const clamped = Math.max(-300, Math.min(300, Math.round(offsetMs)));
    setLatencyOffsetMs(clamped);
    setReviewModalState((prev) =>
      prev
        ? {
            ...prev,
            diagnostics: {
              ...prev.diagnostics,
              currentLatencyMs: clamped,
            },
          }
        : null,
    );
    toast.success(`Latenz-Offset auf ${clamped > 0 ? `+${clamped}` : clamped} ms gesetzt.`);
  }, []);

  const handleCalibrationTone = useCallback(async () => {
    const mic = micRef.current;
    if (!mic || testingTone) return;
    setTestingTone(true);
    setToneError(null);
    try {
      const check = await mic.playCalibrationTone(1100);
      setToneCheck(check);
    } catch (cause) {
      setToneError(
        cause instanceof Error ? cause.message : "Testton konnte nicht abgespielt werden.",
      );
    } finally {
      setTestingTone(false);
    }
  }, [testingTone]);

  const switchToQueuedTrack = useCallback(
    (nextTrack: Track) => {
      const nextId = String(nextTrack.id);
      engineRef.current?.pause();
      setResultsState(null);
      setDrawerOpen(false);
      takeTrack(nextId);

      // Promote an already-queued song to top priority when the user picks it now.
      const store = useKaraokeQueueStore.getState();
      if (store.statuses[nextId]?.status === "queued") {
        void api
          .prepareKaraoke(nextId, {
            priority: 0,
            artist: nextTrack.artist,
            title: nextTrack.title,
            album: nextTrack.album || undefined,
            duration_sec:
              typeof nextTrack.duration_sec === "number" && nextTrack.duration_sec > 0
                ? Math.round(nextTrack.duration_sec)
                : undefined,
          })
          .then((updated) => {
            useKaraokeQueueStore.getState().applyStatus(updated);
          })
          .catch((cause: unknown) => {
            toast.error(
              cause instanceof Error
                ? cause.message
                : `Priorität für „${nextTrack.title}“ konnte nicht aktualisiert werden.`,
            );
          });
      }

      openStage(nextTrack, { openDrawer: false });
    },
    [openStage, setDrawerOpen, takeTrack],
  );

  const handleSwitchToQueuedTrack = useCallback((next: Track) => {
    confirmDiscard(() => switchToQueuedTrack(next));
  }, [confirmDiscard, switchToQueuedTrack]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) practiceRef.current?.pause();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  // Prevent a shortcut from operating the song behind a dialog.
  useEffect(() => {
    if (!payload || drawerOpen || reviewModal || pendingAction || calibrationOpen || picker !== null || (results && !practice)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || target?.closest(INTERACTIVE_SELECTOR)) {
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        void handleTogglePlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [payload, drawerOpen, reviewModal, handleTogglePlay, pendingAction, calibrationOpen, picker, results, practice]);

  const status = karaoke.status;
  const activeStepIdx = status ? stepIndexForStage(status.stage) : -1;
  const durationSec = engineState.duration > 0 ? engineState.duration : payload?.duration_s ?? track.duration_sec;

  const hasPreparingInQueue = queueItems.some((item) => {
    const st = queueStatuses[String(item.id)]?.status;
    return st === "preparing" || st === "queued";
  });
  const hasReadyInQueue = queueItems.some((item) => {
    const id = String(item.id);
    const st = queueStatuses[id]?.status;
    return st === "ready" || (!st && Boolean(readyIds[id]));
  });

  const queueButton = (
    <button
      type="button"
      onClick={() => {
        practiceRef.current?.pause();
        toggleDrawer();
      }}
      aria-expanded={drawerOpen}
      aria-haspopup="dialog"
      aria-label="Karaoke-Warteschlange"
      className={styles.queueBtn}
      title="Persönliche Karaoke-Warteschlange öffnen"
    >
      <QueueIcon width={15} height={15} />
      <span>Queue{queueItems.length > 0 ? ` (${queueItems.length})` : ""}</span>
      {(hasPreparingInQueue || hasReadyInQueue) && (
        <span
          className={styles.queueBtnDot}
          data-pulse={hasPreparingInQueue ? "true" : undefined}
          aria-hidden="true"
        />
      )}
    </button>
  );

  const stateHeader = (
    <div className={styles.stateTopBar}>
      <span className={styles.betaBadge}>Karaoke · Beta</span>
      {queueButton}
    </div>
  );

  const queueDrawer = (
    <KaraokeQueueDrawer
      open={drawerOpen}
      activeStageTrackId={trackIdStr}
      onClose={() => setDrawerOpen(false)}
      onSelectTrack={handleSwitchToQueuedTrack}
    />
  );

  // ---- State 1: Initial Status Probe --------------------------------------
  if (karaoke.isCheckingStatus && !status && !karaoke.error) {
    return (
      <div className={styles.shell}>
        {stateHeader}
        <div className={styles.centerState}>
          <div className={styles.heroCard} role="status" aria-label="Karaoke-Status wird geprüft">
            <span className={styles.betaBadge}>Karaoke · Beta</span>
            <SpinnerIcon width={28} height={28} className="animate-spin text-accent" />
            <p className="text-sm text-muted">Karaoke-Status für „{track.title}“ wird geprüft…</p>
          </div>
        </div>
        {queueDrawer}
      </div>
    );
  }

  // ---- State 2: Queued / Preparing (Live SSE 4-Step Pipeline) -------------
  if (status && (status.status === "queued" || status.status === "preparing")) {
    const pct = Math.max(0, Math.min(100, Math.round((status.progress || 0) * 100)));
    const etaText = formatEta(status.eta_s);

    return (
      <div className={styles.shell}>
        {stateHeader}
        <div className={styles.centerState}>
          <div className={styles.heroCard}>
            <span className={styles.betaBadge}>
              <SpinnerIcon width={12} height={12} className="animate-spin" />
              Karaoke wird vorbereitet
            </span>

            <div className={styles.heroTrackRow}>
              <Cover src={track.cover} className={styles.heroCover} eager />
              <div className="min-w-0 flex-1">
                <p className="font-display truncate text-base font-bold">{track.title}</p>
                <p className="truncate text-xs text-muted">{trackArtistLabel(track)}</p>
              </div>
              <span className="font-mono text-sm font-bold text-accent tabular-nums">{pct}%</span>
            </div>

            <div className={styles.stepList} aria-label="Fortschrittsschritte">
              {PIPELINE_STEPS.map((step, idx) => {
                const state =
                  activeStepIdx > idx
                    ? "done"
                    : activeStepIdx === idx
                      ? "active"
                      : "pending";
                return (
                  <div key={step.key} className={styles.stepItem} data-state={state}>
                    <span className={styles.stepNum}>
                      {state === "done" ? <CheckIcon width={13} height={13} /> : `0${idx + 1}`}
                    </span>
                    <span className="font-semibold">{step.label}</span>
                  </div>
                );
              })}
            </div>

            <div className={styles.progressTrack} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className={styles.progressBar} style={{ width: `${Math.max(4, pct)}%` }} />
            </div>

            <div className={styles.progressMeta}>
              <span className="truncate">
                {status.detail || (status.status === "queued" ? "In der Warteschlange…" : "Verarbeitung läuft…")}
              </span>
              <span className="shrink-0">
                {etaText ?? (status.status === "queued" ? "Wartet auf Worker…" : "Berechnung…")}
              </span>
            </div>

            {karaoke.error && (
              <div role="alert" className="error-panel w-full text-left">
                {karaoke.error}
              </div>
            )}

            <button
              type="button"
              onClick={() => void karaoke.cancel()}
              disabled={karaoke.isCancelling}
              className="action-secondary min-h-10 px-5 text-xs"
            >
              {karaoke.isCancelling ? "Wird abgebrochen…" : "Abbrechen"}
            </button>
          </div>
        </div>
        {queueDrawer}
      </div>
    );
  }

  // ---- State 3: Failed (Loud Error + Retry with force=true) ---------------
  if (status?.status === "failed" || (!status && karaoke.error)) {
    const failureText = status?.error || karaoke.error || "Unbekannter Fehler bei der Karaoke-Vorbereitung.";
    return (
      <div className={styles.shell}>
        {stateHeader}
        <div className={styles.centerState}>
          <div className={styles.heroCard}>
            <span className={styles.betaBadge}>Karaoke · Beta</span>
            <h2 className={styles.heroTitle}>Vorbereitung fehlgeschlagen</h2>
            <div role="alert" className="error-panel w-full text-left [overflow-wrap:anywhere]">
              {failureText}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => void karaoke.prepare(true)}
                disabled={karaoke.isSubmitting}
                className={styles.ctaPrimary}
              >
                {karaoke.isSubmitting ? (
                  <SpinnerIcon width={16} height={16} className="animate-spin" />
                ) : (
                  <RefreshIcon width={16} height={16} />
                )}
                Erneut versuchen
              </button>
              <button
                type="button"
                onClick={() => void karaoke.refresh()}
                className="action-secondary min-h-11 px-4 text-xs"
              >
                Status prüfen
              </button>
            </div>
          </div>
        </div>
        {queueDrawer}
      </div>
    );
  }

  // ---- State 4: Not Prepared Yet (On-Demand Hero CTA) ---------------------
  if (!status || status.status === "not_prepared") {
    return (
      <div className={styles.shell}>
        {stateHeader}
        <div className={styles.centerState}>
          <div className={styles.heroCard}>
            <span className={styles.betaBadge}>
              <SparklesIcon width={12} height={12} />
              Karaoke · Web Beta
            </span>

            <div className={styles.heroTrackRow}>
              <Cover src={track.cover} className={styles.heroCover} eager />
              <div className="min-w-0 flex-1">
                <p className="font-display truncate text-lg font-bold">{track.title}</p>
                <p className="truncate text-sm text-muted">{trackArtistLabel(track)}</p>
              </div>
            </div>

            <p className={styles.heroDesc}>
              Trennt Instrumental und Gesang in Studio-Qualität, synchronisiert jedes einzelne Wort
              direkt auf der isolierten Gesangsspur und analysiert die Melodie für Live-Tonhöhen-Feedback.
            </p>

            <div className={styles.featureRow}>
              <span className={styles.featurePill}>BS-RoFormer Stems</span>
              <span className={styles.featurePill}>Vocal-Wort-Sync</span>
              <span className={styles.featurePill}>SingStar-Tonhöhe</span>
            </div>

            {karaoke.error && (
              <div role="alert" className="error-panel w-full text-left [overflow-wrap:anywhere]">
                {karaoke.error}
              </div>
            )}

            <button
              type="button"
              onClick={() => void karaoke.prepare(false)}
              disabled={karaoke.isSubmitting}
              className={styles.ctaPrimary}
            >
              {karaoke.isSubmitting ? (
                <SpinnerIcon width={18} height={18} className="animate-spin" />
              ) : (
                <MicrophoneIcon width={18} height={18} />
              )}
              {karaoke.isSubmitting
                ? "Vorbereitung wird gestartet…"
                : "Song für Karaoke vorbereiten"}
            </button>
          </div>
        </div>
        {queueDrawer}
      </div>
    );
  }

  // ---- State 5: Ready -> Loading Payload or Decoding Stems ----------------
  if (!payload || karaoke.isLoadingPayload || engineState.status === "loading" || engineState.status === "idle") {
    const loadError = karaoke.error || engineState.error;
    return (
      <div className={styles.shell}>
        {stateHeader}
        <div className={styles.centerState}>
          <div className={styles.heroCard}>
            <span className={styles.betaBadge}>Karaoke · Beta</span>
            {loadError ? (
              <>
                <h2 className={styles.heroTitle}>Stems konnten nicht geladen werden</h2>
                <div role="alert" className="error-panel w-full text-left [overflow-wrap:anywhere]">
                  {loadError}
                </div>
                <div className="flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (!payload) void karaoke.refresh();
                      else setStemLoadAttempt((n) => n + 1);
                    }}
                    className={styles.ctaPrimary}
                  >
                    <RefreshIcon width={16} height={16} />
                    Erneut laden
                  </button>
                  <button
                    type="button"
                    onClick={() => void karaoke.prepare(true)}
                    className="action-secondary min-h-11 px-4 text-xs"
                  >
                    Neu berechnen
                  </button>
                </div>
              </>
            ) : (
              <>
                <SpinnerIcon width={28} height={28} className="animate-spin text-accent" />
                <p className="text-sm text-muted">
                  {!payload
                    ? "Karaoke-Daten und Tonhöhen werden geladen…"
                    : "Instrumental- & Gesangs-Stems werden in Web Audio dekodiert…"}
                </p>
              </>
            )}
          </div>
        </div>
        {queueDrawer}
      </div>
    );
  }

  // ---- State 6: Stem Engine Decode Failure --------------------------------
  if (engineState.status === "error") {
    return (
      <div className={styles.shell}>
        {stateHeader}
        <div className={styles.centerState}>
          <div className={styles.heroCard}>
            <span className={styles.betaBadge}>Karaoke · Beta</span>
            <h2 className={styles.heroTitle}>Audio-Wiedergabe fehlgeschlagen</h2>
            <div role="alert" className="error-panel w-full text-left [overflow-wrap:anywhere]">
              {engineState.error || "Karaoke-Stems konnten nicht dekodiert werden."}
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => setStemLoadAttempt((n) => n + 1)}
                className={styles.ctaPrimary}
              >
                <RefreshIcon width={16} height={16} />
                Stems neu laden
              </button>
              <button
                type="button"
                onClick={() => void karaoke.prepare(true)}
                className="action-secondary min-h-11 px-4 text-xs"
              >
                Neu berechnen
              </button>
            </div>
          </div>
        </div>
        {queueDrawer}
      </div>
    );
  }

  // ---- State 7: Full Interactive SingStar Karaoke Stage -------------------
  const nextQueuedTrack =
    queueItems.find((item) => String(item.id) !== trackIdStr) ??
    queueItems[0] ??
    null;
  const nextQueuedId = nextQueuedTrack ? String(nextQueuedTrack.id) : null;
  const nextQueuedStatus = nextQueuedId ? queueStatuses[nextQueuedId] : undefined;
  const nextQueuedReady =
    nextQueuedId !== null &&
    (nextQueuedStatus?.status === "ready" ||
      (!nextQueuedStatus && Boolean(readyIds[nextQueuedId])));
  return (
    <div className={`${styles.shell} ${styles.studio}`} data-lyrics-only={lyricsOnly} data-practicing={!!practice}>
      {/* Top Studio HUD */}
      <div className={styles.hudBar}>
        <div className={styles.hudLeft}>
          <button type="button" className={styles.toolBtn} onClick={() => setLyricsOnly(value => !value)}
            aria-pressed={lyricsOnly} aria-label="Nur Songtext" title="Großen Songtext ohne Tonspur anzeigen">
            <LyricsIcon width={16} height={16} /><span>Nur Text</span>
          </button>
          <button type="button" className={styles.practiceBtn} onClick={() => choosePractice()}
            disabled={!phrases.length} aria-haspopup="dialog" aria-label="Abschnitt üben"
            title={phrases.length ? "Eine oder mehrere Zeilen wiederholen" : "Dieser Song hat keine synchronisierten Textzeilen"}>
            <RepeatIcon width={16} height={16} /> Üben
          </button>
        </div>

        <div className={styles.hudCenter}>
          <div className={styles.scoreCluster} aria-label="Karaoke-Punktestand">
            <div className={styles.scoreMetric}>
              <span className={styles.scoreLabel}>{practice ? "Noten" : "Punkte"}</span>
              <span ref={scoreValueRef} className={`${styles.scoreValue} ${styles.scoreValueAccent}`}>
                0
              </span>
            </div>
            <span ref={comboPillRef} data-hot="false" className={styles.comboPill} title="Combo-Multiplikator">
              ×1
            </span>
            <div className={styles.scoreMetric}>
              <span className={styles.scoreLabel}>Treffer</span>
              <span ref={accuracyValueRef} className={styles.scoreValue}>
                0%
              </span>
            </div>
          </div>

          <div
            ref={notePillRef}
            data-voiced="false"
            className={styles.notePill}
            title="Live erkannte Tonhöhe & Eingangspegel"
          >
            <span ref={noteLabelRef}>Mikrofon aus</span>
            <span className={styles.rmsTrack} aria-hidden="true">
              <span ref={rmsFillRef} className={styles.rmsFill} />
            </span>
          </div>
        </div>

        <div className={styles.hudRight}>
          {hasRecording && !practice && (
            <button
              type="button"
              onClick={handleOpenReview}
              className={styles.reviewBtn}
              title="Aufnahme anhören, A/B-Vergleich & Mikrofon-Diagnose öffnen" aria-label="Aufnahme & Diagnose"
            >
              <StatusIcon width={14} height={14} />
              <span>Aufnahme</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleToggleMic()}
            aria-label={micStarting ? "Mikrofonstart abbrechen" : micActive ? "Mikrofon ausschalten" : "Mikrofon einschalten"}
            title={micStarting ? "Start abbrechen" : micActive ? "Mikrofon ausschalten" : "Mikrofon einschalten"}
            aria-pressed={micActive}
            className={styles.micBtn}
          >
            {micStarting ? (
              <SpinnerIcon width={15} height={15} className="animate-spin" />
            ) : micActive ? (
              <MicrophoneIcon width={15} height={15} />
            ) : (
              <MicrophoneOffIcon width={15} height={15} />
            )}
            <span>{micStarting ? "Abbrechen" : micActive ? "Mikro an" : "Mikro aus"}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleRecordingEnabled}
            aria-label="Aufnahme"
            aria-pressed={recordingEnabled && !practice}
            disabled={!!practice}
            data-recording={!practice && recordingEnabled && micActive && engineState.playing ? "true" : "false"}
            className={styles.recToggleBtn}
            title={
              practice ? "Die Aufnahme pausiert während der Übung" : recordingEnabled
                ? "Session-Aufnahme ist aktiv – klicken zum Pausieren"
                : "Session-Aufnahme ist aus – klicken zum Aufnehmen"
            }
          >
            <span className={styles.recDot} aria-hidden="true" />
            <span ref={recTimeRef} className="font-mono tabular-nums">
              {recordingEnabled ? "REC" : "Aufnahme aus"}
            </span>
          </button>

          <div className={styles.popoverAnchor}>
            <button
              type="button"
              onClick={() => setCalibrationOpen((open) => !open)}
              aria-expanded={calibrationOpen}
              aria-haspopup="dialog"
              className={styles.toolBtn}
              title="Mikrofon-Kalibrierung & Einstellungen" aria-label="Karaoke-Einstellungen"
            >
              <SlidersIcon width={15} height={15} />
              <span>Einstellungen</span>
            </button>

            {calibrationOpen && (
              <div ref={settingsRef} role="dialog" aria-label="Mikrofon-Kalibrierung" className={styles.popover}>
                <div className={styles.popoverRowInline}>
                  <span className={styles.popoverTitle}>Mikrofon & Bewertung</span>
                  <button
                    type="button"
                    onClick={() => setCalibrationOpen(false)}
                    aria-label="Kalibrierung schließen"
                    className="text-muted hover:text-foreground"
                  >
                    <CloseIcon width={15} height={15} />
                  </button>
                </div>

                <div className={styles.popoverRowInline}>
                  <div>
                    <p className="text-xs font-semibold text-foreground">
                      Aufnahme und Export
                    </p>
                    <p className={styles.popoverHint}>
                      {practice ? "Während der Übung pausiert die Aufnahme." : "Speichert Stimme und Tonhöhen nur für diese Sitzung im Browser. Export als WAV oder JSON."}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    disabled={!!practice}
                    aria-checked={recordingEnabled && !practice}
                    aria-label="Session aufnehmen (Debug & Export)"
                    onClick={handleToggleRecordingEnabled}
                    className={styles.toggleSwitch}
                  >
                    <span className={styles.toggleThumb} />
                  </button>
                </div>

                <div className={styles.popoverRowInline}>
                  <div>
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <QualityHighIcon width={13} height={13} className="text-accent" aria-hidden="true" />
                      Kopfhörer-Modus
                    </p>
                    <p className={styles.popoverHint}>
                      Schaltet die Echo-Unterdrückung für Kopfhörer aus. Bei Lautsprechern bitte deaktivieren.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={headphoneMode}
                    aria-label="Kopfhörer-Modus"
                    onClick={() => void handleToggleHeadphoneMode()}
                    disabled={micStarting}
                    className={styles.toggleSwitch}
                  >
                    <span className={styles.toggleThumb} />
                  </button>
                </div>

                <div className={styles.popoverRow}>
                  <div className={styles.popoverRowInline}>
                    <label htmlFor="karaoke-latency" className="text-xs font-semibold text-foreground">
                      Latenz-Offset
                    </label>
                    <span className="font-mono text-xs text-accent tabular-nums">
                      {latencyOffsetMs > 0 ? `+${latencyOffsetMs}` : latencyOffsetMs} ms
                    </span>
                  </div>
                  <input
                    id="karaoke-latency"
                    type="range"
                    min={-300}
                    max={300}
                    step={5}
                    value={latencyOffsetMs}
                    onChange={(e) => setLatencyOffsetMs(Number(e.target.value))}
                    className="w-full"
                  />
                  <p className={styles.popoverHint}>
                    Erhöhe den Wert, wenn deine Stimme auf der Spur leicht verzögert ankommt.
                  </p>
                </div>

                <div className={styles.popoverRowInline}>
                  <div>
                    <p className="text-xs font-semibold text-foreground">Oktav-Toleranz</p>
                    <p className={styles.popoverHint}>
                      Bariton & Sopran treffen dieselbe Melodie oktavunabhängig.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={octaveTolerant}
                    aria-label="Oktav-Toleranz"
                    onClick={() => setOctaveTolerant((v) => !v)}
                    className={styles.toggleSwitch}
                  >
                    <span className={styles.toggleThumb} />
                  </button>
                </div>

                <div className={styles.popoverRow}>
                  <button
                    type="button"
                    onClick={() => void handleCalibrationTone()}
                    disabled={testingTone}
                    className="action-secondary min-h-9 w-full justify-center text-xs"
                  >
                    {testingTone ? (
                      <SpinnerIcon width={14} height={14} className="animate-spin" />
                    ) : (
                      <VolumeIcon width={14} height={14} />
                    )}
                    {testingTone ? "Testton (440 Hz / A4) läuft…" : "Kalibrierungs-Testton (440 Hz / A4)"}
                  </button>
                  {toneCheck && (
                    <p className="font-mono text-[11px] text-success">
                      Detektor-Check: {toneCheck.detectedHz.toFixed(2)} Hz (A4 ·{" "}
                      {toneCheck.centsError >= 0 ? "+" : ""}
                      {toneCheck.centsError.toFixed(1)}¢ · Klarheit {Math.round(toneCheck.clarity * 100)}%)
                    </p>
                  )}
                  {toneError && (
                    <p role="alert" className="text-xs text-danger">
                      {toneError}
                    </p>
                  )}
                </div>
                <div className={styles.popoverRowInline}>
                  <span className={styles.popoverHint}>{lyricsQualityLabel(payload.lyrics.source, payload.lyrics.word_alignment)}</span>
                  <button type="button"
                    onClick={() => {
                      setCalibrationOpen(false);
                      confirmDiscard(() => {
                        if (practiceRef.current) exitPractice();
                        void karaoke.prepare(true);
                      });
                    }}
                    disabled={karaoke.isSubmitting}
                    className={styles.toolBtn}
                    title="Begleitung, Gesang und Tonhöhen neu berechnen">
                    <RefreshIcon width={14} height={14} /> Neu berechnen
                  </button>
                </div>
              </div>
            )}
          </div>

          {queueButton}
        </div>
      </div>

      {/* Loud Mic / Runtime Error Banner */}
      {micError && (
        <div role="alert" className={styles.inlineAlert}>
          <span className="min-w-0 [overflow-wrap:anywhere]">{micError}</span>
          <button
            type="button"
            onClick={() => setMicError(null)}
            aria-label="Fehlermeldung schließen"
            className="shrink-0 text-danger hover:text-foreground"
          >
            <CloseIcon width={15} height={15} />
          </button>
        </div>
      )}

      {practice && (
        <PracticeStrip view={practice} onChange={() => choosePractice()} onExit={exitPractice} />
      )}

      {/* Main Stage: pitch and word-synced lyrics */}
      <div className={styles.stageMain}>
        {!lyricsOnly && <PitchHighway
          key={`pitch:${payload.track_id}:${payload.prepared_at ?? "live"}`}
          ref={highwayRef}
          pitch={payload.pitch}
        />}
        <KaraokeLyrics
          key={`lyrics:${payload.track_id}:${payload.prepared_at ?? "live"}`}
          ref={lyricsRef}
          lyrics={payload.lyrics}
          onSeek={handleSeek}
          seekEnabled={!practice}
        />
        {practice && <PracticeCountdown view={practice} />}
      </div>

      {/* Bottom Transport & Guide-Vocals Mixer */}
      <div className={styles.console}>
        <div className={styles.timelineRow}>
          <span ref={elapsedRef} className={styles.timeReadout}>
            0:00
          </span>
          <div className={styles.scrubberWrap}>
            <div className={styles.scrubberTrack}>
              <div ref={scrubberFillRef} className={styles.scrubberFill} />
            </div>
            <input
              ref={scrubberInputRef}
              type="range"
              min={0}
              max={durationSec > 0 ? durationSec : 1}
              step={0.05}
              defaultValue={0}
              disabled={!!practice}
              aria-label="Karaoke-Position"
              onChange={(e) => handleSeek(Number(e.target.value))}
              className={styles.scrubberInput}
            />
          </div>
          <span className={`${styles.timeReadout} ${styles.timeReadoutRight}`}>
            {formatTime(durationSec)}
          </span>
        </div>

        <div className={styles.controlsRow}>
          <div className={styles.transportGroup}>
            <button
              type="button"
              onClick={() => void handleTogglePlay()}
              aria-label={(practice ? !practice.paused : engineState.playing) ? "Karaoke pausieren" : "Karaoke abspielen"}
              title={(practice ? !practice.paused : engineState.playing) ? "Pause (Leertaste)" : "Abspielen (Leertaste)"}
              className={styles.playBtn}
            >
              {(practice ? !practice.paused : engineState.playing) ? <PauseIcon width={20} height={20} /> : <PlayIcon width={20} height={20} />}
            </button>
            <button
              type="button"
              onClick={() => void handleRestart()}
              className={styles.toolBtn}
              title={practice ? "Abschnitt wiederholen" : "Song von vorn starten"}
            >
              <RefreshIcon width={14} height={14} />
              {practice ? "Wiederholen" : "Von vorn"}
            </button>
          </div>

          <div className={styles.mixerGroup}>
            <div className={styles.sliderBlock}>
              <label htmlFor="karaoke-guide-vocals" className={styles.sliderLabel}>
                Guide-Gesang{engineState.instrumentalGain < 0.05 ? " (Solo)" : ""}
              </label>
              <input
                id="karaoke-guide-vocals"
                disabled={practice?.demonstration}
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={engineState.vocalsGain}
                onChange={(e) => engineRef.current?.setVocalsGain(Number(e.target.value))}
                className="w-24 sm:w-28"
              />
              <span className={styles.sliderPct}>
                {Math.round(engineState.vocalsGain * 100)}%
              </span>
            </div>

            <div className={styles.presetGroup} role="group" aria-label="Guide-Gesang Voreinstellungen">
              {VOCAL_PRESETS.map((preset) => {
                const active =
                  Math.abs(engineState.vocalsGain - preset.vocals) < 0.03 &&
                  Math.abs(engineState.instrumentalGain - preset.instrumental) < 0.05;
                return (
                  <button
                    key={preset.label}
                    disabled={practice?.demonstration}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      engineRef.current?.setInstrumentalVolume(preset.instrumental);
                      engineRef.current?.setVocalsGain(preset.vocals);
                    }}
                    title={
                      preset.solo
                        ? "Instrumental stummschalten und nur die isolierte BS-RoFormer-Gesangsspur anhören"
                        : undefined
                    }
                    className={
                      preset.solo ? `${styles.presetBtn} ${styles.presetBtnSolo}` : styles.presetBtn
                    }
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className={styles.sliderBlock}>
              <VolumeIcon width={15} height={15} className="text-muted" aria-hidden="true" />
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                aria-label="Karaoke-Lautstärke"
                value={engineState.masterVolume}
                onChange={(e) => engineRef.current?.setMasterVolume(Number(e.target.value))}
                className="w-20"
              />
            </div>
          </div>
        </div>
      </div>

      {/* End-of-Song SingStar Results Overlay */}
      {results && resultsState && !practice && picker === null && (
        <div ref={resultsRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Karaoke-Auswertung" className={styles.resultsOverlay}>
          <div className={styles.resultsCard}>
            <span className={styles.betaBadge}>Auswertung</span>
            {resultsState.evaluated ? <>
            <div className={styles.gradeBadge} data-grade={results.rating} aria-label={`Bewertung ${results.rating}`}>
              {results.rating}
            </div>
            <div>
              <p className="font-mono text-3xl font-extrabold text-accent tabular-nums">
                {results.score.toLocaleString("de-DE")}{" "}
                <span className="text-sm font-normal text-muted">/ 10.000</span>
              </p>
              <p className="mt-1 text-sm text-muted">
                {track.title} · {trackArtistLabel(track)}
              </p>
            </div>

            <div className={styles.statsGrid}>
              <div className={styles.statTile}>
                <span className={styles.scoreLabel}>Treffergenauigkeit</span>
                <span className={styles.statTileValue}>{Math.round(results.accuracy * 100)}%</span>
              </div>
              <div className={styles.statTile}>
                <span className={styles.scoreLabel}>Beste Combo</span>
                <span className={styles.statTileValue}>{results.maxCombo} Noten</span>
              </div>
              <div className={styles.statTile}>
                <span className={styles.scoreLabel}>Noten getroffen</span>
                <span className={styles.statTileValue}>
                  {results.notesHit} / {results.totalNotes}
                </span>
              </div>
              <div className={styles.statTile}>
                <span className={styles.scoreLabel}>Gold-Noten</span>
                <span className={styles.statTileValue} style={{ color: "#ffd166" }}>
                  {results.goldenHits} / {results.totalGolden}
                </span>
              </div>
            </div>

            {phrases.length > 0 && (
              <PhraseFeedback lyrics={payload.lyrics} pitch={payload.pitch} duration={engineState.duration}
                scorer={resultsState.scorer} onPractice={choosePractice} />
            )}
            </> : (
              <div>
                <h2 className="text-xl font-semibold">{track.title}</h2>
                <p className="mt-2 text-sm text-muted">Ohne Wertung. Während der Gesangspassagen lagen keine Mikrofonwerte vor.</p>
              </div>
            )}

            {nextQueuedTrack && (
              <div className={styles.resultsNextCard}>
                <Cover
                  src={nextQueuedTrack.cover}
                  className="h-11 w-11 shrink-0 rounded-md"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-accent">
                    Als Nächstes
                  </p>
                  <p className="truncate text-sm font-semibold text-foreground">
                    {nextQueuedTrack.title}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {trackArtistLabel(nextQueuedTrack)}
                  </p>
                </div>
                {nextQueuedReady ? (
                  <span className={`${styles.queuePill} ${styles.queuePillReady}`}>
                    <CheckIcon width={11} height={11} />
                    Bereit
                  </span>
                ) : nextQueuedStatus?.status === "preparing" ? (
                  <span className={`${styles.queuePill} ${styles.queuePillPreparing}`}>
                    {Math.max(
                      0,
                      Math.min(100, Math.round((nextQueuedStatus.progress || 0) * 100)),
                    )}{" "}
                    %
                  </span>
                ) : nextQueuedStatus?.status === "queued" ? (
                  <span className={`${styles.queuePill} ${styles.queuePillQueued}`}>
                    Wartet
                  </span>
                ) : null}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              {hasRecording && (
                <button
                  type="button"
                  onClick={() => {
                    setResultsState(null);
                    handleOpenReview();
                  }}
                  className={styles.reviewBtn}
                >
                  <StatusIcon width={15} height={15} />
                  Aufnahme &amp; Diagnose
                </button>
              )}
              {nextQueuedTrack ? (
                <>
                  <button
                    type="button"
                    onClick={() => handleSwitchToQueuedTrack(nextQueuedTrack)}
                    className={styles.ctaPrimary}
                  >
                    <NextIcon width={16} height={16} />
                    Nächsten Song singen
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRestart()}
                    className="action-secondary min-h-11 px-4 text-sm"
                  >
                    <RefreshIcon width={15} height={15} />
                    Nochmal singen
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void handleRestart()}
                    className={styles.ctaPrimary}
                  >
                    <RefreshIcon width={16} height={16} />
                    Nochmal singen
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResultsState(null);
                      setDrawerOpen(true);
                    }}
                    className="action-secondary min-h-11 px-4 text-sm"
                  >
                    <QueueIcon width={15} height={15} />
                    Queue öffnen
                  </button>
                </>
              )}
              <button
                type="button"
                data-dialog-autofocus
                onClick={() => setResultsState(null)}
                className="action-secondary min-h-11 px-5 text-sm"
              >
                Schließen
              </button>
            </div>
          </div>
        </div>
      )}

      {picker !== null && (
        <PracticePicker phrases={phrases} initial={picker} onStart={beginPractice} onClose={() => setPicker(null)} />
      )}

      <Modal open={pendingAction !== null} onClose={() => setPendingAction(null)}
        title="Aufnahme verwerfen?"
        description="Die Aufnahme ist nur in dieser Sitzung verfügbar. Beim Fortfahren geht sie verloren."
        footer={<>
          <button type="button" className="action-secondary min-h-11 px-4" data-dialog-autofocus onClick={() => setPendingAction(null)}>Zurück</button>
          {hasRecording && !practice && <button type="button" className="action-primary min-h-11 px-4" onClick={() => {
            setPendingAction(null);
            setResultsState(null);
            setDrawerOpen(false);
            handleOpenReview();
          }}>Aufnahme anhören</button>}
          <button type="button" className="action-secondary min-h-11 px-4 text-danger" onClick={() => {
            if (!pendingAction) throw new Error("Die vorgemerkte Karaoke-Aktion fehlt.");
            setPendingAction(null);
            pendingAction.run();
          }}>Verwerfen</button>
        </>}
      />

      {reviewModal && (
        <SessionReviewModal
          track={track}
          recording={reviewModal.recording}
          telemetry={reviewModal.telemetry}
          exportSamples={reviewModal.exportSamples}
          buffers={reviewModal.buffers}
          diagnostics={reviewModal.diagnostics}
          scoreSnapshot={reviewModal.scoreSnapshot}
          latencyOffsetMs={latencyOffsetMs}
          headphoneMode={headphoneMode}
          octaveTolerant={octaveTolerant}
          onApplyLatencyOffset={handleApplyLatencyOffset}
          onEnableHeadphoneMode={handleEnableHeadphoneMode}
          onAudioExport={() => { unsavedTake.current = false; }}
          onClose={() => setReviewModalState(null)}
        />
      )}

      {queueDrawer}
    </div>
  );
}
