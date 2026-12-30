"use client";

import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { usePlayerStore, currentTrack } from "@/store/player";
import { useLivePlaybackTime } from "@/hooks/useLivePlaybackTime";
import { useStrings } from "@/hooks/useStrings";
import { useTrackAudioMeta } from "@/hooks/useTrackAudioMeta";
import { formatTime } from "@/lib/format";
import Scrubber from "@/components/player/Scrubber";
import { playerStrings } from "./playerStrings";
import { heldPosition, progressRatio, scrubTrackKey, type ScrubDrag } from "./scrubState";
import { formatTransitionRemaining, transitionKindLabel } from "./transitionDisplay";
import { userMessage } from "@/lib/userMessage";

/**
 * The waveform as the skyline of the fullscreen poster, drawn in the poster's
 * ink (`currentColor`):
 * - Renders the server-analyzed peak profile, played bars solid, the rest faint.
 * - Smooth drag/click seek, hover timestamp pill + preview highlight, and
 *   accessible keyboard slider navigation.
 * - Falls back cleanly to the linear `<Scrubber />` ONLY while loading or when
 *   audio-meta is unavailable — NEVER invents fake random peaks.
 */
export default function WaveformScrubber({
  disabled = false,
  className = "",
}: {
  disabled?: boolean;
  className?: string;
}) {
  const strings = useStrings(playerStrings);
  const track = usePlayerStore(currentTrack);
  const trackKey = usePlayerStore(scrubTrackKey);
  const duration = usePlayerStore((s) => s.duration || 0);
  const transition = usePlayerStore((s) => s.transition);
  const seek = usePlayerStore((s) => s.seek);
  const liveTime = useLivePlaybackTime(true);
  const metaQuery = useTrackAudioMeta(track?.id, Boolean(track));
  const meta = metaQuery.data;

  const containerRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<ScrubDrag | null>(null);
  const [hover, setHover] = useState<{ pct: number; time: number } | null>(null);

  const peaks = meta?.peaks ?? null;
  const maxPeak = useMemo(() => {
    if (!peaks || peaks.length === 0) return 1;
    const peak = Math.max(...peaks);
    return peak > 0.05 ? peak : 1;
  }, [peaks]);

  // Clean fallback to linear Scrubber whenever waveform data is still loading,
  // errored, or unanalyzed (zero fake peaks).
  if (!peaks || peaks.length === 0 || duration <= 0) {
    return (
      // The linear scrubber is drawn light on dark, so it keeps a dark strip.
      <div className={`rounded-lg bg-[var(--dark)] px-3 py-2 text-[#f4f0e6] [--foreground:#f4f0e6] [--accent-soft:var(--light)] ${className}`}>
        {metaQuery.isError && (
          <p role="status" className="mb-1.5 font-mono text-[10px] text-[#ffb4a8]">
            {strings.waveformUnavailable(userMessage(metaQuery.error))}
          </p>
        )}
        <Scrubber showTimes disabled={disabled} />
      </div>
    );
  }

  const held = heldPosition(drag, trackKey);
  const displayTime = held ?? liveTime;
  const ratio = progressRatio(displayTime, duration);
  const barCount = peaks.length;

  const ratioFromClientX = (clientX: number): number => {
    const el = containerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || !trackKey || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const nextRatio = ratioFromClientX(event.clientX);
    const nextPos = nextRatio * duration;
    setDrag({ trackKey, value: nextPos });
    setHover({ pct: nextRatio * 100, time: nextPos });
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const nextRatio = ratioFromClientX(event.clientX);
    const nextPos = nextRatio * duration;
    setHover({ pct: nextRatio * 100, time: nextPos });
    if (drag && trackKey && drag.trackKey === trackKey) {
      setDrag({ trackKey, value: nextPos });
    }
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (!drag) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const targetPos = heldPosition(drag, trackKey);
    setDrag(null);
    if (commit && targetPos !== null && !disabled) {
      seek(targetPos);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || duration <= 0) return;
    let target: number | null = null;
    if (event.key === "ArrowRight") target = Math.min(duration, displayTime + 5);
    else if (event.key === "ArrowLeft") target = Math.max(0, displayTime - 5);
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = duration;
    if (target === null) return;
    event.preventDefault();
    seek(target);
  };

  const introPct =
    meta?.intro_end_sec != null && meta.intro_end_sec > 0.25 && meta.intro_end_sec < duration
      ? (meta.intro_end_sec / duration) * 100
      : null;
  const outroPct =
    meta?.outro_start_sec != null && meta.outro_start_sec > 0 && meta.outro_start_sec < duration - 0.5
      ? (meta.outro_start_sec / duration) * 100
      : null;

  return (
    <div className={`w-full select-none ${className}`}>
      <div
        ref={containerRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={strings.waveformPosition}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(displayTime)}
        aria-valuetext={strings.positionOf(formatTime(displayTime), formatTime(duration))}
        aria-disabled={disabled}
        data-transitioning={transition !== null ? "true" : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishDrag(e, true)}
        onPointerCancel={(e) => finishDrag(e, false)}
        onPointerLeave={() => {
          if (!drag) setHover(null);
        }}
        onKeyDown={handleKeyDown}
        className={`relative flex h-[clamp(2.75rem,11vh,12rem)] w-full touch-none items-end gap-px outline-none sm:gap-[3px] ${
          disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"
        }`}
      >
        {hover && !disabled && (
          <span
            aria-hidden="true"
            style={{ left: `${Math.max(4, Math.min(96, hover.pct))}%` }}
            className="pointer-events-none absolute -top-7 z-20 -translate-x-1/2 rounded-full bg-[var(--ink)] px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-[var(--paper)]"
          >
            {formatTime(hover.time)}
          </span>
        )}

        {introPct !== null && (
          <span
            aria-hidden="true"
            title={strings.introEnd(formatTime(meta!.intro_end_sec!))}
            style={{ left: `${introPct}%` }}
            className="pointer-events-none absolute inset-y-0 z-10 border-l-2 border-dotted border-current"
          />
        )}
        {outroPct !== null && (
          <span
            aria-hidden="true"
            title={strings.outroStart(formatTime(meta!.outro_start_sec!))}
            style={{ left: `${outroPct}%` }}
            className="pointer-events-none absolute inset-y-0 z-10 border-l-2 border-dotted border-current"
          />
        )}

        {peaks.map((peak, index) => {
          const barPos = (index + 0.5) / barCount;
          const played = barPos <= ratio;
          const hovered = hover !== null && barPos <= hover.pct / 100 && !played;
          const norm = Math.max(0.1, Math.min(1, peak / maxPeak));
          const heightPct = Math.round(12 + norm * 88);
          return (
            <span
              key={index}
              aria-hidden="true"
              style={{ height: `${heightPct}%` }}
              className={`min-w-0 flex-1 bg-current transition-opacity duration-100 motion-reduce:transition-none ${
                played ? "opacity-100" : hovered ? "opacity-55" : "opacity-20"
              }`}
            />
          );
        })}
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[0.8em] font-semibold tabular-nums">
        <span>{formatTime(displayTime)}</span>
        <div className="flex min-w-0 items-center gap-2">
          {transition !== null && (
            <span className="truncate">
              {transitionKindLabel(transition.kind)} ·{" "}
              {formatTransitionRemaining(
                Math.max(0, (1 - transition.progress) * transition.durationMs) / 1000,
              )}
            </span>
          )}
          {meta?.bpm != null && meta.bpm > 0 && <span className="shrink-0">{Math.round(meta.bpm)} BPM</span>}
        </div>
        <span>{formatTime(duration)}</span>
      </div>
    </div>
  );
}
