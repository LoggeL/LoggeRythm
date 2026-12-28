import { ApiError, api, streamUrl } from "@/lib/api";
import { cacheOfflineLyricsMap, clearOfflineLyricsCache, deleteOfflineLyrics } from "@/lib/offlineLyrics";
import type { LyricsResponse, Track } from "@/types";
import { userMessage } from "@/lib/userMessage";

const AUDIO_CACHE = "sf-audio";
const IMG_CACHE = "sf-img";
export const DOWNLOADS_STORAGE_KEY = "sf_downloads";

export type DownloadKind = "playlist" | "liked" | "album";

export interface DownloadEntry {
  name: string;
  total: number;
  kind?: DownloadKind;
  cover?: string;
  /** Server playlist revision from `sync-manifest`, used to skip unchanged syncs. */
  revision?: number;
  // Older entries require the playlist response to identify their cached audio.
  trackIds?: string[];
  /** Full track metadata snapshot enabling true offline playback without API calls. */
  tracks?: Track[];
}

const VALID_KINDS = new Set<string>(["playlist", "liked", "album"]);

function isValidTrackSnapshot(track: unknown): track is Track {
  if (!track || typeof track !== "object" || Array.isArray(track)) return false;
  const t = track as Record<string, unknown>;
  return (
    (typeof t.id === "string" || typeof t.id === "number") &&
    String(t.id).trim() !== "" &&
    typeof t.title === "string" &&
    typeof t.artist === "string" &&
    typeof t.album === "string" &&
    typeof t.cover === "string" &&
    typeof t.duration_sec === "number" &&
    Number.isFinite(t.duration_sec) &&
    t.duration_sec >= 0
  );
}

export function assertDownloadEntries(value: unknown): asserts value is Record<string, DownloadEntry> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error('Lokale Daten "sf_downloads": Ein Verzeichnis von Offline-Playlists wurde erwartet.');
  }
  for (const [id, entry] of Object.entries(value)) {
    if (
      !entry || typeof entry !== "object" ||
      typeof entry.name !== "string" ||
      !Number.isInteger(entry.total) || entry.total < 0 ||
      (entry.kind !== undefined && (typeof entry.kind !== "string" || !VALID_KINDS.has(entry.kind))) ||
      (entry.cover !== undefined && typeof entry.cover !== "string") ||
      (entry.revision !== undefined && (!Number.isInteger(entry.revision) || entry.revision < 0)) ||
      (entry.trackIds !== undefined && (!Array.isArray(entry.trackIds) || entry.trackIds.some((track: unknown) => typeof track !== "string" || track.trim() === ""))) ||
      (entry.tracks !== undefined && (!Array.isArray(entry.tracks) || entry.tracks.some((track: unknown) => !isValidTrackSnapshot(track))))
    ) {
      throw new Error(`Lokale Daten "sf_downloads": Offline-Playlist "${id}" hat ein ungültiges Format.`);
    }
  }
}

/**
 * Synchronous check used by AppShell to offer explicit read-only Offline Mode
 * when `/auth/me` cannot reach the server while local downloads exist.
 */
export function hasOfflineDownloadsSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  const raw = window.localStorage.getItem(DOWNLOADS_STORAGE_KEY);
  if (!raw) return false;
  const parsed: unknown = JSON.parse(raw);
  assertDownloadEntries(parsed);
  return Object.keys(parsed).length > 0;
}

/**
 * One writer of the download index and its covers at a time, across tabs:
 * covers are stored before the index names them.
 */
export async function withDownloadLock<T>(task: () => Promise<T>): Promise<T> {
  return await navigator.locks.request("sf-downloads", task);
}

/** An open lyrics view can finish a new transcript long after a playlist was
 * downloaded. Recheck both the index and the audio under the same lock as
 * removal. An alternate AI text must never replace a downloaded original. */
