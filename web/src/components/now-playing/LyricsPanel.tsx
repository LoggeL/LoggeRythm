"use client";

import { Fragment, useState } from "react";
import { usePlayerStore } from "@/store/player";
import { useLyrics } from "@/hooks/useLyrics";
import { useLyricsTranslation } from "@/hooks/useLyricsTranslation";
import { useLivePlaybackTime } from "@/hooks/useLivePlaybackTime";
import LyricsVariantToggle from "@/components/LyricsVariantToggle";
import WordTimingStatus from "@/components/WordTimingStatus";
import { countInDots, lineStartsAt, posterWords, sungUntil } from "@/lib/poster";
import type { Track } from "@/types";
import InkedWord from "./InkedWord";
import LyricsStatus from "./LyricsStatus";
import { useActiveLineScroll } from "./useActiveLineScroll";
import styles from "./fullscreen.module.css";
import { userMessage } from "@/lib/userMessage";

const PILL = "label-mono rounded-full border bg-[#0f0e11]/80 px-2.5 py-0.5 text-[10px]";

/**
 * Karaoke across the whole stage, in place of the poster: the sung line large in
 * the middle, inking word by word where the transcription carries word timings,
 * the lines around it faint. Tapping a line seeks to it; scrolling by hand
 * pauses the follow until "Synchronisieren".
 */
export default function LyricsPanel({ track }: { track: Track }) {
  const currentTime = useLivePlaybackTime(true);
  const seek = usePlayerStore((s) => s.seek);
  const lyrics = useLyrics(track.artist, track.title, track.id, currentTime, {
    album: track.album,
    duration_sec: track.duration_sec,
  });
  const { lines, active, hasTimedLines, instrumental } = lyrics;
  const showLines = !instrumental && lines.length > 0 && !lyrics.isError;
  const [translateOn, setTranslateOn] = useState(false);
  const translation = useLyricsTranslation(track.id, lyrics, translateOn);
  const { scrollRef, activeRef, userScrolled, resumeSync } = useActiveLineScroll(active, lines, translation.translations);
  const translationNotice =
    translation.status === "loading"
      ? "Wird übersetzt…"
      : translation.status === "already-in-language"
        ? "Bereits auf Deutsch"
        : translation.status === "unavailable"
          ? "Übersetzung nicht eingerichtet"
          : translation.status === "mismatch"
            ? "Übersetzung passt nicht"
            : translation.status === "failed"
              ? "Übersetzung fehlgeschlagen"
              : null;
  const translationFailed = translation.status === "failed" || translation.status === "mismatch";
  const next = lines[active + 1];
  const dots = hasTimedLines && next
    ? countInDots(currentTime, lineStartsAt(next), sungUntil(active >= 0 ? lines[active] : null))
    : null;

  return (
    <div className={styles.reading}>
      <div className={`${styles.dark} ${styles.readingTools}`}>
        <h2 className="sr-only">Songtext</h2>
        <LyricsVariantToggle lyrics={lyrics} />
        {showLines && !hasTimedLines && <span className={`${PILL} border-white/14 text-foreground/85`}>Nicht synchronisiert</span>}
        {showLines && <WordTimingStatus lyrics={lyrics} />}
        {showLines && translation.available && (
          <button
            type="button"
            onClick={() => setTranslateOn((on) => !on)}
            aria-pressed={translateOn}
            title={translateOn ? "Übersetzung ausblenden" : "Übersetzung unter jeder Zeile anzeigen"}
            className={`min-h-8 rounded-full border bg-[#0f0e11]/80 px-2.5 py-1 text-[11px] font-bold transition-colors ${
              translateOn ? "border-accent/40 text-accent-soft" : "border-white/14 text-foreground/80 hover:text-foreground"
            } ${translation.status === "loading" ? "animate-pulse motion-reduce:animate-none" : ""}`}
          >
            Übersetzen
          </button>
        )}
        {showLines && translationNotice && (
          translationFailed ? (
            <button
              type="button"
              onClick={translation.retry}
              aria-label={`${translationNotice} · Erneut versuchen`}
              title={translation.error ? `${userMessage(translation.error)} – erneut versuchen` : "Erneut versuchen"}
              className="min-h-8 rounded-full bg-[#1a1114]/88 px-2.5 py-1 text-[11px] text-danger underline-offset-2 hover:underline"
            >
              <span className={styles.translationFailure}>{translationNotice} · </span>Erneut versuchen
            </button>
          ) : (
            <span role="status" className="rounded-full bg-[#0f0e11]/80 px-2.5 py-0.5 text-[11px] text-foreground/80">
              {translationNotice}
            </span>
          )
        )}
        {showLines && hasTimedLines && userScrolled && (
          <button
            type="button"
            onClick={resumeSync}
            className="action-secondary min-h-8 border-accent/50 bg-[#0f0e11]/85 px-3 text-xs text-accent-soft hover:bg-[#0f0e11]/95"
          >
            Synchronisieren
          </button>
        )}
      </div>
      {showLines ? (
        <div
          ref={scrollRef}
          data-np-scroll
          data-timed={hasTimedLines ? "true" : undefined}
          role="region"
          aria-label="Songtextzeilen"
          tabIndex={hasTimedLines ? undefined : 0}
          className={`no-scrollbar ${styles.verses}`}
        >
          {lines.map((line, i) => {
            if (!hasTimedLines) {
              return (
                <p key={i} data-state="plain" className={styles.verse}>
                  <span className={styles.verseText}>{line.text || "♪"}</span>
                  {translation.translations?.[i] ? <span className={styles.translation}>{translation.translations[i]}</span> : null}
                </p>
              );
            }
            const isActive = i === active;
            const words = isActive ? posterWords(line) : null;
            return (
              <button
                key={i}
                type="button"
                ref={isActive ? activeRef : undefined}
                onClick={() => {
                  seek(lineStartsAt(line));
                  resumeSync();
                }}
                aria-current={isActive ? "true" : undefined}
                data-state={isActive ? "now" : i < active ? "past" : "next"}
                className={styles.verse}
              >
                {dots !== null && i === active + 1 && (
                  <span className={styles.countIn} role="img" aria-label={`Einsatz in ${4 - dots}`}>
                    {[1, 2, 3].map((dot) => (
                      <span key={dot} data-lit={dot <= dots} />
                    ))}
                  </span>
                )}
                <span className={styles.verseText}>
                  {words
                    ? words.map((word, w) => (
                        <Fragment key={w}>
                          {w > 0 && " "}
                          <InkedWord word={word} time={currentTime} index={w} />
                        </Fragment>
                      ))
                    : line.text || "♪"}
                </span>
                {translation.translations?.[i] ? <span className={styles.translation}>{translation.translations[i]}</span> : null}
              </button>
            );
          })}
        </div>
      ) : (
        <div className={`${styles.dark} ${styles.readingMessage}`}>
          <LyricsStatus lyrics={lyrics} />
        </div>
      )}
    </div>
  );
}
