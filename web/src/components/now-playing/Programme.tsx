"use client";

import { useState, type ReactNode } from "react";
import type { Track } from "@/types";
import { formatTime } from "@/lib/format";
import { hiResCover } from "@/lib/cover";
import ArtistLinks from "@/components/ArtistLinks";
import CacheMarker from "@/components/CacheMarker";
import KaraokeMarker from "@/components/karaoke/KaraokeMarker";
import TrackContext from "@/components/TrackContext";
import TrackTitle from "@/components/TrackTitle";
import Cover from "@/components/ui/Cover";
import { ChevronDownIcon, CloseIcon, MoreIcon, PlayIcon, RadioIcon, SparklesIcon } from "@/components/icons";
import type { DropEdge, QueueRowDragProps } from "@/components/queue/useQueueReorder";
import { queueStrings } from "@/components/queue/queueStrings";
import { useStrings } from "@/hooks/useStrings";
import PosterType from "./PosterType";
import { programmeStrings } from "./programmeStrings";
import styles from "./fullscreen.module.css";

/** Reordering and removal of a queued act; similar tracks have neither. */
export interface QueuedAct {
  /** Position in the full queue. */
  index: number;
  dragProps: QueueRowDragProps;
  dragging: boolean;
  dropEdge: DropEdge | null;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}

interface ActProps {
  offlineOnly?: boolean;
  track: Track;
  onPlay: () => void;
  /** Called when a title/artist link navigates away (closes the player). */
  onNavigate: () => void;
  queued?: QueuedAct;
  /** Further buttons at the end of the act. */
  children?: ReactNode;
}

/** The programme sheet of the fullscreen player: a headline row and the bill below. */
export function Programme({ heading, actions, children }: { heading: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.programme}>
      <div className={styles.programmeHead}>
        <h2>{heading}</h2>
        <div>{actions}</div>
      </div>
      {children}
    </div>
  );
}

/** Nothing on the bill, said as large as a poster says anything. */
export function Silence({ headline, children }: { headline: string; children?: ReactNode }) {
  return (
    <div className={styles.silence}>
      <div className={styles.headlinerType}>
        <PosterType words={headline.split(" ")} maxRows={3} />
      </div>
      {children}
    </div>
  );
}

function queueItemProps(track: Track, queued: QueuedAct | undefined, s: typeof queueStrings) {
  if (!queued) return {};
  return {
    ...queued.dragProps,
    tabIndex: 0,
    "data-queue-index": queued.index,
    "data-dragging": queued.dragging ? "true" : undefined,
    "data-drop": queued.dropEdge ?? undefined,
    "aria-label": s.row(track.title, track.artist, track.recommended_for ? "recommendation" : track.auto_radio_for ? "autoRadio" : null),
  };
}

/** Remove, and move buttons for devices without drag and drop. */
function QueueButtons({ track, queued }: { track: Track; queued: QueuedAct }) {
  const s = useStrings(queueStrings);
  const [moving, setMoving] = useState(false);
  return (
    <>
      {moving && (
        <>
          <button type="button" onClick={() => queued.onMove(-1)} disabled={!queued.canMoveUp} aria-label={s.moveUp(track.title)} className="action-icon h-10 w-9">
            <ChevronDownIcon className="rotate-180" width={18} height={18} />
          </button>
          <button type="button" onClick={() => queued.onMove(1)} disabled={!queued.canMoveDown} aria-label={s.moveDown(track.title)} className="action-icon h-10 w-9">
            <ChevronDownIcon width={18} height={18} />
          </button>
        </>
      )}
      <button type="button" onClick={queued.onRemove} aria-label={s.removeTrack(track.title)} title={s.remove} className="action-icon h-10 w-9">
        <CloseIcon width={16} height={16} />
      </button>
      <button type="button" onClick={() => setMoving((open) => !open)} aria-label={s.moveTrack(track.title)} aria-expanded={moving} className="action-icon h-10 w-8">
        <MoreIcon width={18} height={18} />
      </button>
    </>
  );
}

