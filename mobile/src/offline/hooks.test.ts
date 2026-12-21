import { afterEach, describe, expect, it } from 'vitest';
import { selectFromSnapshot } from '../hooks/useExternalStoreSelector';
import {
  sameOfflinePlaylistState,
  sameOfflineStorageState,
  selectOfflinePlaylistState,
  selectOfflineStorageState,
} from './hooks';
import {
  getOfflineSnapshot,
  publishOfflineProgress,
  resetOfflineSnapshot,
  subscribeOfflineDownloads,
  type OfflineRuntimeSnapshot,
} from './registry';

/** How often a component with this selection renders again. */
function countChanges<T>(select: (snapshot: OfflineRuntimeSnapshot) => T, same: (a: T, b: T) => boolean) {
  const cache = { current: null };
  let value = selectFromSnapshot(cache, getOfflineSnapshot(), select, same);
  let changes = 0;
  const unsubscribe = subscribeOfflineDownloads(() => {
    const next = selectFromSnapshot(cache, getOfflineSnapshot(), select, same);
    if (next !== value) changes += 1;
    value = next;
  });
  return { value: () => value, changes: () => changes, unsubscribe };
}

/** Two songs with ten progress events each, as the native download reports them. */
function downloadPlaylist(playlistId: string): void {
  for (let done = 0; done < 2; done += 1) {
    for (let step = 1; step <= 10; step += 1) {
      publishOfflineProgress({
        phase: 'downloading', playlistId, done, total: 2, currentTrackId: String(done + 1),
        bytesWritten: step * 262_144, totalBytes: 2_621_440,
      });
    }
  }
  publishOfflineProgress(null);
}

describe('offline selections during a download', () => {
  afterEach(() => resetOfflineSnapshot());

  it('changes a playlist screen once per song of its own download, never for another one', () => {
    resetOfflineSnapshot('https://music.test::user:7');
    const own = countChanges((s) => selectOfflinePlaylistState(s, '9'), sameOfflinePlaylistState);
    const other = countChanges((s) => selectOfflinePlaylistState(s, '8'), sameOfflinePlaylistState);
    const liked = countChanges((s) => selectOfflinePlaylistState(s, null), sameOfflinePlaylistState);

    downloadPlaylist('9');

    // First song, second song, finished: not once per 21 events.
    expect(own.changes()).toBe(3);
    expect(own.value().progress).toBeNull();
    expect(other.changes()).toBe(0);
    expect(liked.changes()).toBe(0);
    [own, other, liked].forEach(({ unsubscribe }) => unsubscribe());
  });

  it('tells the storage panel only that a transfer starts and ends', () => {
    resetOfflineSnapshot('https://music.test::user:7');
    const storage = countChanges(selectOfflineStorageState, sameOfflineStorageState);

    downloadPlaylist('9');

    expect(storage.changes()).toBe(2);
    expect(storage.value().transferActive).toBe(false);
    storage.unsubscribe();
  });
});
