/**
 * Device-local Cache Storage bucket (`sf-lyrics`) for synced/plain lyrics
 * from the playlist sync manifest and completed on-demand word timings.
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
  if (line.words == null) return true;
  return Array.isArray(line.words) && line.words.every((word) =>
    word && Number.isFinite(word.t) && Number.isFinite(word.end) && word.end >= word.t && typeof word.text === "string",
  );
}

function assertLyrics(trackId: string, value: unknown): asserts value is LyricsResponse {
  const lyrics = value as Partial<LyricsResponse> | null;
  if (
    !lyrics ||
    lyrics.transcription !== undefined ||
    typeof lyrics.synced !== "boolean" ||
    (lyrics.source != null && typeof lyrics.source !== "string") ||
    (lyrics.lines !== null && (!Array.isArray(lyrics.lines) || !lyrics.lines.every(validLine)))
  ) {
    throw new Error(`Offline-Songtext für Titel ${trackId} ist beschädigt.`);
  }
}

// A manifest can predate an upgrade and still arrive after the player has
// saved its result. It can also omit timings for unchanged provider lines.
async function keepSavedLyrics(cache: Cache, trackId: string, entry: LyricsResponse): Promise<boolean> {
  const lines = entry.lines;
  const legacy = entry.ai_generated && /^(groq|karaoke-groq-)/.test(entry.source ?? "");
  const untimed = !entry.ai_generated && entry.synced && !entry.instrumental && !entry.word_alignment
    && lines?.length && !lines.some((line) => line.words?.length);
  if (!legacy && !untimed) return false;
  const hit = await cache.match(lyricsCacheKey(trackId));
  if (!hit) return false;
  const saved = await decodeLyrics(trackId, hit);
  if (legacy) return !!(saved.lines?.length && saved.ai_generated && saved.source?.startsWith("karaoke-cohere2-"));
  return !!lines && !saved.ai_generated && saved.source === entry.source && saved.synced &&
    saved.lines?.length === lines.length && saved.lines.some((line) => line.words?.length) &&
    saved.lines.every((line, i) => line.text === lines[i].text && line.t === lines[i].t);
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
    if (await keepSavedLyrics(cache, trackId, payload)) {
      stored += 1;
      continue;
    }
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
  return decodeLyrics(trackId, hit);
}

async function decodeLyrics(trackId: string, hit: Response): Promise<LyricsResponse> {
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