export async function refreshDownloadedLyrics(
  id: string,
  response: LyricsResponse,
  variant?: "ai" | "words",
): Promise<void> {
  if (variant === "ai" || response.transcription || !response.lines?.length) return;
  // A line-only provider response is followed by the word timing request.
  // Do not discard existing word times during that intermediate step.
  if (!response.ai_generated && !response.word_alignment) return;
  if (typeof caches === "undefined" || window.localStorage.getItem(DOWNLOADS_STORAGE_KEY) === null) return;
  await withDownloadLock(async () => {
    const raw = window.localStorage.getItem(DOWNLOADS_STORAGE_KEY);
    if (raw === null) return;
    const downloads: unknown = JSON.parse(raw);
    assertDownloadEntries(downloads);
    const indexed = Object.values(downloads).some((entry) =>
      entry.trackIds?.includes(id) ?? entry.tracks?.some((track) => String(track.id) === id)
    );
    if (!indexed || !(await (await caches.open(AUDIO_CACHE)).match(streamUrl(id)))) return;
    await cacheOfflineLyricsMap({ [id]: response });
  });
}

/**
 * Delete every stored cover that no download refers to. Earlier service workers
 * put each cover ever shown into the download cache, without limit.
 */
export function pruneDownloadCovers(): Promise<number> {
  return withDownloadLock(async () => {
    const raw = window.localStorage.getItem(DOWNLOADS_STORAGE_KEY);
    const downloads: unknown = raw === null ? {} : JSON.parse(raw);
    assertDownloadEntries(downloads);
    // Downloads from before the title snapshot do not say which covers they need.
    const legacy = Object.values(downloads).filter((entry) => !entry.tracks?.length);
    if (legacy.length > 0) {
      const names = new Intl.ListFormat("de", { type: "conjunction" }).format(legacy.map((entry) => `„${entry.name}“`));
      throw new Error(
        (legacy.length === 1
          ? `Die Offline-Sammlung ${names} stammt aus einer älteren App-Version ohne Titelliste. `
          : `Die Offline-Sammlungen ${names} stammen aus einer älteren App-Version ohne Titelliste. `) +
          "Entferne sie unter Bibliothek → Downloads und lade sie bei Bedarf neu herunter.",
      );
    }
    const keep = new Set<string>();
    for (const entry of Object.values(downloads)) {
      for (const cover of [entry.cover, ...(entry.tracks ?? []).map((track) => track.cover)]) {
        if (cover) keep.add(new URL(cover, window.location.href).href);
      }
    }
    const images = await requireCacheStorage().open(IMG_CACHE);
    const unused = (await images.keys()).filter((request) => !keep.has(request.url));
    for (let start = 0; start < unused.length; start += 100) {
      await Promise.all(unused.slice(start, start + 100).map((request) => images.delete(request)));
    }
    return unused.length;
  });
}

/**
 * The titles of an older download that does not list them, read from its playlist.
 * A playlist that is gone leaves no way to tell which stored audio is its own.
 */
export async function legacyPlaylistTracks(id: string, name: string): Promise<Track[]> {
  let tracks: unknown;
  try {
    ({ tracks } = await api.playlist(id));
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) {
      throw new Error(
        `„${name}“ gibt es nicht mehr als Playlist, und dieser ältere Download nennt seine Titel nicht. ` +
          "Entfernen lässt er sich nur zusammen mit allen anderen Downloads über „Alle Offline-Downloads löschen“.",
        { cause },
      );
    }
    throw cause;
  }
  if (!Array.isArray(tracks)) throw new Error("Die Playlist-Antwort enthält keine gültige Titelliste.");
  return tracks;
}

function requireCacheStorage() {
  if (typeof caches === "undefined") {
    throw new Error("Dieser Browser unterstützt keine Offline-Downloads.");
  }
  return caches;
}

function trackId(track: Track): string {
  if (!track || typeof track !== "object" || (typeof track.id !== "string" && typeof track.id !== "number") || String(track.id).trim() === "") {
    throw new Error(`Offline-Download: Ein Titel hat keine gültige ID.`);
  }
  return String(track.id);
}

