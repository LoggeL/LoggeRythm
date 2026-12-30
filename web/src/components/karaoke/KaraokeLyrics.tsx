"use client";

import {
  forwardRef,
  Fragment,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { KaraokeLyricsData, LyricsLine } from "@/types";
import { useStrings } from "@/hooks/useStrings";
import { wordKaraokeProgress } from "@/lib/audioIntelligence";
import { stageStrings } from "./stageStrings";
import styles from "./karaoke.module.css";

export interface KaraokeLyricsHandle {
  syncTime: (timeSec: number) => void;
}

const LEAD_IN_SEC = 0.08;
const COUNT_IN_GAP_SEC = 3.0;
const COUNT_IN_WINDOW_SEC = 3.0;

function lineStart(line: LyricsLine): number {
  if (line.words && line.words.length > 0 && Number.isFinite(line.words[0].t)) {
    return line.words[0].t;
  }
  return line.t;
}

function lineEnd(line: LyricsLine, nextLine: LyricsLine | null): number {
  if (line.words && line.words.length > 0) {
    const last = line.words[line.words.length - 1];
    if (Number.isFinite(last.end) && last.end >= last.t) return last.end;
  }
  if (nextLine) {
    return Math.max(line.t, lineStart(nextLine));
  }
  return line.t + 4.0;
}

/**
 * Find the active lyric line at `timeSec`. Scans all lines instead of breaking
 * early so a single non-monotonic outlier timestamp can never freeze subsequent
 * lines.
 */
export function findActiveLineIndex(lines: readonly LyricsLine[], timeSec: number): number {
  let active = -1;
  let bestStart = -Infinity;
  let preview = -1;
  let nextStart = timeSec + LEAD_IN_SEC;
  for (let i = 0; i < lines.length; i += 1) {
    const start = lineStart(lines[i]);
    if (!Number.isFinite(start)) continue;
    if (start <= timeSec && start >= bestStart) {
      bestStart = start;
      active = i;
    } else if (start > timeSec && start <= nextStart) {
      nextStart = start;
      preview = i;
    }
  }
  // Preview during a gap, never over the last sung word. An actual new onset
  // still wins if the previous line's end overlaps it.
  if (preview < 0) return active;
  const lastWord = lines[active]?.words?.at(-1);
  return lastWord && lastWord.end > timeSec ? active : preview;
}

/**
 * 60fps word-synced Karaoke lyrics display.
 *
 * React re-renders ONLY when the active line index changes (~0.3 Hz).
 * Per-word sweep progress (`--p`) and 3-dot instrumental countdown are mutated
 * imperatively on DOM refs inside the shared 60fps `rAF` loop.
 */
const KaraokeLyrics = forwardRef<
  KaraokeLyricsHandle,
  {
    lyrics: KaraokeLyricsData;
    onSeek: (seconds: number) => void;
    seekEnabled?: boolean;
  }
>(function KaraokeLyrics({ lyrics, onSeek, seekEnabled = true }, ref) {
  const s = useStrings(stageStrings).lyrics;
  const lines = lyrics.lines;
  const [activeIndex, setActiveIndex] = useState(-1);

  const linesRef = useRef(lines);
  const activeIndexRef = useRef(-1);
  const lastTimeRef = useRef(0);
  // Keyed by `${lineIndex}:${wordIndex}` so React commit-phase ref attach/detach
  // cleanly manages each line's spans without any post-commit effect wiping them.
  const wordSpanRefs = useRef<Map<string, HTMLSpanElement>>(new Map());
  const countInRowRef = useRef<HTMLDivElement>(null);
  const countInDotRefs = useRef<(HTMLSpanElement | null)[]>([null, null, null]);

  useEffect(() => {
    linesRef.current = lines;
    activeIndexRef.current = -1;
  }, [lines]);

  const applyWordSweep = useCallback((lineIdx: number, timeSec: number) => {
    const currentLines = linesRef.current;
    if (lineIdx < 0 || lineIdx >= currentLines.length) return;
    const currentLine = currentLines[lineIdx];
    const map = wordSpanRefs.current;
    const words = currentLine.words;
    if (words && words.length > 0) {
      for (let w = 0; w < words.length; w += 1) {
        const span = map.get(`${lineIdx}:${w}`);
        if (!span) continue;
        const p = wordKaraokeProgress(words[w], timeSec);
        span.style.setProperty("--p", `${(p * 100).toFixed(1)}%`);
      }
    } else {
      const span = map.get(`${lineIdx}:0`);
      if (span) {
        const start = lineStart(currentLine);
        const end = lineEnd(currentLine, currentLines[lineIdx + 1] ?? null);
        const p = end > start ? Math.max(0, Math.min(1, (timeSec - start) / (end - start))) : 1;
        span.style.setProperty("--p", `${(p * 100).toFixed(1)}%`);
      }
    }
  }, []);

  // Immediately paint the sweep on newly committed spans for a fresh line before browser paint.
  useLayoutEffect(() => {
    applyWordSweep(activeIndex, lastTimeRef.current);
  }, [activeIndex, lines, applyWordSweep]);

  const bindWordSpan = useCallback(
    (key: string, el: HTMLSpanElement | null) => {
      const map = wordSpanRefs.current;
      if (el) {
        map.set(key, el);
      } else {
        map.delete(key);
      }
    },
    [],
  );

  useImperativeHandle(
    ref,
    () => ({
      syncTime(timeSec: number) {
        lastTimeRef.current = timeSec;
        const currentLines = linesRef.current;
        if (!currentLines.length) return;

        const nextIdx = findActiveLineIndex(currentLines, timeSec);
        if (nextIdx !== activeIndexRef.current) {
          activeIndexRef.current = nextIdx;
          setActiveIndex(nextIdx);
        }

        // Update per-word sweep `--p` directly in the DOM for the active line.
        applyWordSweep(nextIdx, timeSec);

        // 3-dot instrumental break countdown before the next sung line.
        const currentLine = nextIdx >= 0 ? currentLines[nextIdx] : null;
        const nextLine = currentLines[nextIdx + 1] ?? null;
        let litDots = 0;
        if (nextLine) {
          const nextStart = lineStart(nextLine);
          const prevEnd =
            currentLine !== null ? lineEnd(currentLine, nextLine) : 0;
          const gap = nextStart - prevEnd;
          const remaining = nextStart - timeSec;
          if (gap >= COUNT_IN_GAP_SEC && remaining > 0 && remaining <= COUNT_IN_WINDOW_SEC) {
            // 3s -> 1 dot, 2s -> 2 dots, 1s -> 3 dots
            litDots = Math.max(1, Math.min(3, Math.ceil(COUNT_IN_WINDOW_SEC - remaining + 0.01)));
          }
        }

        const row = countInRowRef.current;
        if (row) {
          row.dataset.visible = litDots > 0 ? "true" : "false";
        }
        for (let d = 0; d < 3; d += 1) {
          const dot = countInDotRefs.current[d];
          if (dot) {
            dot.dataset.lit = d < litDots ? "true" : "false";
          }
        }
      },
    }),
    [applyWordSweep],
  );

  if (!lines.length) {
    return (
      <div className={styles.lyricsBox}>
        <p className="text-sm text-muted">
          {s.instrumental}
        </p>
      </div>
    );
  }

  const prevLine = activeIndex > 0 ? lines[activeIndex - 1] : null;
  const activeLine = activeIndex >= 0 ? lines[activeIndex] : null;
  const nextLine = lines[activeIndex + 1] ?? null;
  const nextNextLine = lines[activeIndex + 2] ?? null;

  return (
    <div className={styles.lyricsBox} aria-label={s.label}>
      <div
        ref={countInRowRef}
        data-visible="false"
        className={styles.countInRow}
        aria-hidden="true"
      >
        {[0, 1, 2].map((dotIdx) => (
          <span
            key={dotIdx}
            ref={(el) => {
              countInDotRefs.current[dotIdx] = el;
            }}
            data-lit="false"
            className={styles.countInDot}
          />
        ))}
      </div>

      {prevLine ? (
        <button
          type="button" disabled={!seekEnabled}
          className={styles.linePast}
          onClick={() => onSeek(lineStart(prevLine))}
          title={s.jump}
        >
          {prevLine.text || "♪"}
        </button>
      ) : (
        <div className={styles.linePast} aria-hidden="true">
          &nbsp;
        </div>
      )}

      <div className={styles.lineActive} aria-live="polite">
        {activeLine ? (
          activeLine.words && activeLine.words.length > 0 ? (
            activeLine.words.map((word, w) => {
              const spanKey = `${activeIndex}:${w}`;
              return (
                <Fragment key={`${activeIndex}-${w}-${word.t}`}>
                  {w > 0 && " "}
                  <button
                    type="button" disabled={!seekEnabled}
                    className={styles.wordBtn}
                    onClick={() => onSeek(word.t)}
                    title={s.playFrom(word.text)}
                  >
                    <span
                      ref={(el) => bindWordSpan(spanKey, el)}
                      className={styles.wordSweep}
                    >
                      {word.text}
                    </span>
                  </button>
                </Fragment>
              );
            })
          ) : (
            <button
              type="button" disabled={!seekEnabled}
              className={styles.wordBtn}
              onClick={() => onSeek(lineStart(activeLine))}
            >
              <span
                ref={(el) => bindWordSpan(`${activeIndex}:0`, el)}
                className={styles.wordSweep}
              >
                {activeLine.text || "♪"}
              </span>
            </button>
          )
        ) : (
          <span className="text-muted">{s.waiting}</span>
        )}
      </div>

      {nextLine && (
        <button
          type="button" disabled={!seekEnabled}
          className={styles.lineNext}
          onClick={() => onSeek(lineStart(nextLine))}
          title={s.jump}
        >
          {nextLine.text || "♪"}
        </button>
      )}

      {nextNextLine && (
        <button
          type="button" disabled={!seekEnabled}
          className={styles.lineNextFar}
          onClick={() => onSeek(lineStart(nextNextLine))}
          title={s.jump}
        >
          {nextNextLine.text || "♪"}
        </button>
      )}
    </div>
  );
});

export default KaraokeLyrics;
