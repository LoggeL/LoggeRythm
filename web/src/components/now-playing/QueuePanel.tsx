"use client";

import { usePlayerStore, currentTrack } from "@/store/player";
import { openSaveAsPlaylist } from "@/store/saveAsPlaylist";
import { useMe } from "@/hooks/useAuth";
import { groupUpcomingContextRuns, resolveQueueTailMode } from "@/lib/autoRadio";
import { ChevronDownIcon, CloseIcon, SavePlaylistIcon } from "@/components/icons";
import { useUpcomingQueue } from "@/components/queue/QueueList";
import PreloadHint from "@/components/queue/PreloadHint";
import QueueAutoRadioFooter from "@/components/queue/QueueAutoRadioFooter";
import { useClearQueueWithUndo } from "@/components/queue/useClearQueueWithUndo";
import { useQueueReorder } from "@/components/queue/useQueueReorder";
import { queueStrings } from "@/components/queue/queueStrings";
import { useStrings } from "@/hooks/useStrings";
import { Act, Headliner, Programme, Silence, type QueuedAct } from "./Programme";
import { programmeStrings } from "./programmeStrings";
import styles from "./fullscreen.module.css";

/**
 * "Folgt" of the fullscreen player: the queue as the night's programme, the
 * next track as its headliner. Edits the same queue as the docked panel.
 */
