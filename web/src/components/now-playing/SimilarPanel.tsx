"use client";

import { useQuery } from "@tanstack/react-query";
import { usePlayerStore } from "@/store/player";
import { api } from "@/lib/api";
import { startTrackListRadio } from "@/lib/radio";
import { radioHref } from "@/lib/radioStation";
import { PlayIcon, PlusIcon } from "@/components/icons";
import QueryError from "@/components/ui/QueryError";
import { useStrings } from "@/hooks/useStrings";
import type { Track } from "@/types";
import { Act, Headliner, Programme, Silence } from "./Programme";
import { programmeStrings } from "./programmeStrings";
import styles from "./fullscreen.module.css";

/** "Ähnlich" of the fullscreen player: a programme of song radio for the current track. */
export default function SimilarPanel({ seedId, onClose }: { seedId: string | number; onClose: () => void }) {
  const text = useStrings(programmeStrings);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const query = useQuery({
    queryKey: ["similar-tracks", seedId],
    queryFn: () => api.radio(String(seedId)),
    enabled: !!seedId,
    staleTime: 15 * 60_000,
  });
  const tracks = query.data;

  function playSimilarRadio(startIndex = 0) {
    if (!tracks || tracks.length === 0) return;
    startTrackListRadio(tracks, text.similar, startIndex, radioHref("song", seedId));
  }

  const add = (track: Track) => (
    <button
      type="button"
      onClick={() => addToQueue(track)}
      aria-label={text.addTrackToQueue(track.title)}
      title={text.addToQueue}
      className="action-icon h-11 w-11"
    >
      <PlusIcon width={20} height={20} />
    </button>
  );

  return (
    <Programme
      heading={text.similar}
      actions={
        tracks && tracks.length > 0 && (
          <button type="button" onClick={() => playSimilarRadio(0)} className={styles.pill}>
            <PlayIcon width={14} height={14} />
            {text.playAll}
          </button>
        )
      }
    >
      <div className={styles.dark}>
        <QueryError label={text.similar} query={query} />
      </div>
      {query.isLoading && (
        <div role="status" aria-label={text.similarLoading} className={styles.actsSkeleton}>
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} />
          ))}
        </div>
      )}
      {tracks && tracks.length === 0 && <Silence headline={text.nothingSimilar} />}
      {tracks && tracks.length > 0 && (
        <div data-np-scroll className={styles.runningOrder}>
          <Headliner track={tracks[0]} onPlay={() => playSimilarRadio(0)} onNavigate={onClose}>
            {add(tracks[0])}
          </Headliner>
          <div data-np-scroll className={styles.acts}>
            <ul>
              {tracks.slice(1).map((track, i) => (
                <Act key={`${track.id}-${i}`} number={i + 2} track={track} onPlay={() => playSimilarRadio(i + 1)} onNavigate={onClose}>
                  {add(track)}
                </Act>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Programme>
  );
}