export function downloadedTrackIds(tracks: Track[]): string[] {
  if (!Array.isArray(tracks)) throw new Error("Offline-Download: Eine Liste von Titeln wurde erwartet.");
  return tracks.map(trackId);
}

/** Older indexes gain track identities before any shared audio is removed. */
export async function resolveLegacyDownloadEntries(
  downloads: Record<string, DownloadEntry>,
  resolveTracks: (id: string) => Promise<Track[]>,
): Promise<Record<string, DownloadEntry>> {
  assertDownloadEntries(downloads);
  const legacy = Object.entries(downloads).filter(([, entry]) => entry.trackIds === undefined);
  if (legacy.length === 0) return downloads;
  const resolutions = await Promise.allSettled(legacy.map(async ([id, entry]) => {
    const trackIds = downloadedTrackIds(await resolveTracks(id));
    if (trackIds.length !== entry.total) {
      throw new Error(`Die Titelliste hat sich geändert (${entry.total} offline gespeichert, ${trackIds.length} aktuell).`);
    }
    return { id, entry: { ...entry, trackIds } };
  }));
  const resolved = { ...downloads };
  const failures: Error[] = [];
  resolutions.forEach((result, index) => {
    if (result.status === "fulfilled") resolved[result.value.id] = result.value.entry;
    else {
      const [id, entry] = legacy[index];
      failures.push(new Error(`"${entry.name}" (${id}): ${userMessage(result.reason)}`, { cause: result.reason }));
    }
  });
  if (failures.length > 0) {
    throw new AggregateError(failures, `Der Offline-Index konnte nicht aktualisiert werden: ${failures.map((error) => error.message).join("; ")}. Für nicht mehr erreichbare Playlists steht "Alle Offline-Downloads löschen" in der Bibliothek bereit.`);
  }
  return resolved;
}

/** Explicitly remove all offline audio, including irretrievable legacy indexes. */
export async function clearOfflineCaches(onAudioRemoved: () => void): Promise<void> {
  const storage = requireCacheStorage();
  try {
    await storage.delete(AUDIO_CACHE);
  } catch (cause) {
    throw new Error(`Offline-Audio konnte nicht entfernt werden: ${userMessage(cause)}`, { cause });
  }
  onAudioRemoved();
  try {
    await storage.delete(IMG_CACHE);
    await clearOfflineLyricsCache();
  } catch (cause) {
    throw new Error(`Audio-Downloads wurden entfernt; Offline-Cover/Songtexte konnten nicht entfernt werden: ${userMessage(cause)}`, { cause });
  }
}