export default function QueuePanel({
  onClose,
  offlineOnly = false,
}: {
  onClose: () => void;
  offlineOnly?: boolean;
}) {
  const text = useStrings(queueStrings);
  const programme = useStrings(programmeStrings);
  const { data: me } = useMe();
  const cur = usePlayerStore(currentTrack);
  const queue = usePlayerStore((s) => s.queue);
  const queueContext = usePlayerStore((s) => s.queueContext);
  const radioActive = usePlayerStore((s) => s.radioActive);
  const autoRadioEnabled = usePlayerStore((s) => s.autoRadioEnabled);
  const autoRadioLoading = usePlayerStore((s) => s.autoRadioLoading);
  const repeat = usePlayerStore((s) => s.repeat);
  const sleepAfterTrack = usePlayerStore((s) => s.sleepAfterTrack);
  const suppressLocalAudio = usePlayerStore((s) => s.suppressLocalAudio);
  const partyActive = usePlayerStore((s) => s.partyBridge !== null);
  const remoteActive = usePlayerStore((s) => s.remoteBridge !== null);
  const jumpTo = usePlayerStore((s) => s.jumpTo);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const { previous, upcoming, manual, context } = useUpcomingQueue();
  const reorder = useQueueReorder();
  const clearing = useClearQueueWithUndo();
  const head = upcoming.length > 0 ? upcoming[0] : null;
  const contextRuns = groupUpcomingContextRuns(context);
  const tailMode = resolveQueueTailMode({
    hasCurrentTrack: cur !== null,
    radioActive,
    autoRadioEnabled,
    repeat,
    sleepAfterTrack,
    suppressLocalAudio,
    partyActive,
    remoteActive,
    offlineOnly,
  });

  const queued = (index: number): QueuedAct => ({
    index,
    dragProps: reorder.rowProps(index),
    dragging: reorder.dragIndex === index,
    dropEdge: reorder.dropEdge(index),
    canMoveUp: reorder.canMove(index, index - 1),
    canMoveDown: reorder.canMove(index, index + 1),
    onMove: (delta) => reorder.moveBy(index, delta),
    onRemove: () => removeFromQueue(index),
  });

  const section = (key: string, title: string, entries: typeof upcoming) => {
    const rest = entries.filter((entry) => entry.index !== head?.index);
    if (rest.length === 0) return null;
    return (
      <section key={key} aria-label={title}>
        <h3 className={styles.actsTitle}>{title}</h3>
        <ul>
          {rest.map(({ track, index }) => (
            <Act
              offlineOnly={offlineOnly}
              key={`${track.id}-${index}`}
              number={upcoming.findIndex((entry) => entry.index === index) + 1}
              track={track}
              queued={queued(index)}
              onPlay={() => jumpTo(index)}
              onNavigate={onClose}
            />
          ))}
        </ul>
      </section>
    );
  };

  const played = previous.length > 0 && (
    <details className={styles.played}>
      <summary className={styles.actsTitle}>
        {text.played(previous.length)}
        <ChevronDownIcon width={16} height={16} aria-hidden="true" />
      </summary>
      <ul>
        {[...previous].reverse().map(({ track, index }) => (
          <Act offlineOnly={offlineOnly} key={`prev-${track.id}-${index}`} track={track} onPlay={() => jumpTo(index)} onNavigate={onClose}>
            <button type="button" onClick={() => removeFromQueue(index)} aria-label={text.removeTrack(track.title)} title={text.remove} className="action-icon h-10 w-9">
              <CloseIcon width={16} height={16} />
            </button>
          </Act>
        ))}
      </ul>
    </details>
  );

  return (
    <Programme
      heading={
        upcoming.length === 0 && autoRadioLoading
          ? text.autoRadioLoading
          : programme.tracksFollow(upcoming.length)
      }
      actions={
        <>
          {!offlineOnly && me?.is_approved && queue.length > 0 && (
            <button
              type="button"
              onClick={() =>
                openSaveAsPlaylist({
                  defaultName: text.playlistName(queueContext),
                  tracks: queue,
                })
              }
              className={styles.pill}
            >
              <SavePlaylistIcon width={15} height={15} />
              {text.saveAsPlaylist}
            </button>
          )}
          {clearing.undo ? (
            <button type="button" onClick={clearing.undo} className={styles.pill}>
              {programme.undoClear}
            </button>
          ) : (
            clearing.canClear &&
            upcoming.length > 0 && (
              <button type="button" onClick={clearing.clear} className={styles.pill}>
                {text.clear}
              </button>
            )
          )}
        </>
      }
    >
      {head ? (
        <div data-queue-list data-np-scroll className={styles.runningOrder}>
          <Headliner
            offlineOnly={offlineOnly}
            track={head.track}
            queued={queued(head.index)}
            onPlay={() => jumpTo(head.index)}
            onNavigate={onClose}
          >
            {!offlineOnly && <PreloadHint trackId={head.track.id} />}
          </Headliner>
          <div data-np-scroll className={styles.acts}>
            {section("manual", text.yourNext, manual)}
            {contextRuns.map((run, runIndex) =>
              run.kind === "auto-radio"
                ? section(
                    `auto-radio-${runIndex}`,
                    run.seedLabel ? programme.autoRadioLike(run.seedLabel) : text.autoRadio,
                    run.entries,
                  )
                : section(
                    `context-${runIndex}`,
                    queueContext ? text.from(queueContext) : text.more,
                    run.entries,
                  ),
            )}
            <QueueAutoRadioFooter variant="poster" offlineOnly={offlineOnly} onNavigate={onClose} />
            {played}
          </div>
        </div>
      ) : (
        <div data-queue-list data-np-scroll className={styles.acts}>
          {tailMode === "auto-radio" || tailMode === "radio" ? (
            <>
              {autoRadioLoading && (
                <div role="status" aria-label={programme.autoRadioLoading} className={styles.actsSkeleton}>
                  {Array.from({ length: 4 }, (_, i) => (
                    <span key={i} />
                  ))}
                </div>
              )}
              <QueueAutoRadioFooter variant="poster" offlineOnly={offlineOnly} onNavigate={onClose} />
            </>
          ) : (
            <>
              <Silence headline={text.silenceTitle}>
                <p className={styles.note}>{programme.silenceHint}</p>
              </Silence>
              <QueueAutoRadioFooter variant="poster" offlineOnly={offlineOnly} onNavigate={onClose} />
            </>
          )}
          {played}
        </div>
      )}
    </Programme>
  );
}
