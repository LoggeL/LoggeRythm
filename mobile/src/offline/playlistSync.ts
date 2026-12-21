import type { LyricsResponse, Playlist } from '../api/types';
import { musicRepository } from '../data';
import { BACKGROUND_FAILURE_CODES, reportBackgroundFailure } from '../diagnostics/backgroundFailure';
import { assertDownloadNetworkAllowed } from './downloadSettings';
import { saveOfflineLyricsBatch } from './lyricsCache';
import { downloadPlaylistForOffline } from './runtime';

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Lyrics are an extra of an offline playlist: whatever cannot be saved is collected into one
 * report (log and durable diagnostics) and never keeps the audio from downloading.
 */
async function savePlaylistLyrics(
  scope: string,
  playlistId: number,
  lyrics: Readonly<Record<string, LyricsResponse>>,
): Promise<void> {
  const total = Object.keys(lyrics).length;
  const context = `Saving offline lyrics of playlist ${playlistId}`;
  let failures: Awaited<ReturnType<typeof saveOfflineLyricsBatch>>;
  try {
    failures = await saveOfflineLyricsBatch(scope, lyrics);
  } catch (error) {
    reportBackgroundFailure(
      BACKGROUND_FAILURE_CODES.offlineLyricsSave,
      context,
      new Error(`none of ${total} offline lyrics saved`, { cause: error }),
    );
    return;
  }
  const [first] = failures;
  if (first === undefined) return;
  console.error(
    `[LoggeRythm] ${context}: not saved for ${failures.map(({ trackId, error }) => `${trackId} (${reasonOf(error)})`).join('; ')}`,
  );
  // The recorded message carries no track ids: those need their own diagnostics opt-in.
  reportBackgroundFailure(
    BACKGROUND_FAILURE_CODES.offlineLyricsSave,
    context,
    new Error(`${failures.length} of ${total} offline lyrics not saved`, { cause: first.error }),
  );
}

/** Downloads a playlist's audio for offline use, with the lyrics the server already has. */
export async function syncPlaylistWithManifest(
  scope: string,
  source: Playlist,
  current?: () => boolean,
): Promise<void> {
  await assertDownloadNetworkAllowed();
  if (musicRepository.getPlaylistSyncManifest === undefined) {
    throw new Error('musicRepository.getPlaylistSyncManifest is not configured');
  }
  const manifest = await musicRepository.getPlaylistSyncManifest(source.id, {
    includeLyrics: true,
    preload: true,
  });
  if (current && !current()) return;
  if (manifest.lyrics !== undefined && manifest.lyrics !== null) {
    await savePlaylistLyrics(scope, source.id, manifest.lyrics);
  }
  if (current && !current()) return;
  await downloadPlaylistForOffline(scope, source);
}
