"use client";

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import Modal from "@/components/Modal";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { createFramePacer } from "@/lib/karaoke/framePacer";
import { practiceSelection, timedPhrases, type PracticeRange } from "@/lib/karaoke/practice";
import { PracticeSession, type PracticeView } from "@/lib/karaoke/practiceSession";
import { PracticePicker, PracticeStrip, PracticeCountdown } from "./PracticeTools";
import PhraseFeedback from "./PhraseFeedback";
import type { Track } from "@/types";
import { api } from "@/lib/api";
import { usePlayerStore } from "@/store/player";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import { toast } from "@/store/toast";
import { useKaraoke } from "@/hooks/useKaraoke";
import { KaraokeStemEngine, type StemEngineState } from "@/lib/karaoke/stemEngine";
import {
  isMicAccessDenied,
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
import { userMessage } from "@/lib/userMessage";
import {
  CloseIcon,
  LyricsIcon,
  RepeatIcon,
  MicrophoneIcon,
  MicrophoneOffIcon,
  QueueIcon,
  SlidersIcon,
  SpinnerIcon,
  StatusIcon,
} from "@/components/icons";
import PitchHighway, { type PitchHighwayHandle } from "./PitchHighway";
import KaraokeLyrics, { type KaraokeLyricsHandle } from "./KaraokeLyrics";
import KaraokeQueueDrawer from "./KaraokeQueueDrawer";
import SessionReviewModal from "./SessionReviewModal";
import StageConsole from "./StageConsole";
import StageResults from "./StageResults";
import StageSettings from "./StageSettings";
import StageStatus from "./StageStatus";
import styles from "./karaoke.module.css";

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
        // A denied permission needs an explicit mic action. Playing the
        // backing track must still work without another permission prompt.
        micRetryOnPlayRef.current = !!opts?.automatic && !isMicAccessDenied(cause);
        setMicError(message);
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
    const mustDraw = createFramePacer();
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
      if (!mustDraw(nowMs, t, state.playing || freshMic)) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }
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
      setMicError(userMessage(cause));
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
      setMicError(userMessage(cause));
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
    toast.success("Kopfhörer-Modus aktiviert (Echo-Unterdrückung aus).");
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
      setMicError("Die Aufnahme ist zu kurz. Singe mindestens eine Sekunde bei eingeschaltetem Mikrofon.");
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
    toast.success(`Verzögerung auf ${clamped > 0 ? `+${clamped}` : clamped} ms gesetzt.`);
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
                ? userMessage(cause)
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
      <span>Warteschlange{queueItems.length > 0 ? ` (${queueItems.length})` : ""}</span>
      {(hasPreparingInQueue || hasReadyInQueue) && (
        <span
          className={styles.queueBtnDot}
          data-pulse={hasPreparingInQueue ? "true" : undefined}
          aria-hidden="true"
        />
      )}
    </button>
  );

  const queueDrawer = (
    <KaraokeQueueDrawer
      open={drawerOpen}
      activeStageTrackId={trackIdStr}
      onClose={() => setDrawerOpen(false)}
      onSelectTrack={handleSwitchToQueuedTrack}
    />
  );

  if (
    status?.status !== "ready" ||
    !payload ||
    karaoke.isLoadingPayload ||
    engineState.status !== "ready"
  ) {
    return (
      <div className={styles.shell}>
        <StageStatus
          track={track}
          karaoke={karaoke}
          engine={engineState}
          onReloadStems={() => setStemLoadAttempt((attempt) => attempt + 1)}
          queueButton={queueButton}
        />
        {queueDrawer}
      </div>
    );
  }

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
  const recording = recordingEnabled && micActive && engineState.playing && !practice;
  const playing = practice ? !practice.paused : engineState.playing;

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
              title="Aufnahme anhören und auswerten"
              aria-label="Aufnahme anhören"
            >
              <StatusIcon width={14} height={14} />
              <span>Aufnahme</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleToggleMic()}
            aria-label={micStarting ? "Mikrofonstart abbrechen" : micActive ? "Mikrofon ausschalten" : "Mikrofon einschalten"}
            title={micStarting ? "Start abbrechen" : micActive ? `Mikrofon ausschalten${recording ? " (Aufnahme läuft)" : ""}` : "Mikrofon einschalten"}
            aria-pressed={micActive}
            data-recording={recording || undefined}
            className={styles.micBtn}
          >
            {micStarting ? (
              <SpinnerIcon width={15} height={15} className="animate-spin" />
            ) : micActive ? (
              <MicrophoneIcon width={15} height={15} />
            ) : (
              <MicrophoneOffIcon width={15} height={15} />
            )}
            {recording && <i className={styles.recDot} aria-hidden="true" />}
            <span>{micStarting ? "Abbrechen" : micActive ? "Mikro an" : "Mikro aus"}</span>
          </button>

          <div className={styles.popoverAnchor}>
            <button
              type="button"
              onClick={() => setCalibrationOpen((open) => !open)}
              aria-expanded={calibrationOpen}
              aria-haspopup="dialog"
              className={styles.toolBtn}
              title="Karaoke-Einstellungen"
              aria-label="Karaoke-Einstellungen"
            >
              <SlidersIcon width={15} height={15} />
              <span>Einstellungen</span>
            </button>

            {calibrationOpen && (
              <StageSettings
                ref={settingsRef}
                lyrics={payload.lyrics}
                practicing={practice !== null}
                recordingEnabled={recordingEnabled}
                onToggleRecording={handleToggleRecordingEnabled}
                headphoneMode={headphoneMode}
                headphoneDisabled={micStarting}
                onToggleHeadphoneMode={() => void handleToggleHeadphoneMode()}
                octaveTolerant={octaveTolerant}
                onToggleOctaveTolerant={() => setOctaveTolerant((value) => !value)}
                latencyOffsetMs={latencyOffsetMs}
                onLatencyChange={setLatencyOffsetMs}
                vocalsGain={engineState.vocalsGain}
                vocalsDisabled={practice?.demonstration === true}
                onVocalsGainChange={(gain) => engineRef.current?.setVocalsGain(gain)}
                tone={{ running: testingTone, result: toneCheck, error: toneError, start: () => void handleCalibrationTone() }}
                recomputing={karaoke.isSubmitting}
                onRecompute={() => {
                  setCalibrationOpen(false);
                  confirmDiscard(() => {
                    if (practiceRef.current) exitPractice();
                    void karaoke.prepare(true);
                  });
                }}
                onClose={() => setCalibrationOpen(false)}
              />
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
            onClick={() => {
              micRetryOnPlayRef.current = false;
              setMicError(null);
            }}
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

      <StageConsole
        elapsedRef={elapsedRef}
        scrubberFillRef={scrubberFillRef}
        scrubberInputRef={scrubberInputRef}
        durationSec={durationSec}
        engine={engineState}
        playing={playing}
        practicing={practice !== null}
        mixLocked={practice?.demonstration === true}
        onSeek={handleSeek}
        onTogglePlay={() => void handleTogglePlay()}
        onRestart={handleRestart}
        onMix={(vocals, instrumental) => {
          engineRef.current?.setInstrumentalVolume(instrumental);
          engineRef.current?.setVocalsGain(vocals);
        }}
        onVolumeChange={(volume) => engineRef.current?.setMasterVolume(volume)}
      />

      {results && resultsState && !practice && picker === null && (
        <StageResults
          ref={resultsRef}
          track={track}
          results={results}
          evaluated={resultsState.evaluated}
          next={nextQueuedTrack && { track: nextQueuedTrack, status: nextQueuedStatus, ready: nextQueuedReady }}
          hasRecording={hasRecording}
          onReview={() => {
            setResultsState(null);
            handleOpenReview();
          }}
          onNext={handleSwitchToQueuedTrack}
          onRestart={handleRestart}
          onOpenQueue={() => {
            setResultsState(null);
            setDrawerOpen(true);
          }}
          onClose={() => setResultsState(null)}
        >
          {phrases.length > 0 && (
            <PhraseFeedback
              lyrics={payload.lyrics}
              pitch={payload.pitch}
              duration={engineState.duration}
              scorer={resultsState.scorer}
              onPractice={choosePractice}
            />
          )}
        </StageResults>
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
