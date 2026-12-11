/**
 * Device-local Cache Storage bucket (`sf-lyrics`) for synced/plain lyrics
 * fetched through `GET /api/playlists/{id}/sync-manifest?include_lyrics=true`.
 * Enables full karaoke & static lyrics inside Offline Mode without bloating
 * localStorage.
 */

import type { LyricsLine, LyricsResponse } from "@/types";

export const LYRICS_CACHE_NAME = "sf-lyrics";

function lyricsCacheKey(trackId: string): string {
  if (!trackId.trim()) throw new Error("Offline-Songtext ohne Titel-ID.");
  return `/offline-lyrics/${encodeURIComponent(String(trackId))}`;
}

function validLine(line: LyricsLine): boolean {
  if (!line || !Number.isFinite(line.t) || typeof line.text !== "string") return false;
  if (line.words === undefined) return true;
  return Array.isArray(line.words) && line.words.every((word) =>
    word && Number.isFinite(word.t) && Number.isFinite(word.end) && typeof word.text === "string",
  );
}

function assertLyrics(trackId: string, value: unknown): asserts value is LyricsResponse {
  const lyrics = value as Partial<LyricsResponse> | null;
  if (
    !lyrics ||
    typeof lyrics.synced !== "boolean" ||
    (lyrics.lines !== null && (!Array.isArray(lyrics.lines) || !lyrics.lines.every(validLine)))
  ) {
    throw new Error(`Offline-Songtext für Titel ${trackId} ist beschädigt.`);
  }
}

export async function cacheOfflineLyricsMap(
  lyricsMap: Record<string, LyricsResponse>,
): Promise<number> {
  if (typeof caches === "undefined") throw new Error("Der Offline-Speicher für Songtexte ist nicht verfügbar.");
  const entries = Object.entries(lyricsMap);
  if (entries.length === 0) return 0;
  const cache = await caches.open(LYRICS_CACHE_NAME);
  let stored = 0;
  for (const [trackId, payload] of entries) {
    assertLyrics(trackId, payload);
    const response = new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    await cache.put(lyricsCacheKey(trackId), response);
    stored += 1;
  }
  return stored;
}

export async function readOfflineLyrics(trackId: string): Promise<LyricsResponse | null> {
  if (typeof caches === "undefined") throw new Error("Der Offline-Speicher für Songtexte ist nicht verfügbar.");
  const cache = await caches.open(LYRICS_CACHE_NAME);
  const hit = await cache.match(lyricsCacheKey(trackId));
  if (!hit) return null;
  let parsed: unknown;
  try {
    parsed = await hit.json();
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Offline-Songtext für Titel ${trackId} konnte nicht gelesen werden: ${detail}`, { cause });
  }
  assertLyrics(trackId, parsed);
  return parsed;
}

export async function deleteOfflineLyrics(trackIds: readonly string[]): Promise<void> {
  if (typeof caches === "undefined" || trackIds.length === 0) return;
  const cache = await caches.open(LYRICS_CACHE_NAME);
  if (!cache) return;
  await Promise.all(trackIds.map((id) => cache.delete(lyricsCacheKey(id))));
}

export async function clearOfflineLyricsCache(): Promise<void> {
  if (typeof caches === "undefined") return;
  await caches.delete(LYRICS_CACHE_NAME);
}
