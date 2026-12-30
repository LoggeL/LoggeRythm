import type { QueryClient } from "@tanstack/react-query";
import type { api } from "@/lib/api";
import type { Genre, Playlist, Track } from "@/types";
import { radioStationStrings } from "./radioStationStrings";

/** Names and hints are in `radioStationStrings.moods`. */
export const MOOD_STATIONS = [
  { tag: "chill", tone: "gradient-teal" },
  { tag: "focus", tone: "gradient-blue" },
  { tag: "workout", tone: "gradient-orange" },
  { tag: "party", tone: "gradient-pink" },
] as const;

type MoodTag = (typeof MOOD_STATIONS)[number]["tag"];
type StationKind = "song" | "mood" | "genre" | "tag" | "playlist";
type Station = { kind: Exclude<StationKind, "mood">; id: string } | { kind: "mood"; id: MoodTag } | { kind: "liked" };
export type RadioPreview = {
  title: string;
  context: string;
  type: string;
  subtitle?: string;
  cover?: string;
  tracks: Track[];
};

/**
 * What a station is called in the app language. `name` is the title of the
 * song or playlist, or the genre, it starts from; the others name themselves.
 */
export function stationText(station: Station, name: string): Pick<RadioPreview, "type" | "title" | "context" | "subtitle"> {
  const s = radioStationStrings;
  const type = s.types[station.kind];
  switch (station.kind) {
    case "song":
    case "playlist":
      return { type, title: name, context: s.from(name) };
    case "genre":
      return { type, title: name, context: s.named(name) };
    case "tag":
      return { type, title: s.named(station.id), context: s.named(station.id) };
    case "mood": {
      const { title, hint } = s.moods[station.id];
      return { type, title, context: title, subtitle: hint };
    }
    case "liked":
      return { type, title: s.likedTitle, context: s.likedContext };
  }
}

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
  const mood = MOOD_STATIONS.find((s) => s.tag === id);
  if (kind === "mood" && mood) return { kind, id: mood.tag };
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
    throw new Error(radioStationStrings.invalidTracks);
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
      if (!validTrack(song) || song.id !== id) throw new Error(radioStationStrings.invalidSong);
      return {
        ...stationText(station, song.title), subtitle: song.artist, cover: song.cover,
        tracks: uniqueTracks(tracks, song),
      };
    }
    case "genre": {
      const { id } = station;
      const [genre, chart] = await Promise.all([
        client.getQueryData<Genre[]>(["genres"])?.find((g) => String(g.id) === id) ?? api.genreProfile(id, signal),
        api.genreChart(id, signal),
      ]);
      if (String(genre.id) !== id || !genre.name?.trim()) throw new Error(radioStationStrings.invalidGenre);
      return { ...stationText(station, genre.name), cover: genre.picture, tracks: uniqueTracks(chart.tracks) };
    }
    case "tag":
    case "mood":
      return { ...stationText(station, station.id), tracks: uniqueTracks(await api.homeMood(station.id, signal)) };
    case "playlist": {
      const { id } = station;
      const list = client.getQueryData<Playlist>(["playlist", id]) ?? await api.playlist(id, signal);
      if (String(list.id) !== id || !list.name?.trim()) throw new Error(radioStationStrings.invalidPlaylist);
      return { ...stationText(station, list.name), cover: list.cover_url, tracks: await fromLibrary(api, list.tracks, signal) };
    }
    case "liked": {
      const songs = client.getQueryData<Track[]>(["likes"]) ?? await api.likes(signal);
      return { ...stationText(station, ""), tracks: await fromLibrary(api, songs, signal) };
    }
  }
}
