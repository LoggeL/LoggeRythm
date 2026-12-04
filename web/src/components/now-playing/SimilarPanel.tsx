"use client";

import { useQuery } from "@tanstack/react-query";
import { usePlayerStore } from "@/store/player";
import { api } from "@/lib/api";
import { startTrackListRadio } from "@/lib/radio";
import { PlayIcon, PlusIcon } from "@/components/icons";
import QueryError from "@/components/ui/QueryError";
import type { Track } from "@/types";
import { Act, Headliner, Programme, Silence } from "./Programme";
import styles from "./fullscreen.module.css";

/** "Ähnlich" of the fullscreen player: a programme of song radio for the current track. */
export default function SimilarPanel({ seedId, onClose }: { seedId: string | number; onClose: () => void }) {
  const playQueue = usePlayerStore((s) => s.playQueue);
  const setRadioActive = usePlayerStore((s) => s.setRadioActive);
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
    if (startIndex === 0) {
      startTrackListRadio(tracks, "Ähnliche Titel");
      return;
    }
    playQueue(tracks, startIndex, "Ähnliche Titel");
    setRadioActive(true);
  }

  const add = (track: Track) => (
    <button
      type="button"
      onClick={() => addToQueue(track)}
      aria-label={`${track.title} zur Warteschlange hinzufügen`}
      title="Zur Warteschlange hinzufügen"
      className="action-icon h-11 w-11"
    >
      <PlusIcon width={20} height={20} />
    </button>
  );

  return (
    <Programme
      heading="Ähnliche Titel"
      actions={
        tracks && tracks.length > 0 && (
          <button type="button" onClick={() => playSimilarRadio(0)} className={styles.pill}>
            <PlayIcon width={14} height={14} />
            Alle abspielen
          </button>
        )
      }
    >
      <div className={styles.dark}>
        <QueryError label="Ähnliche Titel" query={query} />
      </div>
      {query.isLoading && (
        <div role="status" aria-label="Ähnliche Titel werden geladen" className={styles.actsSkeleton}>
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} />
          ))}
        </div>
      )}
      {tracks && tracks.length === 0 && <Silence headline="Nichts Ähnliches gefunden" />}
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
