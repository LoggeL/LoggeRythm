import type { DeezerId, PlaylistAddDuplicateCheck, TrackInput } from '../../api/types';
import { duplicateAddStrings } from '../../localization/duplicateAddStrings';

export interface DuplicateCheckRepository {
  checkPlaylistAddDuplicates?(
    id: number,
    tracks: TrackInput[],
    signal?: AbortSignal,
  ): Promise<PlaylistAddDuplicateCheck>;
}

/** Ask the server (same identity rules as "Duplikate suchen") before adding. */
export function checkAddDuplicates(
  repository: DuplicateCheckRepository,
  playlistId: number,
  tracks: readonly TrackInput[],
): Promise<PlaylistAddDuplicateCheck> {
  if (repository.checkPlaylistAddDuplicates === undefined) {
    throw new Error('PlaylistsRepository.checkPlaylistAddDuplicates is not configured');
  }
  return repository.checkPlaylistAddDuplicates(playlistId, [...tracks]);
}

/** What the confirm sheet shows; `null` from the builders means "add without asking". */
export type DuplicateAddPrompt<T extends TrackInput = TrackInput> =
  | {
      kind: 'single';
      title: string;
      message: string;
    }
  | {
      kind: 'multi';
      title: string;
      message: string;
      /** Tracks that are not in the playlist yet ("Nur neue hinzufügen"). */
      newTracks: T[];
      total: number;
    };

/**
 * One track into one or more playlists. `checks` pairs each target playlist's
 * name with its dry-run result; playlists without a duplicate are ignored.
 */
export function singleTrackPrompt(
  track: { id: DeezerId; title: string },
  checks: readonly { playlistName: string; check: PlaylistAddDuplicateCheck }[],
): DuplicateAddPrompt | null {
  const hits = checks
    .map(({ playlistName, check }) => ({
      playlistName,
      duplicate: check.duplicates.find((duplicate) => duplicate.track_id === String(track.id))
        ?? check.duplicates[0],
    }))
    .filter((hit) => hit.duplicate !== undefined);
  if (hits.length === 0) return null;
  const copy = duplicateAddStrings;
  const recording = hits.length === 1 && hits[0].duplicate.match === 'recording'
    ? hits[0].duplicate
    : null;
  return {
    kind: 'single',
    title: copy.singleTitle(hits.map((hit) => hit.playlistName)),
    message: recording === null
      ? copy.singleMessage(track.title)
      : copy.singleRecordingMessage(track.title, recording.title),
  };
}

/** Several tracks into one playlist ("N von M schon vorhanden"). */
export function multiTrackPrompt<T extends TrackInput>(
  tracks: readonly T[],
  playlistName: string,
  check: PlaylistAddDuplicateCheck,
): DuplicateAddPrompt<T> | null {
  if (check.duplicate_count === 0) return null;
  const duplicateIds = new Set(check.duplicates.map((duplicate) => duplicate.track_id));
  const newTracks = tracks.filter((track) => !duplicateIds.has(String(track.id)));
  const duplicates = tracks.length - newTracks.length;
  if (duplicates === 0) {
    throw new Error(
      `Duplicate check reported ${check.duplicate_count} duplicates, but none match the ${tracks.length} checked track IDs`,
    );
  }
  const copy = duplicateAddStrings;
  return {
    kind: 'multi',
    title: newTracks.length === 0
      ? copy.allPresentTitle(tracks.length)
      : copy.multiTitle(duplicates, tracks.length),
    message: copy.multiMessage(playlistName),
    newTracks,
    total: tracks.length,
  };
}
