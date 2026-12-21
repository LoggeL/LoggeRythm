"use client";

import type { Ref } from "react";
import type { CalibrationSelfCheckResult } from "@/lib/karaoke/micPitch";
import type { KaraokePayloadResponse } from "@/types";
import { CloseIcon, RefreshIcon, SpinnerIcon, VolumeIcon } from "@/components/icons";
import Switch from "@/components/ui/Switch";
import styles from "./karaoke.module.css";

function lyricsQualityLabel({ source, word_alignment: alignment }: KaraokePayloadResponse["lyrics"]): string {
  const base = !source ? "Songtext" : source.includes("ref") ? "Songtext am Gesang ausgerichtet" : "Songtext aus dem Gesang erkannt";
  return alignment && alignment.text_lines > 0 ? `${base}, ${alignment.aligned_lines} von ${alignment.text_lines} Zeilen` : base;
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
  return (
    <div ref={ref} role="dialog" aria-label="Karaoke-Einstellungen" className={styles.popover}>
      <div className={styles.popoverRowInline}>
        <h2 className="font-display text-base font-bold">Einstellungen</h2>
        <button type="button" onClick={onClose} aria-label="Einstellungen schließen" className="action-icon -my-1 -mr-2 h-9 w-9">
          <CloseIcon width={16} height={16} />
        </button>
      </div>

      <div className={styles.popoverRow}>
        <div className={styles.popoverRowInline}>
          <label htmlFor="karaoke-guide-vocals" className={styles.popoverLabel}>
            Originalgesang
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
        title="Aufnahme"
        hint={
          practicing
            ? "Während der Übung pausiert die Aufnahme."
            : "Bleibt in diesem Browser, bis du den Song verlässt. Danach kannst du sie anhören oder exportieren."
        }
        checked={recordingEnabled && !practicing}
        disabled={practicing}
        onChange={onToggleRecording}
      />
      <ToggleRow
        title="Kopfhörer-Modus"
        hint="Schaltet die Echo-Unterdrückung aus. Nur einschalten, wenn du Kopfhörer trägst."
        checked={headphoneMode}
        disabled={headphoneDisabled}
        onChange={onToggleHeadphoneMode}
      />
      <ToggleRow
        title="Jede Oktave zählt"
        hint="Du triffst den Ton auch, wenn du eine Oktave höher oder tiefer singst."
        checked={octaveTolerant}
        onChange={onToggleOctaveTolerant}
      />

      <div className={styles.popoverRow}>
        <div className={styles.popoverRowInline}>
          <label htmlFor="karaoke-latency" className={styles.popoverLabel}>
            Verzögerung ausgleichen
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
        <p className={styles.popoverHint}>Erhöhe den Wert, wenn deine Stimme auf der Spur zu spät ankommt.</p>
      </div>

      <div className={styles.popoverRow}>
        <button type="button" onClick={tone.start} disabled={tone.running} className="action-secondary min-h-10 w-full justify-center text-xs">
          {tone.running ? <SpinnerIcon width={14} height={14} className="animate-spin" /> : <VolumeIcon width={14} height={14} />}
          {tone.running ? "Testton läuft…" : "Tonerkennung mit Testton prüfen"}
        </button>
        {tone.result && (
          <p className="text-xs text-success">
            Erkannt: {tone.result.detectedHz.toFixed(2)} Hz statt 440 Hz ({tone.result.centsError >= 0 ? "+" : ""}
            {tone.result.centsError.toFixed(1)} Cent, Klarheit {Math.round(tone.result.clarity * 100)}%)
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
          title="Begleitung, Gesang, Text und Tonhöhen neu berechnen"
        >
          <RefreshIcon width={14} height={14} /> Neu vorbereiten
        </button>
      </div>
    </div>
  );
}
