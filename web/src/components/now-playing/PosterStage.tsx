"use client";

import { usePlayerStore } from "@/store/player";
import LyricsRetry, { useLyricsWait } from "@/components/LyricsRetry";
import { lyricsStrings } from "@/components/lyricsStrings";
import { useStrings } from "@/hooks/useStrings";
import { useLyrics, type LyricsData } from "@/hooks/useLyrics";
import { useLivePlaybackTime } from "@/hooks/useLivePlaybackTime";
import { countInDots, lineStartsAt, posterWords, sungUntil } from "@/lib/poster";
import { trackArtistLabel } from "@/lib/trackArtists";
import { userMessage } from "@/lib/userMessage";
import type { Track } from "@/types";
import InkedWord from "./InkedWord";
import PosterType from "./PosterType";
import styles from "./fullscreen.module.css";

function titleWords(title: string): string[] {
  return title.split(/\s+/).filter(Boolean);
}

function PosterTitle({ track }: { track: Track }) {
  return (
    <>
      <PosterType key={String(track.id)} words={titleWords(track.title)} maxRows={4} />
      <p className={styles.byline}>{trackArtistLabel(track)}</p>
    </>
  );
}

function posterNote(lyrics: LyricsData, text: typeof lyricsStrings): string | null {
  if (lyrics.isError) return null; // The alert below shows the actual failure.
  if (lyrics.isPaused) return text.waiting;
  if (lyrics.progress && !lyrics.lines.length) return lyrics.progress;
  if (lyrics.isLoading) return text.loadingBusy;
  if (lyrics.instrumental) return text.instrumental;
  if (!lyrics.lines.length) {
    return lyrics.offlineMode ? text.noneStored : text.posterNone;
  }
  return lyrics.hasTimedLines ? null : text.posterUntimed;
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
  // A detached screen has no clock for this song. Mounting the lyrics
  // query here could start an expensive upgrade that nobody can read.
  if (unsynced) {
    return (
      <div className={styles.copy}>
        <PosterTitle track={track} />
        <div className={styles.cue}>
          <p role="status" className={styles.note}>{unsynced}</p>
        </div>
      </div>
    );
  }
  return <TimedPoster track={track} canSeek={canSeek} />;
}

function TimedPoster({ track, canSeek }: { track: Track; canSeek: boolean }) {
  const text = useStrings(lyricsStrings);
  const time = useLivePlaybackTime(true);
  const seek = usePlayerStore((s) => s.seek);
  const lyrics = useLyrics(track.artist, track.title, track.id, time, {
    album: track.album,
    duration_sec: track.duration_sec,
  });
  const { lines, active, hasTimedLines, instrumental } = lyrics;
  const retryWait = useLyricsWait(lyrics.updateError);
  const timed = !lyrics.isError && !instrumental && hasTimedLines;

  const current = timed && active >= 0 ? lines[active] : null;
  const next = timed ? lines[active + 1] ?? null : null;
  const words = current ? posterWords(current) : null;
  const dots = countInDots(time, next ? lineStartsAt(next) : null, sungUntil(current));

  const note = posterNote(lyrics, text);

  return (
    <div className={styles.copy}>
      {words ? (
        <PosterType
          key={`${track.id}-${active}`}
          words={words.map((word) => word.text)}
          render={(_, i) => <InkedWord word={words[i]} time={time} index={i} />}
        />
      ) : (
        <PosterTitle track={track} />
      )}

      <div className={styles.cue}>
        {dots !== null && (
          <span className={styles.countIn} role="img" aria-label={text.countIn(4 - dots)}>
            {[1, 2, 3].map((dot) => (
              <span key={dot} data-lit={dot <= dots} />
            ))}
          </span>
        )}
        {next?.text.trim() ? (
          <button type="button" className={styles.nextLine} disabled={!canSeek} onClick={() => seek(lineStartsAt(next))} title={canSeek ? text.jumpToLine : undefined}>
            {next.text}
          </button>
        ) : note ? (
          <p role="status" className={styles.note}>
            {note}
          </p>
        ) : null}
        {lyrics.isError && (
          <p className={styles.problem}>
            <LyricsRetry lyrics={lyrics} />
          </p>
        )}
        {lyrics.progress && lyrics.lines.length > 0 && <span role="status" className={styles.note}>{lyrics.progress}</span>}
        {lyrics.isAiGenerated && !lyrics.progress && !lyrics.updateError && words && <span className={styles.note}>{text.aiTranscription}</span>}
        {lyrics.updateError && (
          <span role="status" className={styles.refresh}>
            <span>{text.updateFailed}</span>
            <button type="button" disabled={!!retryWait} onClick={lyrics.retry} title={userMessage(lyrics.updateError)}>
              {retryWait ? text.retryIn(retryWait) : text.checkAgain}
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