function Byline({ track, onNavigate, offlineOnly }: Pick<ActProps, "track" | "onNavigate" | "offlineOnly">) {
  const s = useStrings(queueStrings);
  const { autoRadioSuggestion } = useStrings(programmeStrings);
  return (
    <>
      {track.recommended_for && (
        <span title={s.recommendationFor(track.recommended_for)} className={styles.pick}>
          <SparklesIcon aria-hidden="true" width={11} height={11} />
          {s.recommendation}
        </span>
      )}
      {!track.recommended_for && track.auto_radio_for && (
        <span title={autoRadioSuggestion(track.auto_radio_for)} className={styles.pick}>
          <RadioIcon aria-hidden="true" width={11} height={11} />
          {s.autoRadio}
        </span>
      )}
      {!offlineOnly && <CacheMarker trackId={track.id} />}
      {!offlineOnly && <KaraokeMarker track={track} />}
      <ArtistLinks linked={!offlineOnly} track={track} onNavigate={onNavigate} className={styles.actArtist} linkClassName="hover:underline" />
    </>
  );
}

/** The track billed next: its sleeve, and its title set as poster type. */
export function Headliner({ track, onPlay, onNavigate, queued, children, offlineOnly }: ActProps) {
  const s = useStrings(queueStrings);
  return (
    <ul className={styles.headlinerSlot}>
      <li {...queueItemProps(track, queued, s)} className={styles.headliner}>
        <TrackContext disabled={offlineOnly} track={track} onRemove={queued?.onRemove} removeLabel={queued ? s.removeFromQueue : undefined} className="contents">
          <button type="button" onClick={onPlay} aria-label={s.playTrack(track.title)} className={styles.headlinerSleeve}>
            <Cover src={offlineOnly ? track.cover : hiResCover(track.cover)} className="h-full w-full" eager />
            <span aria-hidden="true">
              <PlayIcon width={34} height={34} />
            </span>
          </button>
          <div className={styles.headlinerType}>
            <PosterType key={String(track.id)} words={track.title.split(/\s+/).filter(Boolean)} maxRows={3} />
          </div>
          <div className={styles.headlinerLine}>
            <p>
              <Byline offlineOnly={offlineOnly} track={track} onNavigate={onNavigate} />
              <span className={styles.actDuration}>{formatTime(track.duration_sec)}</span>
            </p>
            <div className={styles.actButtons}>
              {queued && <QueueButtons track={track} queued={queued} />}
              {children}
            </div>
          </div>
        </TrackContext>
      </li>
    </ul>
  );
}

/** One line of the bill. */
export function Act({ number, track, onPlay, onNavigate, queued, children, offlineOnly }: ActProps & { number?: number }) {
  const s = useStrings(queueStrings);
  return (
    <li {...queueItemProps(track, queued, s)} className={styles.act}>
      <TrackContext disabled={offlineOnly} track={track} onRemove={queued?.onRemove} removeLabel={queued ? s.removeFromQueue : undefined} className="contents">
        <span aria-hidden="true" className={styles.actNumber}>{number === undefined ? "" : String(number).padStart(2, "0")}</span>
        <button type="button" onClick={onPlay} aria-label={s.playTrack(track.title)} className={styles.actCover}>
          <Cover src={track.cover} className="h-full w-full" />
          <span aria-hidden="true">
            <PlayIcon width={18} height={18} />
          </span>
        </button>
        <div className={styles.actName}>
          <TrackTitle linked={!offlineOnly} track={track} onNavigate={onNavigate} className={styles.actTitle} />
          <p>
            <Byline offlineOnly={offlineOnly} track={track} onNavigate={onNavigate} />
          </p>
        </div>
        <span className={styles.actDuration}>{formatTime(track.duration_sec)}</span>
        <div className={styles.actButtons}>
          {queued && <QueueButtons track={track} queued={queued} />}
          {children}
        </div>
      </TrackContext>
    </li>
  );
}
