"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LyricsLine } from "@/types";

export const MANUAL_SCROLL_PAUSE_MS = 5_000;

/** Pure decision helper for unit testing manual-scroll auto-sync behavior. */
export function isManualScrollActive(pausedUntilMs: number | null, nowMs: number): boolean {
  return pausedUntilMs !== null && nowMs < pausedUntilMs;
}

/**
 * Keeps the active lyric line vertically centred in its scroller while
 * respecting manual user scrolling: when the listener scrolls ahead (wheel,
 * touch, or scrollbar drag), auto-scroll pauses for ~5 seconds (or until they
 * tap "Synchronisieren").
 */
export function useActiveLineScroll(
  active: number,
  lines: readonly LyricsLine[],
  translations: readonly string[] | null,
) {
  const lineCount = lines.length;
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const positioned = useRef(false);
  const pausedUntilRef = useRef<number | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const [userScrolled, setUserScrolled] = useState(false);

  const centerActiveLine = useCallback((smooth: boolean) => {
    const line = activeRef.current;
    const container = scrollRef.current;
    if (!line || !container || container.clientHeight === 0) return false;
    const top = line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2;
    if (smooth) {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      container.scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
    } else {
      container.scrollTop = top;
    }
    return true;
  }, []);

  const resumeSync = useCallback(() => {
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    pausedUntilRef.current = null;
    setUserScrolled(false);
    centerActiveLine(true);
  }, [centerActiveLine]);

  // Listen for direct user scroll intent (wheel/touch/pointer drag on scrollbar).
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const noteManualScroll = () => {
      pausedUntilRef.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;
      setUserScrolled(true);
      if (resumeTimerRef.current !== null) window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = window.setTimeout(() => {
        resumeTimerRef.current = null;
        pausedUntilRef.current = null;
        setUserScrolled(false);
        centerActiveLine(true);
      }, MANUAL_SCROLL_PAUSE_MS);
    };
    const onPointerDown = (e: PointerEvent) => {
      // Only pause when grabbing the scrollbar track or dragging inside the list.
      if (e.target === container) noteManualScroll();
    };
    container.addEventListener("wheel", noteManualScroll, { passive: true });
    container.addEventListener("touchmove", noteManualScroll, { passive: true });
    container.addEventListener("pointerdown", onPointerDown);
    return () => {
      container.removeEventListener("wheel", noteManualScroll);
      container.removeEventListener("touchmove", noteManualScroll);
      container.removeEventListener("pointerdown", onPointerDown);
    };
  }, [centerActiveLine, lineCount]);

  // A new transcript can replace the lines while the listener is reading
  // ahead. The timeout belongs to the panel, not to the old line count.
  useEffect(() => () => {
    if (resumeTimerRef.current !== null) window.clearTimeout(resumeTimerRef.current);
  }, []);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    const line = activeRef.current;
    if (!container || !line) return;
    const position = (smooth: boolean) => {
      if (isManualScrollActive(pausedUntilRef.current, Date.now())) return;
      if (centerActiveLine(smooth)) positioned.current = true;
    };
    position(positioned.current);
    // Rotation, new text with the same line count and translations can
    // all move the active verse without changing its index.
    let width = container.clientWidth;
    let height = container.clientHeight;
    let lineHeight = line.clientHeight;
    const observer = new ResizeObserver(() => {
      if (width === container.clientWidth && height === container.clientHeight && lineHeight === line.clientHeight) return;
      width = container.clientWidth;
      height = container.clientHeight;
      lineHeight = line.clientHeight;
      position(false);
    });
    observer.observe(container);
    observer.observe(line);
    return () => observer.disconnect();
  }, [active, lines, translations, centerActiveLine]);

  return { scrollRef, activeRef, userScrolled, resumeSync };
}
