import { excludeAutoLikedTrack } from './autoLikedDownloads';
import type { OfflineTrackEntry } from './model';
import { removeOfflineTrack } from './runtime';

/** The owners "Download entfernen" in the per-track ⋯ menu can release. */
export interface TrackDownloadOwners {
  individual: boolean;
  likedAuto: boolean;
}

export function trackDownloadOwners(entry: OfflineTrackEntry | undefined): TrackDownloadOwners {
  return {
    individual: entry?.individualDownload === true,
    likedAuto: entry?.likedAutoDownload === true,
  };
}

/**
 * "Download entfernen": releases the explicit download and, for a song kept by "Lieblingstitel
 * automatisch offline", excludes it from that feature (persisted; undone in Downloads). Playlist
 * downloads of the same song keep their file.
 */
export async function removeTrackDownload(
  scope: string,
  trackId: unknown,
  owners: TrackDownloadOwners,
): Promise<void> {
  if (!owners.individual && !owners.likedAuto) {
    throw new Error(`Track ${String(trackId)} has no removable download owner`);
  }
  if (owners.individual) await removeOfflineTrack(scope, trackId);
  if (owners.likedAuto) await excludeAutoLikedTrack(scope, trackId);
}
