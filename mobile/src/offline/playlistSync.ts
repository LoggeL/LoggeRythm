import type { LyricsResponse, Playlist, PlaylistSyncManifest } from '../api/types';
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

export class PlaylistSyncConflict extends Error {}

function matchesSnapshot(playlist: Playlist, manifest: PlaylistSyncManifest): boolean {
  return playlist.id === manifest.playlist_id
    && playlist.revision === manifest.revision
    && playlist.tracks.length === manifest.track_count
    && playlist.tracks.every((track, i) => {
      const item = manifest.tracks[i]!;
      return item.deezer_id === track.id
        && (track.playlist_entry_id === undefined || item.playlist_entry_id === track.playlist_entry_id);
    });
}

/** Downloads a playlist's audio for offline use, with the lyrics the server already has. */
export async function syncPlaylistWithManifest(
  scope: string,
  source: Playlist,
  current?: () => boolean,
  onRefresh?: (playlist: Playlist) => void,
): Promise<void> {
  await assertDownloadNetworkAllowed();
  if (current && !current()) return;
  if (musicRepository.getPlaylistSyncManifest === undefined) {
    throw new Error('musicRepository.getPlaylistSyncManifest is not configured');
  }
  const manifest = await musicRepository.getPlaylistSyncManifest(source.id, {
    includeLyrics: true,
    preload: true,
  });
  if (current && !current()) return;
  const ids = new Set(manifest.tracks.map((item) => item.deezer_id));
  if (manifest.playlist_id !== source.id || manifest.track_count !== manifest.tracks.length
      || Object.keys(manifest.lyrics ?? {}).some((id) => !ids.has(id))) {
    throw new Error('Invalid playlist download manifest');
  }
  // The screen may be displaying an older collaborative playlist. A second
  // change during this fetch must not mix two snapshots in the offline store.
  let playlist = source;
  if (!matchesSnapshot(source, manifest)) {
    await assertDownloadNetworkAllowed();
    if (current && !current()) return;
    playlist = await musicRepository.getPlaylist(source.id);
    if (current && !current()) return;
    if (!matchesSnapshot(playlist, manifest)) {
      throw new PlaylistSyncConflict('Playlist changed during download');
    }
    onRefresh?.(playlist);
  }
  if (manifest.lyrics !== undefined && manifest.lyrics !== null) {
    await savePlaylistLyrics(scope, source.id, manifest.lyrics);
  }
  if (current && !current()) return;
  await downloadPlaylistForOffline(scope, playlist);
}
