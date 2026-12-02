import { useCallback, useMemo, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import type { Track } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { invalidatePlaylistCaches, musicCacheScope, musicRepository } from '../../data';
import { reportPlayerError } from '../../player/errors';
import type { QueueContextMetadata } from '../../player/queueContract';
import { strings } from '../../localization';
import { libraryStrings } from '../../screens/libraryStrings';
import { refreshAutoBrowse } from '../library/autoBrowse';

/** The queue row fields "+ zur Playlist" needs from a Smart Shuffle suggestion. */
export interface QueueRecommendationRow {
  stableId: string;
  context: QueueContextMetadata | null;
  track: Track;
}

/**
 * The playlist a Smart Shuffle suggestion was mixed into. Smart Shuffle always
 * tags suggestions with their playlist context, so anything else is a corrupt
 * queue item and fails loudly instead of adding to a guessed playlist.
 */
export function recommendationPlaylistId(row: QueueRecommendationRow): number {
  const context = row.context;
  if (context === null || context.type !== 'playlist') {
    throw new Error(
      `Smart Shuffle suggestion ${row.stableId} has no playlist context (got ${JSON.stringify(context)})`,
    );
  }
  const id = Number(context.id);
  if (!Number.isInteger(id) || id < 1) {
    throw new Error(`Smart Shuffle suggestion ${row.stableId} has invalid playlist id ${context.id}`);
  }
  return id;
}

export interface QueueRecommendationAdd {
  /** Stable id of the suggestion being added right now, or null. */
  addingId: string | null;
  /** Suggestions added from the queue during this session. */
  addedIds: ReadonlySet<string>;
  add: (row: QueueRecommendationRow) => void;
}

/**
 * "+ zur Playlist" on a Smart Shuffle suggestion in the queue: adds it to the
 * playlist it was mixed into, refreshes that playlist's caches and reports a
 * failure through the player error banner.
 */
export function useQueueRecommendationAdd(): QueueRecommendationAdd {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [addingId, setAddingId] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<ReadonlySet<string>>(() => new Set());

  const add = useCallback((row: QueueRecommendationRow) => {
    if (user === null) throw new Error('Adding a suggestion to a playlist requires a signed-in user');
    const scope = musicCacheScope(getCurrentApiBase(), user.id);
    setAddingId(row.stableId);
    void (async () => {
      try {
        const playlistId = recommendationPlaylistId(row);
        await musicRepository.addToPlaylist(playlistId, row.track);
        setAddedIds((current) => new Set(current).add(row.stableId));
        AccessibilityInfo.announceForAccessibility(
          libraryStrings.playlist.recommendationAdded(
            row.track.title,
            row.context?.label ?? strings.queue.legacyContextLabel('playlist'),
          ),
        );
        await Promise.all([
          invalidatePlaylistCaches(queryClient, scope, playlistId),
          refreshAutoBrowse(),
        ]);
      } catch (cause) {
        reportPlayerError(libraryStrings.playlist.recommendationAddFailed(row.track.title), cause);
      } finally {
        setAddingId(null);
      }
    })();
  }, [queryClient, user]);

  return useMemo(() => ({ addingId, addedIds, add }), [add, addedIds, addingId]);
}
