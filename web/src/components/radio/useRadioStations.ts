"use client";

import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { startTrackListRadio } from "@/lib/radio";
import { userMessage } from "@/lib/userMessage";
import { usePlayerStore } from "@/store/player";
import type { Genre, Track } from "@/types";

/** The fixed mood stations; their tracks are only fetched when one is started. */
export const MOOD_STATIONS = [
  { tag: "chill", title: "Chill-Radio", hint: "Zurücklehnen und durchatmen", tone: "gradient-teal" },
  { tag: "focus", title: "Fokus-Radio", hint: "Konzentriert bleiben", tone: "gradient-blue" },
  { tag: "workout", title: "Workout-Radio", hint: "Tempo für Training und Lauf", tone: "gradient-orange" },
  { tag: "party", title: "Party-Radio", hint: "Laut, hell, tanzbar", tone: "gradient-pink" },
] as const;

export type MoodStation = (typeof MOOD_STATIONS)[number];

/** The Entdecken shelf a station lives on; a start failure is shown on that shelf. */
export type RadioShelf = "personal" | "mood" | "genre";

/** A station that could not start, with the shelf and the tile that was tapped. */
export interface RadioStartError {
  shelf: RadioShelf;
  /** The `stationKey` of the tapped tile, which marks itself as failed. */
  key: string;
  message: string;
}

/**
 * Queue labels the stations play under. The player names its queue with them,
 * which is how a tile recognises that its station is the one on air.
 */
export const stationLabel = {
  personal: (track: Track) => `Radio – ${track.title}`,
  mood: (station: MoodStation) => station.title,
  genre: (genre: Genre) => `${genre.name}-Radio`,
};

/** Single-flight starting keys, one per station. */
export const stationKey = {
  personal: (track: Track) => `personal:${track.id}`,
  mood: (station: MoodStation) => `mood:${station.tag}`,
  genre: (genre: Genre) => `genre:${genre.id}`,
};

export interface RadioStations {
  /** The station that is being started, or null. Every other station waits. */
  startingKey: string | null;
  /** The queue label of the station that is being started, for the on-air line. */
  startingLabel: string | null;
  startError: RadioStartError | null;
  dismissStartError: () => void;
  startPersonal: (track: Track) => void;
  startMood: (station: MoodStation) => void;
  startGenre: (genre: Genre) => void;
}

/**
 * Play a fetched station. Nothing changes in the player before this point, so
 * a failed start leaves the station that was on air playing and marked.
 * With a `seed`, the seed track opens the station and the fetched tracks
 * follow it without duplicates.
 */
function playFetchedStation(tracks: unknown, label: string, session: number, seed?: Track) {
  if (!Array.isArray(tracks)) {
    throw new Error(`Die Antwort für ${label} enthält keine gültige Titelliste.`);
  }
  // Explicit playback elsewhere owns the player after it changes the session.
  if (usePlayerStore.getState().radioSession !== session) return;
  const seen = new Set(seed ? [String(seed.id)] : []);
  const fresh = seed
    ? tracks.filter((item: Track) => {
        const id = String(item.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
    : tracks;
  if (!fresh.length) throw new Error("Für dieses Radio wurden keine Titel gefunden.");
  startTrackListRadio(seed ? [seed, ...fresh] : fresh, label);
}

interface Starting {
  key: string;
  label: string;
}

/**
 * Everything the radio shelves on Entdecken share: one single-flight starter
 * for personal, mood and genre stations, and the last start failure together
 * with the shelf it belongs to, so the page shows it where the user tapped.
 * A start fetches first and only then replaces the queue, so the player (and
 * the on-air line) keep the current station until the new one is ready.
 */
export function useRadioStations(): RadioStations {
  const [starting, setStarting] = useState<Starting | null>(null);
  const [startError, setStartError] = useState<RadioStartError | null>(null);
  // A ref reserves the request immediately, including clicks before React rerenders.
  const startingRef = useRef<string | null>(null);

  async function start(shelf: RadioShelf, key: string, label: string, run: (session: number) => Promise<void>) {
    if (startingRef.current !== null) return;
    startingRef.current = key;
    setStarting({ key, label });
    setStartError(null);
    const session = usePlayerStore.getState().claimRadioSession();
    try {
      await run(session);
    } catch (cause) {
      const detail = userMessage(cause);
      setStartError({ shelf, key, message: `${label} konnte nicht gestartet werden: ${detail}` });
    } finally {
      startingRef.current = null;
      setStarting(null);
    }
  }

  return {
    startingKey: starting?.key ?? null,
    startingLabel: starting?.label ?? null,
    startError,
    dismissStartError: () => setStartError(null),
    startPersonal: (track) => {
      const label = stationLabel.personal(track);
      void start("personal", stationKey.personal(track), label, async (session) => {
        playFetchedStation(await api.radio(String(track.id)), label, session, track);
      });
    },
    startMood: (station) => {
      void start("mood", stationKey.mood(station), station.title, async (session) => {
        playFetchedStation(await api.homeMood(station.tag), station.title, session);
      });
    },
    startGenre: (genre) => {
      const label = stationLabel.genre(genre);
      void start("genre", stationKey.genre(genre), label, async (session) => {
        const detail = await api.genreChart(String(genre.id));
        if (detail === null || typeof detail !== "object") {
          throw new Error(`Die Antwort für ${label} enthält keine gültige Titelliste.`);
        }
        playFetchedStation(detail.tracks, label, session);
      });
    },
  };
}

/** The radio queue that is loaded right now (playing or paused), or null. */
export function useOnAirStation(): { label: string; playing: boolean } | null {
  const label = usePlayerStore((state) => (state.radioActive ? state.queueContext : null));
  const playing = usePlayerStore((state) => state.isPlaying);
  return label === null ? null : { label, playing };
}
