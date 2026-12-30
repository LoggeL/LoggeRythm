"use client";

import { useEffect, useRef, useState } from "react";
import { VolumeIcon, VolumeMutedIcon } from "@/components/icons";
import type { KaraokeSongFilter } from "@/lib/karaoke/library";
import { playReferenceTone } from "@/lib/karaoke/referenceTone";
import { midiToNoteName } from "@/lib/karaoke/scoring";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import { useStrings } from "@/hooks/useStrings";
import { songbookStrings } from "./songbookStrings";
import styles from "./studio.module.css";

type Bounds = Pick<KaraokeSongFilter, "lowest" | "highest">;

// Offer C1 to C7, with either limit optional for singers who know just one end of their range.
const notes = Array.from({ length: 73 }, (_, index) => 24 + index);

export default function RangeFilter({ lowest, highest, onChange }: Bounds & {
  onChange: (selection: Bounds) => void;
}) {
  const s = useStrings(songbookStrings).rangeFilter;
  const stageOpen = useKaraokeQueueStore((s) => s.stageTrack !== null);
  const volume = usePlayerStore((s) => s.muted ? 0 : s.volume);
  const [playing, setPlaying] = useState<keyof Bounds | null>(null);
  const preview = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => preview.current?.abort();
  }, [lowest, highest, volume, stageOpen]);

  async function listen(key: keyof Bounds, midi: number) {
    preview.current?.abort();
    const current = new AbortController();
    preview.current = current;
    setPlaying(key);
    try {
      await playReferenceTone(midi, volume, current.signal);
    } catch (error) {
      if (!current.signal.aborted || error !== current.signal.reason) {
        toast.error(s.toneFailed(error instanceof Error ? error.message : String(error)));
      }
    } finally {
      if (preview.current === current) {
        preview.current = null;
        setPlaying(null);
      }
    }
  }

  return (
    <fieldset id="karaoke-range" className={styles.rangeControls}>
      <legend className="sr-only">{s.legend}</legend>
      {(["lowest", "highest"] as const).map((key) => {
        const name = key === "lowest" ? s.lowest : s.highest;
        const selected = key === "lowest" ? lowest : highest;
        const description = s.listen(name, selected === null ? null : midiToNoteName(selected));
        return (
          <div className={styles.rangeNote} key={key}>
            <label htmlFor={`karaoke-${key}`}>{name}</label>
            <select
              id={`karaoke-${key}`}
              value={selected ?? ""}
              onChange={({ target }) => onChange({ lowest, highest, [key]: target.value === "" ? null : Number(target.value) })}
            >
              <option value="">{s.any}</option>
              {notes.map((midi) => (
                <option
                  key={midi}
                  value={midi}
                  disabled={key === "lowest" ? highest !== null && midi > highest : lowest !== null && midi < lowest}
                >
                  {midiToNoteName(midi)}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={selected === null || volume === 0 || stageOpen}
              onClick={() => selected !== null && void listen(key, selected)}
              title={description}
              aria-label={description}
              data-playing={playing === key}
            >
              {volume === 0
                ? <VolumeMutedIcon width={17} height={17} aria-hidden />
                : <VolumeIcon width={17} height={17} aria-hidden />}
            </button>
          </div>
        );
      })}
      <p>{s.hint}</p>
      {volume === 0 && <p>{s.muted}</p>}
    </fieldset>
  );
}
