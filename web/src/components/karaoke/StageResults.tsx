"use client";

import type { ReactNode, Ref } from "react";
import type { KaraokeScoreSnapshot } from "@/lib/karaoke/scoring";
import type { KaraokeStatusResponse, Track } from "@/types";
import { useStrings } from "@/hooks/useStrings";
import { formatNumber } from "@/lib/i18n";
import { trackArtistLabel } from "@/lib/trackArtists";
import Cover from "@/components/ui/Cover";
import { CheckIcon, NextIcon, QueueIcon, RefreshIcon, StatusIcon } from "@/components/icons";
import { stageStrings } from "./stageStrings";
import styles from "./karaoke.module.css";

function Stat({ label, golden = false, children }: { label: string; golden?: boolean; children: ReactNode }) {
  return (
    <div className={styles.statTile}>
      <dt className={styles.scoreLabel}>{label}</dt>
      <dd className={styles.statTileValue} data-golden={golden || undefined}>
        {children}
      </dd>
    </div>
  );
}

export interface NextSong {
  track: Track;
  status: KaraokeStatusResponse | undefined;
  ready: boolean;
}

function NextSongCard({ next }: { next: NextSong }) {
  const s = useStrings(stageStrings).results;
  const { track, status, ready } = next;
  return (
    <div className={styles.resultsNextCard}>
      <Cover src={track.cover} className="h-11 w-11 shrink-0 rounded-md" />
      <div className="min-w-0 flex-1">
        <p className="label-mono">{s.next}</p>
        <p className="truncate text-sm font-semibold text-foreground">{track.title}</p>
        <p className="truncate text-xs text-muted">{trackArtistLabel(track)}</p>
      </div>
      {ready ? (
        <span className={`${styles.queuePill} ${styles.queuePillReady}`}>
          <CheckIcon width={11} height={11} />
          {s.ready}
        </span>
      ) : status?.status === "preparing" ? (
        <span className={`${styles.queuePill} ${styles.queuePillPreparing}`}>
          {s.percent(Math.max(0, Math.min(100, Math.round((status.progress || 0) * 100))))}
        </span>
      ) : status?.status === "queued" ? (
        <span className={`${styles.queuePill} ${styles.queuePillQueued}`}>{s.waiting}</span>
      ) : null}
    </div>
  );
}

/** End-of-song summary over the stage. `children` holds the phrase feedback of a scored take. */
export default function StageResults({
  ref,
  track,
  results,
  evaluated,
  next,
  hasRecording,
  onReview,
  onNext,
  onRestart,
  onOpenQueue,
  onClose,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  track: Track;
  results: KaraokeScoreSnapshot;
  evaluated: boolean;
  next: NextSong | null;
  hasRecording: boolean;
  onReview: () => void;
  onNext: (track: Track) => void;
  onRestart: () => void;
  onOpenQueue?: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const strings = useStrings(stageStrings);
  const s = strings.results;
  return (
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={s.label} className={styles.resultsOverlay}>
      <div className={styles.resultsCard}>
        <div>
          <h2 className={styles.heroTitle}>{track.title}</h2>
          <p className="mt-1 text-sm text-muted">{trackArtistLabel(track)}</p>
        </div>
        {evaluated ? (
          <>
            <div className="flex items-center gap-4">
              <div className={styles.gradeBadge} data-grade={results.rating} role="img" aria-label={s.rating(results.rating)}>
                {results.rating}
              </div>
              <p className="font-display text-4xl font-extrabold tracking-tight tabular-nums">
                {formatNumber(results.score)}
                <span className="block text-sm font-normal tracking-normal text-muted">{s.outOf}</span>
              </p>
            </div>
            <dl className={styles.statsGrid}>
              <Stat label={s.accuracy}>{Math.round(results.accuracy * 100)}%</Stat>
              <Stat label={s.bestStreak}>{s.noteCount(results.maxCombo)}</Stat>
              <Stat label={s.hit}>
                {results.notesHit} / {results.totalNotes}
              </Stat>
              <Stat label={s.golden} golden>
                {results.goldenHits} / {results.totalGolden}
              </Stat>
            </dl>
            {children}
          </>
        ) : (
          <p className="text-sm text-muted">{s.notScored}</p>
        )}

        {next && <NextSongCard next={next} />}

        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          {next && (
            <button type="button" onClick={() => onNext(next.track)} className={styles.ctaPrimary}>
              <NextIcon width={16} height={16} />
              {s.singNext}
            </button>
          )}
          <button type="button" onClick={onRestart} className={next ? "action-secondary min-h-11 px-4 text-sm" : styles.ctaPrimary}>
            <RefreshIcon width={16} height={16} />
            {s.singAgain}
          </button>
          {hasRecording && (
            <button type="button" onClick={onReview} className="action-secondary min-h-11 px-4 text-sm">
              <StatusIcon width={15} height={15} />
              {strings.recording.listen}
            </button>
          )}
          {!next && onOpenQueue && (
            <button type="button" onClick={onOpenQueue} className="action-secondary min-h-11 px-4 text-sm">
              <QueueIcon width={15} height={15} />
              {s.openQueue}
            </button>
          )}
          <button type="button" data-dialog-autofocus onClick={onClose} className="action-secondary min-h-11 px-5 text-sm">
            {strings.close}
          </button>
        </div>
      </div>
    </div>
  );
}
