"use client";

import type { Ref } from "react";
import type { CalibrationSelfCheckResult } from "@/lib/karaoke/micPitch";
import type { KaraokePayloadResponse } from "@/types";
import { useStrings } from "@/hooks/useStrings";
import { CloseIcon, RefreshIcon, SpinnerIcon, VolumeIcon } from "@/components/icons";
import Switch from "@/components/ui/Switch";
import { stageStrings } from "./stageStrings";
import styles from "./karaoke.module.css";

function lyricsQualityLabel({ source, word_alignment: alignment }: KaraokePayloadResponse["lyrics"]): string {
  const s = stageStrings.options;
  const base = !source ? s.lyricsPlain : source.includes("ref") ? s.lyricsAligned : s.lyricsRecognized;
  return alignment && alignment.text_lines > 0 ? s.lyricsLines(base, alignment.aligned_lines, alignment.text_lines) : base;
}

function ToggleRow({
  title,
  hint,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  return (
    <div className={styles.popoverRowInline}>
      <div className="min-w-0">
        <p className={styles.popoverLabel}>{title}</p>
        <p className={styles.popoverHint}>{hint}</p>
      </div>
      <Switch label={title} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}

export interface ToneTest {
  running: boolean;
  result: CalibrationSelfCheckResult | null;
  error: string | null;
  start: () => void;
}

/** Popover for microphone, scoring, recording and the original vocals. */
export default function StageSettings({
  ref,
  lyrics,
  practicing,
  recordingEnabled,
  onToggleRecording,
  headphoneMode,
  headphoneDisabled,
  onToggleHeadphoneMode,
  octaveTolerant,
  onToggleOctaveTolerant,
  latencyOffsetMs,
  onLatencyChange,
  vocalsGain,
  vocalsDisabled,
  onVocalsGainChange,
  tone,
  recomputing,
  onRecompute,
  onClose,
}: {
  ref: Ref<HTMLDivElement>;
  lyrics: KaraokePayloadResponse["lyrics"];
  practicing: boolean;
  recordingEnabled: boolean;
  onToggleRecording: () => void;
  headphoneMode: boolean;
  headphoneDisabled: boolean;
  onToggleHeadphoneMode: () => void;
  octaveTolerant: boolean;
  onToggleOctaveTolerant: () => void;
  latencyOffsetMs: number;
  onLatencyChange: (offsetMs: number) => void;
  vocalsGain: number;
  vocalsDisabled: boolean;
  onVocalsGainChange: (gain: number) => void;
  tone: ToneTest;
  recomputing: boolean;
  onRecompute: () => void;
  onClose: () => void;
}) {
  const strings = useStrings(stageStrings);
  const s = strings.options;
  return (
    <div ref={ref} role="dialog" aria-label={strings.settingsLabel} className={styles.popover}>
      <div className={styles.popoverRowInline}>
        <h2 className="font-display text-base font-bold">{strings.settings}</h2>
        <button type="button" onClick={onClose} aria-label={s.close} className="action-icon -my-1 -mr-2 h-9 w-9">
          <CloseIcon width={16} height={16} />
        </button>
      </div>

      <div className={styles.popoverRow}>
        <div className={styles.popoverRowInline}>
          <label htmlFor="karaoke-guide-vocals" className={styles.popoverLabel}>
            {s.originalVocals}
          </label>
          <span className={styles.popoverValue}>{Math.round(vocalsGain * 100)}%</span>
        </div>
        <input
          id="karaoke-guide-vocals"
          type="range"
          min={0}
          max={1}
          step={0.01}
          disabled={vocalsDisabled}
          value={vocalsGain}
          onChange={(event) => onVocalsGainChange(Number(event.target.value))}
          className="w-full"
        />
      </div>

      <ToggleRow
        title={s.recording}
        hint={
          practicing
            ? s.recordingPaused
            : s.recordingHint
        }
        checked={recordingEnabled && !practicing}
        disabled={practicing}
        onChange={onToggleRecording}
      />
      <ToggleRow
        title={s.headphones}
        hint={s.headphonesHint}
        checked={headphoneMode}
        disabled={headphoneDisabled}
        onChange={onToggleHeadphoneMode}
      />
      <ToggleRow
        title={s.octave}
        hint={s.octaveHint}
        checked={octaveTolerant}
        onChange={onToggleOctaveTolerant}
      />

      <div className={styles.popoverRow}>
        <div className={styles.popoverRowInline}>
          <label htmlFor="karaoke-latency" className={styles.popoverLabel}>
            {s.latency}
          </label>
          <span className={styles.popoverValue}>{latencyOffsetMs > 0 ? `+${latencyOffsetMs}` : latencyOffsetMs} ms</span>
        </div>
        <input
          id="karaoke-latency"
          type="range"
          min={-300}
          max={300}
          step={5}
          value={latencyOffsetMs}
          onChange={(event) => onLatencyChange(Number(event.target.value))}
          className="w-full"
        />
        <p className={styles.popoverHint}>{s.latencyHint}</p>
      </div>

      <div className={styles.popoverRow}>
        <button type="button" onClick={tone.start} disabled={tone.running} className="action-secondary min-h-10 w-full justify-center text-xs">
          {tone.running ? <SpinnerIcon width={14} height={14} className="animate-spin" /> : <VolumeIcon width={14} height={14} />}
          {tone.running ? s.toneRunning : s.testTone}
        </button>
        {tone.result && (
          <p className="text-xs text-success">
            {s.toneResult(
              tone.result.detectedHz.toFixed(2),
              `${tone.result.centsError >= 0 ? "+" : ""}${tone.result.centsError.toFixed(1)}`,
              Math.round(tone.result.clarity * 100),
            )}
          </p>
        )}
        {tone.error && (
          <p role="alert" className="text-xs text-danger">
            {tone.error}
          </p>
        )}
      </div>

      <div className={`${styles.popoverRowInline} border-t border-hairline pt-3`}>
        <span className={styles.popoverHint}>{lyricsQualityLabel(lyrics)}</span>
        <button
          type="button"
          onClick={onRecompute}
          disabled={recomputing}
          className="action-secondary min-h-9 shrink-0 px-3 text-xs"
          title={s.recomputeTitle}
        >
          <RefreshIcon width={14} height={14} /> {strings.status.prepareAgain}
        </button>
      </div>
    </div>
  );
}
