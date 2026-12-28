"use client";

import type { Track } from "@/types";
import { usePlayerStore, currentTrack } from "@/store/player";
import { groupUpcomingContextRuns, resolveQueueTailMode } from "@/lib/autoRadio";
import { PlayIcon, PauseIcon, QueueIcon, ChevronDownIcon, RadioIcon, SparklesIcon } from "@/components/icons";
import CacheMarker from "@/components/CacheMarker";
import KaraokeMarker from "@/components/karaoke/KaraokeMarker";
import TrackTitle from "@/components/TrackTitle";
import ArtistLinks from "@/components/ArtistLinks";
import EqualizerBars from "@/components/EqualizerBars";
import Cover from "@/components/ui/Cover";
import QueueItem from "./QueueItem";
import QueueAutoRadioFooter from "./QueueAutoRadioFooter";
import { useQueueReorder } from "./useQueueReorder";

interface Entry {
  track: Track;
  index: number;
}

/** Upcoming tracks split into the listener's own picks and the play context, plus played session history. */
export function useUpcomingQueue() {
  const queue = usePlayerStore((s) => s.queue);
  const origins = usePlayerStore((s) => s.origins);
  const index = usePlayerStore((s) => s.index);
  const previous: Entry[] = queue.map((track, i) => ({ track, index: i })).filter((entry) => index > 0 && entry.index < index);
  const upcoming: Entry[] = queue.map((track, i) => ({ track, index: i })).filter((entry) => entry.index > index);
  return {
    previous,
    upcoming,
    manual: upcoming.filter((entry) => origins[entry.index] === "manual"),
    context: upcoming.filter((entry) => origins[entry.index] !== "manual"),
  };
}

function NowPlayingCard({ track, onNavigate, offlineOnly }: { track: Track; onNavigate?: () => void; offlineOnly: boolean }) {
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const toggle = usePlayerStore((s) => s.toggle);
  return (
    <section aria-label="Jetzt läuft" className="mb-5 px-2">
      <h3 className="mb-2 px-1 text-xs font-semibold text-muted">Jetzt läuft</h3>
      <div
        className="flex items-center gap-3 rounded-xl border border-white/12 bg-[#0f0e11]/62 p-2.5 backdrop-blur-sm"
        style={{ backgroundImage: "linear-gradient(100deg, rgb(var(--ambient) / 0.26), rgb(var(--ambient) / 0.07))" }}
      >
        <Cover src={track.cover} className="h-12 w-12 rounded-lg" />
        <div className="min-w-0 flex-1">
          <TrackTitle linked={!offlineOnly} track={track} onNavigate={onNavigate} className="block truncate text-sm font-semibold hover:underline" />
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
            <EqualizerBars height={12} isPlaying={isPlaying} />
            {!offlineOnly && <CacheMarker trackId={track.id} />}
            {!offlineOnly && <KaraokeMarker track={track} />}
            <ArtistLinks linked={!offlineOnly} track={track} onNavigate={onNavigate} className="truncate text-xs text-muted" linkClassName="hover:text-foreground hover:underline" />
          </div>
        </div>
        <button type="button" onClick={toggle} aria-label={isPlaying ? "Pause" : "Abspielen"} className="action-icon">
          {isPlaying ? <PauseIcon width={18} height={18} /> : <PlayIcon width={18} height={18} />}
        </button>
      </div>
    </section>
  );
}

/**
 * The queue's content: the playing track, the listener's own next picks and
 * the rest of the play context. Shared by the docked queue panel and the
 * fullscreen player.
 */
