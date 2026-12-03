"use client";

import type { CSSProperties } from "react";
import { usePlayerStore } from "@/store/player";
import { useLyrics } from "@/hooks/useLyrics";
import { useLivePlaybackTime } from "@/hooks/useLivePlaybackTime";
import { wordKaraokeProgress } from "@/lib/audioIntelligence";
import { countInDots, posterWords, type PosterWord } from "@/lib/poster";
import { trackArtistLabel } from "@/lib/trackArtists";
import type { Track } from "@/types";
import PosterType from "./PosterType";
import styles from "./fullscreen.module.css";

/** One word of the sung line: faint before, inking while sung, solid after. */
function InkedWord({ word, time, index }: { word: PosterWord; time: number; index: number }) {
  if (!word.timing) {
    return (
      <span className={styles.word} data-state="sung" style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}>
        {word.text}
      </span>
    );
  }
  const progress = wordKaraokeProgress({ ...word.timing, text: word.text }, time);
  const state = progress <= 0 ? "waiting" : progress >= 1 ? "sung" : "singing";
  return (
    <span className={styles.word} data-state={state}>
      {state === "singing" ? (
        <span className={styles.inking} style={{ "--sung": `${Math.round(progress * 100)}%` } as CSSProperties}>
          {word.text}
        </span>
      ) : (
        word.text
      )}
    </span>
  );
}

function titleWords(title: string): string[] {
  return title.split(/\s+/).filter(Boolean);
}

/**
 * The type of the poster. With synced lyrics the sung line is the poster;
 * otherwise the song's title is, with a line saying why there are no lyrics.
 */
export default function PosterStage({
  track,
  canSeek,
  unsynced,
}: {
  track: Track;
  canSeek: boolean;
  /** Why this device's playback clock does not belong to `track`; then no line is timed. */
  unsynced?: string;
}) {
  const time = useLivePlaybackTime(true);
  const seek = usePlayerStore((s) => s.seek);
  const lyrics = useLyrics(track.artist, track.title, track.id, time, {
    album: track.album,
    duration_sec: track.duration_sec,
  });
  const { lines, active, hasTimedLines, instrumental } = lyrics;
  const timed = !unsynced && !lyrics.isError && !instrumental && hasTimedLines;

  const current = timed && active >= 0 ? lines[active] : null;
  const next = timed ? lines[active + 1] ?? null : null;
  const words = current ? posterWords(current) : null;
  const sungUntil = !current ? 0 : current.words?.length ? current.words[current.words.length - 1].end : current.text.trim() ? null : current.t;
  const dots = countInDots(time, next?.t ?? null, sungUntil);

  const note = unsynced
    ? unsynced
    : lyrics.isError
    ? null
    : lyrics.isLoading
      ? "Songtext wird geladen…"
      : instrumental
        ? "Instrumental"
        : !lines.length
          ? "Kein Songtext zu diesem Titel"
          : !hasTimedLines
            ? "Songtext ohne Zeitmarken, ganz zu lesen unter „Text“"
            : null;

  return (
    <div className={styles.copy}>
      {words ? (
        <PosterType
          key={`${track.id}-${active}`}
          words={words.map((word) => word.text)}
          render={(_, i) => <InkedWord word={words[i]} time={time} index={i} />}
        />
      ) : (
        <>
          <PosterType key={String(track.id)} words={titleWords(track.title)} maxRows={4} />
          <p className={styles.byline}>{trackArtistLabel(track)}</p>
        </>
      )}

      <div className={styles.cue}>
        {dots !== null && (
          <span className={styles.countIn} role="img" aria-label={`Einsatz in ${4 - dots}`}>
            {[1, 2, 3].map((dot) => (
              <span key={dot} data-lit={dot <= dots} />
            ))}
          </span>
        )}
        {next?.text.trim() ? (
          <button type="button" className={styles.nextLine} disabled={!canSeek} onClick={() => seek(next.t)} title={canSeek ? "Zu dieser Zeile springen" : undefined}>
            {next.text}
          </button>
        ) : note ? (
          <p role="status" className={styles.note}>
            {note}
          </p>
        ) : null}
        {lyrics.isError && (
          <p role="alert" className={styles.problem}>
            Der Songtext konnte nicht geladen werden: {lyrics.error?.message}
            <button type="button" onClick={lyrics.retry} disabled={lyrics.isFetching}>
              {lyrics.isFetching ? "Wird geladen…" : "Erneut versuchen"}
            </button>
          </p>
        )}
        {lyrics.isAiGenerated && words && <span className={styles.note}>Text von der KI mitgehört</span>}
      </div>
    </div>
  );
}
