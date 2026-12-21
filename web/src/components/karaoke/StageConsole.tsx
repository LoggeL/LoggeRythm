"use client";

import type { RefObject } from "react";
import type { StemEngineState } from "@/lib/karaoke/stemEngine";
import { formatTime } from "@/lib/format";
import { PauseIcon, PlayIcon, RefreshIcon, VolumeIcon } from "@/components/icons";
import styles from "./karaoke.module.css";

const VOCAL_PRESETS = [
  { label: "Ohne", title: "Nur die Begleitung hören", vocals: 0, instrumental: 1 },
  { label: "Leise", title: "Originalgesang leise als Hilfe mitlaufen lassen", vocals: 0.25, instrumental: 1 },
  { label: "Original", title: "Originalgesang in voller Lautstärke", vocals: 1, instrumental: 1 },
  { label: "Nur Gesang", title: "Begleitung stummschalten", vocals: 1, instrumental: 0 },
] as const;

/**
 * Timeline, transport and mix. The stage's frame loop writes the time and the
 * scrubber position straight into the three refs, so this never re-renders per frame.
 */
export default function StageConsole({
  elapsedRef,
  scrubberFillRef,
  scrubberInputRef,
  durationSec,
  engine,
  playing,
  practicing,
  mixLocked,
  onSeek,
  onTogglePlay,
  onRestart,
  onMix,
  onVolumeChange,
}: {
  elapsedRef: RefObject<HTMLSpanElement | null>;
  scrubberFillRef: RefObject<HTMLDivElement | null>;
  scrubberInputRef: RefObject<HTMLInputElement | null>;
  durationSec: number;
  engine: StemEngineState;
  playing: boolean;
  practicing: boolean;
  mixLocked: boolean;
  onSeek: (seconds: number) => void;
  onTogglePlay: () => void;
  onRestart: () => void;
  onMix: (vocals: number, instrumental: number) => void;
  onVolumeChange: (volume: number) => void;
}) {
  const restartLabel = practicing ? "Abschnitt wiederholen" : "Song von vorn starten";
  return (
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
            disabled={practicing}
            aria-label="Karaoke-Position"
            onChange={(event) => onSeek(Number(event.target.value))}
            className={styles.scrubberInput}
          />
        </div>
        <span className={`${styles.timeReadout} ${styles.timeReadoutRight}`}>{formatTime(durationSec)}</span>
      </div>

      <div className={styles.controlsRow}>
        <div className={styles.transportGroup}>
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={playing ? "Karaoke pausieren" : "Karaoke abspielen"}
            title={playing ? "Pause (Leertaste)" : "Abspielen (Leertaste)"}
            className={`play-fab ${styles.playBtn}`}
          >
            {playing ? <PauseIcon width={20} height={20} /> : <PlayIcon width={20} height={20} />}
          </button>
          <button type="button" onClick={onRestart} aria-label={restartLabel} title={restartLabel} className={styles.toolBtn}>
            <RefreshIcon width={15} height={15} />
            <span>{practicing ? "Wiederholen" : "Von vorn"}</span>
          </button>
        </div>

        <div className={styles.presetBlock}>
          <span id="karaoke-vocals-label" className={styles.presetLabel}>
            Gesang
          </span>
          <div className={styles.presetGroup} role="group" aria-labelledby="karaoke-vocals-label">
            {VOCAL_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={mixLocked}
                aria-pressed={
                  Math.abs(engine.vocalsGain - preset.vocals) < 0.03 && Math.abs(engine.instrumentalGain - preset.instrumental) < 0.05
                }
                onClick={() => onMix(preset.vocals, preset.instrumental)}
                title={preset.title}
                className={styles.presetBtn}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.volumeBlock}>
          <VolumeIcon width={16} height={16} className="shrink-0 text-muted" aria-hidden="true" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            aria-label="Karaoke-Lautstärke"
            value={engine.masterVolume}
            onChange={(event) => onVolumeChange(Number(event.target.value))}
          />
        </div>
      </div>
    </div>
  );
}