export default function QueueList({
  onNavigate,
  offlineOnly = false,
}: {
  onNavigate?: () => void;
  offlineOnly?: boolean;
}) {
  const cur = usePlayerStore(currentTrack);
  const queueContext = usePlayerStore((s) => s.queueContext);
  const radioActive = usePlayerStore((s) => s.radioActive);
  const autoRadioEnabled = usePlayerStore((s) => s.autoRadioEnabled);
  const repeat = usePlayerStore((s) => s.repeat);
  const sleepAfterTrack = usePlayerStore((s) => s.sleepAfterTrack);
  const suppressLocalAudio = usePlayerStore((s) => s.suppressLocalAudio);
  const partyActive = usePlayerStore((s) => s.partyBridge !== null);
  const remoteActive = usePlayerStore((s) => s.remoteBridge !== null);
  const jumpTo = usePlayerStore((s) => s.jumpTo);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const removeSuggestions = usePlayerStore((s) => s.pruneUpcomingSmartShuffle);
  const { previous, upcoming, manual, context } = useUpcomingQueue();
  const suggestions = queueContext !== null && !partyActive && !remoteActive
    ? context.filter(({ track }) => track.recommended_for === queueContext).length
    : 0;
  const reorder = useQueueReorder();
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

  const renderSection = (
    key: string,
    title: string,
    entries: Entry[],
    options?: { autoRadio?: boolean; subtitle?: string | null },
  ) =>
    entries.length > 0 && (
      <section key={key} aria-label={title} className="mb-5 px-0.5">
        <div className="mb-1.5 px-3">
          <h3 className="flex items-baseline justify-between gap-3 text-xs font-semibold text-muted">
            <span className={`inline-flex min-w-0 items-center gap-1.5 ${options?.autoRadio ? "text-accent-soft" : ""}`}>
              {options?.autoRadio && <RadioIcon width={13} height={13} aria-hidden="true" className="shrink-0" />}
              <span className="truncate">{title}</span>
            </span>
            <span className="shrink-0 font-normal tabular-nums text-subtle">{entries.length}</span>
          </h3>
          {options?.subtitle && (
            <p className="mt-0.5 truncate text-[11px] text-subtle">{options.subtitle}</p>
          )}
        </div>
        <ul className="flex flex-col">
          {entries.map(({ track, index }) => (
            <QueueItem
              offlineOnly={offlineOnly}
              key={`${track.id}-${index}`}
              track={track}
              index={index}
              next={index === upcoming[0]?.index}
              dragging={reorder.dragIndex === index}
              dropEdge={reorder.dropEdge(index)}
              dragProps={reorder.rowProps(index)}
              canMoveUp={reorder.canMove(index, index - 1)}
              canMoveDown={reorder.canMove(index, index + 1)}
              onMove={(delta) => reorder.moveBy(index, delta)}
              onPlay={() => jumpTo(index)}
              onRemove={() => removeFromQueue(index)}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
      </section>
    );

  return (
    <div data-queue-list>
      {cur && <NowPlayingCard offlineOnly={offlineOnly} track={cur} onNavigate={onNavigate} />}
      {suggestions > 0 && (
        <section aria-label="Smart Shuffle" className="mx-2 mb-4 flex flex-wrap items-center justify-between gap-x-2 rounded-xl border border-accent/20 bg-accent/5 px-3 py-1">
          <div className="py-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-accent-soft">
              <SparklesIcon width={14} height={14} aria-hidden="true" />
              Smart Shuffle
            </h3>
            <p className="mt-0.5 text-xs text-muted" role="status">
              {suggestions === 1 ? "1 Empfehlung" : `${suggestions} Empfehlungen`}
            </p>
          </div>
          <button
            type="button"
            className="min-h-11 rounded-lg px-2 text-xs font-semibold hover:bg-white/10"
            onClick={removeSuggestions}
            aria-label="Kommende Smart-Shuffle-Empfehlungen entfernen"
            title="Nur kommende Empfehlungen aus Smart Shuffle entfernen"
          >
            Entfernen
          </button>
        </section>
      )}
      {renderSection("manual", "Deine nächsten Titel", manual)}
      {contextRuns.map((run, runIndex) =>
        run.kind === "auto-radio"
          ? renderSection(`auto-radio-${runIndex}`, "Auto-Radio", run.entries, {
              autoRadio: true,
              subtitle: run.seedLabel ? `Automatisch vorgeschlagen · ähnlich zu „${run.seedLabel}“` : "Automatisch vorgeschlagen",
            })
          : renderSection(`context-${runIndex}`, queueContext ? `Aus ${queueContext}` : "Weitere Titel", run.entries),
      )}
      {upcoming.length === 0 && (cur === null || tailMode === null) && (
        <div className="mx-2 flex flex-col items-center rounded-xl border border-dashed border-border px-5 py-8 text-center">
          <span className="mb-3 grid h-12 w-12 place-items-center rounded-full bg-white/[0.06] text-muted">
            <QueueIcon width={22} height={22} />
          </span>
          <p className="text-sm font-semibold">{cur ? "Danach ist Stille" : "Bereit für Musik"}</p>
          <p className="mt-1 max-w-[16rem] text-sm leading-relaxed text-muted">
            {cur
              ? "Füge Titel über das Titelmenü („Zur Warteschlange“) hinzu oder starte ein Album oder eine Playlist."
              : "Wähle einen Titel – hier siehst du dann, was als Nächstes läuft."}
          </p>
        </div>
      )}
      <QueueAutoRadioFooter offlineOnly={offlineOnly} onNavigate={onNavigate} />
      {previous.length > 0 && (
        <details className="group mt-4 px-0.5">
          <summary className="label-mono flex cursor-pointer list-none items-center justify-between gap-2 border-t border-hairline px-3 py-3 text-muted hover:text-foreground [&::-webkit-details-marker]:hidden">
            <span>Bereits gespielt ({previous.length})</span>
            <ChevronDownIcon width={16} height={16} className="transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <ul className="mt-1 flex flex-col opacity-80">
            {[...previous].reverse().map(({ track, index }) => (
              <QueueItem
                offlineOnly={offlineOnly}
                key={`prev-${track.id}-${index}`}
                track={track}
                index={index}
                dragging={false}
                dropEdge={null}
                dragProps={reorder.rowProps(index)}
                canMoveUp={false}
                canMoveDown={false}
                onMove={() => {}}
                onPlay={() => jumpTo(index)}
                onRemove={() => removeFromQueue(index)}
                onNavigate={onNavigate}
              />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