/** Cache complete tracks and retain every failed request for an explicit retry. */
export async function cachePlaylistTracks(
  tracks: Track[],
  onProgress: (done: number) => void,
  collectionCover?: string,
): Promise<string[]> {
  if (!Array.isArray(tracks)) throw new Error("Offline-Download: Eine Liste von Titeln wurde erwartet.");
  if (tracks.length === 0) throw new Error("Die Playlist enthält keine Titel zum Herunterladen.");
  const ids = downloadedTrackIds(tracks);
  const storage = requireCacheStorage();
  const [audio, images] = await Promise.all([storage.open(AUDIO_CACHE), storage.open(IMG_CACHE)]);
  const failures: Error[] = [];
  let audioFailures = 0;
  let coverFailures = 0;
  let storageFull = false;
  const seenCovers = new Set<string>();
  const cacheCover = async (cover: string) => {
    // Albums often repeat the same URL on every track and the collection.
    // Only attempt a missing cover once per explicit download.
    if (seenCovers.has(cover)) return;
    seenCovers.add(cover);
    if (await images.match(cover)) return;
    const response = await fetch(cover, { mode: "no-cors" });
    if (response.type !== "opaque" && !response.ok) {
      throw new Error(`Cover: HTTP ${response.status}`);
    }
    await images.put(cover, response);
  };
  for (const [index, track] of tracks.entries()) {
    let audioReady = false;
    try {
      const url = streamUrl(ids[index]);
      if (!(await audio.match(url))) {
        const response = await fetch(url, { credentials: "include" });
        if (!response.ok) throw new Error(`Audio: HTTP ${response.status}`);
        await audio.put(url, response);
      }
      audioReady = true;
      if (track.cover) await cacheCover(track.cover);
    } catch (cause) {
      if (audioReady) coverFailures++;
      else audioFailures++;
      if (cause instanceof Error && cause.name === "QuotaExceededError") storageFull = true;
      failures.push(new Error(`"${track.title}" (${ids[index]}): ${userMessage(cause)}`, { cause }));
    }
    onProgress(index + 1);
  }
  if (collectionCover) {
    try {
      await cacheCover(collectionCover);
    } catch (cause) {
      coverFailures++;
      if (cause instanceof Error && cause.name === "QuotaExceededError") storageFull = true;
      failures.push(new Error(`Cover der Sammlung: ${userMessage(cause)}`, { cause }));
    }
  }
  if (failures.length > 0) {
    // Keep individual causes for diagnostics. A large failed playlist must
    // never produce a notification taller than the viewport.
    const audio = tracks.length === 1 || coverFailures
      ? `${audioFailures} Titel`
      : `${audioFailures} von ${tracks.length} Titeln`;
    const missing = [
      audioFailures ? audio : "",
      coverFailures ? `${coverFailures} Cover` : "",
    ].filter(Boolean).join(" und ");
    const message = storageFull
      ? "Zu wenig Speicherplatz. Gib Speicher frei und versuche es erneut."
      : `${missing} ${failures.length === 1 ? "fehlt" : "fehlen"}.`;
    throw Object.assign(new AggregateError(failures, failures.map((error) => error.message).join("; ")), {
      userMessage: message,
    });
  }
  return ids;
}

/** Keep tracks referenced by other downloaded playlists, including new writes. */
export async function removePlaylistAudio(
  id: string,
  downloads: Record<string, DownloadEntry>,
  tracks?: Track[],
): Promise<void> {
  assertDownloadEntries(downloads);
  const entry = downloads[id];
  if (!entry) throw new Error(`Offline-Playlist "${id}" ist nicht gespeichert.`);
  const ids = entry.trackIds ?? (tracks ? downloadedTrackIds(tracks) : undefined);
  if (!ids) throw new Error(`Offline-Playlist "${entry.name}" benötigt ihre Titel zum Entfernen.`);
  const keep = new Set<string>();
  for (const [otherId, other] of Object.entries(downloads)) {
    if (otherId === id) continue;
    if (!other.trackIds) {
      throw new Error(`Offline-Playlist "${other.name}" hat keine gespeicherten Titel-IDs. Lade sie erneut herunter, bevor du andere Offline-Playlists entfernst.`);
    }
    other.trackIds.forEach((track) => keep.add(track));
  }
  const audio = await requireCacheStorage().open(AUDIO_CACHE);
  const removable = [...new Set(ids)].filter((track) => !keep.has(track));
  const originals = new Map<string, Response>();
  for (const track of removable) {
    const response = await audio.match(streamUrl(track));
    if (response) originals.set(track, response);
  }
  const failures: Error[] = [];
  const deleted: string[] = [];
  for (const track of removable) {
    try {
      if (await audio.delete(streamUrl(track))) deleted.push(track);
    } catch (cause) {
      failures.push(new Error(`Titel ${track}: ${userMessage(cause)}`, { cause }));
    }
  }
  if (failures.length > 0) {
    for (const track of deleted) {
      const response = originals.get(track);
      if (!response) continue;
      try {
        await audio.put(streamUrl(track), response);
      } catch (cause) {
        failures.push(new Error(`Titel ${track} konnte nicht wiederhergestellt werden: ${userMessage(cause)}`, { cause }));
      }
    }
    throw new AggregateError(failures, `Offline-Playlist "${entry.name}" konnte nicht vollständig entfernt werden: ${failures.map((error) => error.message).join("; ")}`);
  }
  await deleteOfflineLyrics(removable);
}
