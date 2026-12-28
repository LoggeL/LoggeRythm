import type { QueryClient } from "@tanstack/react-query";
import type { api } from "@/lib/api";
import type { Genre, Playlist, Track } from "@/types";

export const MOOD_STATIONS = [
  { tag: "chill", title: "Chill-Radio", hint: "Zurücklehnen und durchatmen", tone: "gradient-teal" },
  { tag: "focus", title: "Fokus-Radio", hint: "Konzentriert bleiben", tone: "gradient-blue" },
  { tag: "workout", title: "Workout-Radio", hint: "Tempo für Training und Lauf", tone: "gradient-orange" },
  { tag: "party", title: "Party-Radio", hint: "Laut, hell, tanzbar", tone: "gradient-pink" },
] as const;

export const stationLabel = {
  personal: (track: Track) => `Radio – ${track.title}`,
  genre: (genre: Genre) => `${genre.name}-Radio`,
};

type StationKind = "song" | "mood" | "genre" | "tag" | "playlist";
type Station = { kind: StationKind; id: string } | { kind: "liked" };
export type RadioPreview = {
  title: string;
  context: string;
  type: string;
  subtitle?: string;
  cover?: string;
  tracks: Track[];
};

export function radioHref(kind: StationKind, id: string | number) {
  return `/radio/${kind}/${encodeURIComponent(String(id))}`;
}

// Keep the selected song available on navigation. Reloads and shared URLs
// resolve the same id through the catalog, without needing a player queue.
export function rememberRadioSong(client: QueryClient, track: Track) {
  client.setQueryData(["radio-song", String(track.id)], track);
}

export function parseStation(parts: readonly string[]): Station | null {
  const [kind, value] = parts;
  if (kind === "liked" && parts.length === 1) return { kind };
  if (parts.length !== 2 || !value) return null;
  let id: string;
  try {
    id = decodeURIComponent(value);
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
  if (kind === "mood" && MOOD_STATIONS.some((s) => s.tag === id)) return { kind, id };
  if (kind === "tag" && id && id === id.trim() && id.length <= 120 && !/\p{Cc}/u.test(id) && id !== "." && id !== "..") return { kind, id };
  if (kind === "playlist" && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))) return { kind, id };
  if (kind === "genre" && /^\d{1,32}$/.test(id)) return { kind, id };
  if (kind === "song" && id.length <= 32 && /^0*[1-9]\d*$/.test(id)) return { kind, id };
  return null;
}

type RadioApi = Pick<typeof api, "radio" | "radioSeed" | "track" | "homeMood" | "genreProfile" | "genreChart" | "playlist" | "likes">;

function validTrack(track: Track): boolean {
  return !!track && typeof track.id === "string" && !!track.id.trim()
    && typeof track.title === "string" && !!track.title.trim()
    && typeof track.artist === "string" && Number.isFinite(track.duration_sec) && track.duration_sec >= 0;
}

function uniqueTracks(tracks: Track[], seed?: Track) {
  if (!Array.isArray(tracks) || !tracks.every(validTrack)) {
    throw new Error("Die Titelliste für dieses Radio ist ungültig.");
  }
  const seen = new Set(seed ? [seed.id] : []);
  const fresh = tracks.filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return seed && fresh.length > 0 ? [seed, ...fresh] : fresh;
}

async function fromLibrary(api: RadioApi, seeds: Track[], signal: AbortSignal) {
  signal.throwIfAborted();
  const ids = uniqueTracks(seeds).slice(0, 10).map((track) => track.id);
  if (!ids.length) return [];
  return uniqueTracks(await api.radioSeed({ track_ids: ids, limit: 30 }, signal));
}

/** Fetching a station never claims a radio session or touches playback. */
export async function loadRadio(
  station: Station, api: RadioApi, client: QueryClient, signal: AbortSignal,
): Promise<RadioPreview> {
  switch (station.kind) {
    case "song": {
      const { id } = station;
      const [song, tracks] = await Promise.all([
        client.getQueryData<Track>(["radio-song", id]) ?? client.getQueryData<Track>(["track", id]) ?? api.track(id, signal),
        api.radio(id, signal),
      ]);
      if (!validTrack(song) || song.id !== id) throw new Error("Der Starttitel für das Radio ist ungültig.");
      return {
        type: "Song-Radio", title: song.title, subtitle: song.artist, cover: song.cover,
        context: stationLabel.personal(song), tracks: uniqueTracks(tracks, song),
      };
    }
    case "genre": {
      const { id } = station;
      const [genre, chart] = await Promise.all([
        client.getQueryData<Genre[]>(["genres"])?.find((g) => String(g.id) === id) ?? api.genreProfile(id, signal),
        api.genreChart(id, signal),
      ]);
      if (String(genre.id) !== id || !genre.name?.trim()) throw new Error("Das Genre für dieses Radio ist ungültig.");
      return {
        type: "Genre-Radio", title: genre.name, cover: genre.picture,
        context: stationLabel.genre(genre), tracks: uniqueTracks(chart.tracks),
      };
    }
    case "tag":
    case "mood": {
      const mood = station.kind === "mood" ? MOOD_STATIONS.find((s) => s.tag === station.id) : undefined;
      const title = mood?.title ?? `${station.id}-Radio`;
      return {
        type: mood ? "Stimmungs-Radio" : "Künstler-Radio", title, context: title, subtitle: mood?.hint,
        tracks: uniqueTracks(await api.homeMood(station.id, signal)),
      };
    }
    case "playlist": {
      const { id } = station;
      const list = client.getQueryData<Playlist>(["playlist", id]) ?? await api.playlist(id, signal);
      if (String(list.id) !== id || !list.name?.trim()) throw new Error("Die Playlist für dieses Radio ist ungültig.");
      return {
        type: "Playlist-Radio", context: `Radio – ${list.name}`, title: list.name, cover: list.cover_url,
        tracks: await fromLibrary(api, list.tracks, signal),
      };
    }
    case "liked": {
      const songs = client.getQueryData<Track[]>(["likes"]) ?? await api.likes(signal);
      return {
        type: "Radio", title: "Lieblingssongs", context: "Lieblingssongs-Radio",
        tracks: await fromLibrary(api, songs, signal),
      };
    }
  }
}
